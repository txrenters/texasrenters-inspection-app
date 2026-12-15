import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberLinkStatus, JobberRecordKind } from '@prisma/client';
import {
  jobberJobStanding,
  notesWithFiles,
  type JobberClientDetails,
  type JobberClientProperty,
  type JobberClientVisit,
  type JobberClientWork,
  type JobberNoteFile,
  type JobberPropertyClient,
} from '@texasrenters/shared';

import { MADE_IN_CONSOLE } from '../../admin/shown-invoices';
import { businessDate } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { withTenant } from '../../database/tenant-context';
import { BILLING_INVOICE_SELECT, toBillingInvoice, toNoteFiles, UNREAD_REST_MS } from './jobber-job.service';
import { JobberClient } from './jobber.client';

/** Read a client again from Jobber after this long; a second open within it is answered from the copy. */
const FRESH_MS = 5 * 60_000;
/** Most clients remembered at once, across every organization. */
const REMEMBERED = 300;
/** Most client pages read from Jobber a Texas day an organization, however often they are opened. */
export const CLIENT_DAILY_CEILING = 400;
/** Most visits, invoices and payments a client's page lists. */
export const CLIENT_ROWS = 200;

// Every field here is one the mirror already reads for a client on the live
// account (2026-11-25), plus `jobberWebUri`, which Visit details reads on a
// visit's client. So the main read cannot fail on a name Jobber lacks.
const CLIENT_QUERY = `
  query ClientPage($id: EncodedId!) {
    client(id: $id) {
      id name companyName isCompany isArchived jobberWebUri
      emails { address description primary }
      phones { number description primary }
      billingAddress { street1 street2 city province postalCode }
      notes(first: 50) { totalCount nodes { __typename ... on ClientNote { id message createdAt } } }
    }
  }`;

// The files on the client's notes, by the names the mirror's file copy reads
// on Client. On its own: a refusal costs the files and nothing else.
const CLIENT_NOTE_FILES_QUERY = `
  query ClientPageNoteFiles($id: EncodedId!) {
    client(id: $id) { noteAttachments(first: 50) { totalCount nodes { fileName contentType url createdAt } } }
  }`;

// NOT checked against Jobber's live schema (2026-12-04). On its own, and left
// alone for UNREAD_REST_MS once refused, as the job page's unchecked reads are.
const CLIENT_NOTE_AUTHORS_QUERY = `
  query ClientPageNoteAuthors($id: EncodedId!) {
    client(id: $id) {
      notes(first: 50) { nodes { __typename ... on ClientNote { id createdBy { __typename ... on User { name { full } } } } } }
    }
  }`;

interface Address {
  street1?: string | null;
  street2?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
}
interface ClientNode {
  id: string;
  name?: string | null;
  companyName?: string | null;
  isCompany?: boolean | null;
  isArchived?: boolean | null;
  jobberWebUri?: string | null;
  emails?: { address?: string | null; description?: string | null; primary?: boolean | null }[] | null;
  phones?: { number?: string | null; description?: string | null; primary?: boolean | null }[] | null;
  billingAddress?: Address | null;
  notes?: { totalCount?: number | null; nodes: { id?: string | null; message?: string | null; createdAt?: string | null }[] } | null;
}
interface FilesNode {
  totalCount?: number | null;
  nodes: { fileName?: string | null; contentType?: string | null; url?: string | null; createdAt?: string | null }[];
}
interface AuthorNode {
  id?: string | null;
  createdBy?: { name?: { full?: string | null } | null } | null;
}
interface StoredVisit {
  jobberVisitId: string;
  jobberJobId: string | null;
  payload: {
    title?: string | null;
    instructions?: string | null;
    startAt?: string | null;
    allDay?: boolean | null;
    completedAt?: string | null;
    job?: { id?: string | null; jobNumber?: string | number | null } | null;
    property?: { id?: string | null; address?: Address | null } | null;
    assignedUsers?: { nodes?: { name?: { full?: string | null } | null }[] | null } | null;
  } | null;
}
/** What this app already holds for the client: no part of it is asked of Jobber. */
export interface ClientOwnRecords {
  visits: StoredVisit[];
  links: { jobberPropertyId: string; jobberAddress: string | null; status: string; propertywareBuildingId: string | null }[];
  records: { kind: string; jobberId: string; number: string | null; title: string | null; status: string | null; occursAt: Date | null }[];
  invoices: Parameters<typeof toBillingInvoice>[0][];
  payments: { invoiceId: string; paidOn: Date; amountCents: number; invoice: { number: string | null } }[];
  paidCents: number;
  owedCents: number;
}

const oneLine = (address: Address | null | undefined): string | null => {
  if (!address) return null;
  const street = [address.street1, address.street2].map((part) => part?.trim()).filter(Boolean).join(' ');
  const region = [address.province, address.postalCode].map((part) => part?.trim()).filter(Boolean).join(' ');
  return [street, address.city?.trim(), region].filter(Boolean).join(', ') || null;
};

/**
 * One Jobber client as a page of this app, laid out as Jobber's own client
 * page (the office, 2026-12-04, with that page beside a visit's popup: "when
 * property is click, it will go to property page ... create that one").
 * Read-only: nothing here writes to Jobber or to anything here.
 *
 * The client's name, contact details and notes are read from Jobber: at most
 * three queries an open (Jobber's API is rate-limited, not billed), none for
 * the same client opened again within five minutes, and no more than
 * CLIENT_DAILY_CEILING opens a Texas day an organization. Its properties,
 * work, schedule and billing are this app's own copies -- the visits the sync
 * stored, the property links, the invoices and payments already here -- so a
 * page costs Jobber nothing for them. Only a client this organization already
 * holds a visit, a property or an invoice of is ever asked for.
 */
@Injectable()
export class JobberClientService {
  private readonly logger = new Logger(JobberClientService.name);
  private readonly remembered = new Map<string, { at: number; details: JobberClientDetails }>();
  private readonly reads = new Map<string, { day: string; count: number }>();
  private restingUntil = 0;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  async details(organizationId: string, jobberClientId: string, now = new Date()): Promise<JobberClientDetails> {
    const key = `${organizationId}:${jobberClientId}`;
    const copy = this.remembered.get(key);
    if (copy && now.getTime() - copy.at < FRESH_MS) return copy.details;

    const own = await withTenant(organizationId, () => this.own(organizationId, jobberClientId));
    if (!own.visits.length && !own.links.length && !own.invoices.length)
      throw new ApplicationError(404, 'JOBBER_CLIENT_NOT_FOUND', 'That client is not one the sync has from Jobber.');

    const day = businessDate(now);
    const read = this.reads.get(organizationId);
    const count = read?.day === day ? read.count : 0;
    if (count >= CLIENT_DAILY_CEILING)
      throw new ApplicationError(429, 'JOBBER_CLIENT_CEILING', 'Client pages from Jobber are paused until tomorrow. Open the client in Jobber.');
    this.reads.set(organizationId, { day, count: count + 1 });

    const ask = <T>(query: string) =>
      withTenant(organizationId, () => this.client.request<T>(organizationId, query, { id: jobberClientId }));
    const [main, files, authors] = await Promise.allSettled([
      ask<{ client: ClientNode | null }>(CLIENT_QUERY),
      ask<{ client: { noteAttachments?: FilesNode | null } | null }>(CLIENT_NOTE_FILES_QUERY),
      this.restingUntil > now.getTime()
        ? Promise.reject(new Error('resting'))
        : ask<{ client: { notes?: { nodes: AuthorNode[] } | null } | null }>(CLIENT_NOTE_AUTHORS_QUERY),
    ]);
    if (main.status === 'rejected') throw main.reason;
    if (files.status === 'rejected')
      this.logger.warn({ event: 'jobber_client_note_files_failed', organizationId, message: String(files.reason?.message ?? files.reason) });
    if (authors.status === 'rejected' && authors.reason?.message !== 'resting') {
      this.logger.warn({ event: 'jobber_client_note_authors_failed', organizationId, message: String(authors.reason?.message ?? authors.reason) });
      this.restingUntil = now.getTime() + UNREAD_REST_MS;
    }
    const node = main.value.client;
    if (!node) throw new ApplicationError(404, 'JOBBER_CLIENT_NOT_FOUND', 'Jobber no longer has that client.');

    const details = toClientDetails(
      node,
      own,
      now,
      files.status === 'fulfilled' ? toNoteFiles(files.value?.client?.noteAttachments?.nodes) : null,
      authors.status === 'fulfilled' ? (authors.value?.client?.notes?.nodes ?? []) : [],
    );
    if (this.remembered.size >= REMEMBERED) this.remembered.delete(this.remembered.keys().next().value!);
    this.remembered.set(key, { at: now.getTime(), details });
    return details;
  }

  /**
   * The Jobber clients the office linked to one property here, for that
   * property's own page (2026-12-16). One read of this app's links; nothing is
   * asked of Jobber. A landlord's client named twice is listed once.
   */
  async forProperty(organizationId: string, buildingId: string): Promise<JobberPropertyClient[]> {
    const links = await withTenant(organizationId, () =>
      this.prisma.jobberPropertyLink.findMany({
        where: {
          organizationId,
          propertywareBuildingId: buildingId,
          status: JobberLinkStatus.LINKED,
          jobberClientId: { not: null },
        },
        orderBy: { jobberClientName: 'asc' },
        take: 20,
        select: { jobberClientId: true, jobberClientName: true },
      }),
    );
    const clients = new Map<string, JobberPropertyClient>();
    for (const link of links)
      if (link.jobberClientId && !clients.has(link.jobberClientId))
        clients.set(link.jobberClientId, { jobberClientId: link.jobberClientId, name: link.jobberClientName?.trim() || null });
    return [...clients.values()];
  }

  /** Everything this app holds for the client. Seven reads of its own database; nothing is asked of Jobber. */
  private async own(organizationId: string, jobberClientId: string): Promise<ClientOwnRecords> {
    // Only those made in this app (2026-12-16): Jobber's and Xero's copies stay out of sight.
    const invoiceOf = { organizationId, jobberClientId, ...MADE_IN_CONSOLE };
    const [visits, links, records, invoices, payments, paid, owed] = await Promise.all([
      this.prisma.$queryRaw<StoredVisit[]>`
        SELECT visit."jobberVisitId", visit."jobberJobId", visit.payload
          FROM "JobberVisitImport" AS visit
         WHERE visit."organizationId" = ${organizationId}::uuid
           AND visit.payload->'client'->>'id' = ${jobberClientId}
         ORDER BY visit.payload->>'startAt' DESC NULLS FIRST
         LIMIT ${CLIENT_ROWS}
      `,
      this.prisma.jobberPropertyLink.findMany({
        where: { organizationId, jobberClientId },
        orderBy: { jobberAddress: 'asc' },
        take: CLIENT_ROWS,
        select: { jobberPropertyId: true, jobberAddress: true, status: true, propertywareBuildingId: true },
      }),
      this.prisma.jobberRecord.findMany({
        where: {
          organizationId,
          clientJobberId: jobberClientId,
          kind: { in: [JobberRecordKind.QUOTE, JobberRecordKind.REQUEST] },
          deletedInJobberAt: null,
        },
        orderBy: { occursAt: 'desc' },
        take: CLIENT_ROWS,
        select: { kind: true, jobberId: true, number: true, title: true, status: true, occursAt: true },
      }),
      this.prisma.invoice.findMany({
        where: invoiceOf,
        orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
        take: CLIENT_ROWS,
        select: BILLING_INVOICE_SELECT,
      }),
      this.prisma.invoicePayment.findMany({
        where: { organizationId, invoice: invoiceOf },
        orderBy: { paidOn: 'desc' },
        take: CLIENT_ROWS,
        select: { invoiceId: true, paidOn: true, amountCents: true, invoice: { select: { number: true } } },
      }),
      // The sums are of every invoice and payment, not only the rows listed.
      this.prisma.invoicePayment.aggregate({ where: { organizationId, invoice: invoiceOf }, _sum: { amountCents: true } }),
      this.prisma.invoice.aggregate({ where: { ...invoiceOf, status: 'AWAITING_PAYMENT' }, _sum: { balanceCents: true } }),
    ]);
    return {
      visits,
      links,
      records,
      invoices,
      payments,
      paidCents: paid._sum.amountCents ?? 0,
      owedCents: owed._sum.balanceCents ?? 0,
    };
  }
}

const dayOf = (instant: string | null | undefined) => (instant ? businessDate(new Date(instant)) : null);

/** `files` null when the notes' files could not be read. */
export function toClientDetails(
  node: ClientNode,
  own: ClientOwnRecords,
  now: Date,
  files: JobberNoteFile[] | null,
  authors: readonly AuthorNode[] = [],
): JobberClientDetails {
  const today = businessDate(now);
  const authorOf = new Map(
    authors.flatMap((entry) => (entry.id ? [[entry.id, entry.createdBy?.name?.full?.trim() || null] as const] : [])),
  );
  const visits: JobberClientVisit[] = own.visits.map((visit) => {
    const payload = visit.payload ?? {};
    const number = payload.job?.jobNumber;
    return {
      jobberVisitId: visit.jobberVisitId,
      title: payload.title?.trim() || null,
      instructions: payload.instructions?.trim() || null,
      jobberJobId: visit.jobberJobId ?? payload.job?.id ?? null,
      jobNumber: number === null || number === undefined || number === '' ? null : String(number),
      date: dayOf(payload.startAt),
      startAt: payload.startAt && !payload.allDay ? new Date(payload.startAt).toISOString() : null,
      completed: Boolean(payload.completedAt),
      team: (payload.assignedUsers?.nodes ?? []).map((user) => user.name?.full?.trim() ?? '').filter(Boolean),
    };
  });

  // A property the office linked, then any other the client's visits name.
  const properties = new Map<string, JobberClientProperty>();
  for (const link of own.links)
    properties.set(link.jobberPropertyId, {
      jobberPropertyId: link.jobberPropertyId,
      address: link.jobberAddress?.trim() || 'No address',
      buildingId: link.status === JobberLinkStatus.LINKED ? link.propertywareBuildingId : null,
    });
  for (const visit of own.visits) {
    const property = visit.payload?.property;
    const address = oneLine(property?.address);
    const id = property?.id ?? address;
    if (id && address && !properties.has(id)) properties.set(id, { jobberPropertyId: property?.id ?? null, address, buildingId: null });
  }

  // A job is its visits: where it stands, and the day to show beside it.
  const jobs = new Map<string, JobberClientVisit[]>();
  for (const visit of visits) if (visit.jobberJobId) jobs.set(visit.jobberJobId, [...(jobs.get(visit.jobberJobId) ?? []), visit]);
  const work: JobberClientWork[] = [
    ...[...jobs].map(([jobberId, of]): JobberClientWork => {
      const open = of.filter((visit) => !visit.completed && visit.date).sort((a, b) => a.date!.localeCompare(b.date!));
      const dated = of.filter((visit) => visit.date).sort((a, b) => b.date!.localeCompare(a.date!));
      return {
        kind: 'JOB',
        jobberId,
        number: of.find((visit) => visit.jobNumber)?.jobNumber ?? null,
        title: of[0]?.title ?? null,
        status: null,
        standing: jobberJobStanding(of, today),
        date: open[0]?.date ?? dated[0]?.date ?? null,
      };
    }),
    ...own.records.map(
      (record): JobberClientWork => ({
        kind: record.kind === JobberRecordKind.QUOTE ? 'QUOTE' : 'REQUEST',
        jobberId: record.jobberId,
        number: record.number,
        title: record.title,
        status: record.status,
        standing: null,
        date: record.occursAt ? businessDate(record.occursAt) : null,
      }),
    ),
  ].sort((a, b) => (b.date ?? '9999').localeCompare(a.date ?? '9999'));

  return {
    jobberClientId: node.id,
    name: node.name?.trim() || null,
    companyName: node.companyName?.trim() || null,
    archived: Boolean(node.isArchived),
    phones: (node.phones ?? []).flatMap((phone) =>
      phone.number?.trim()
        ? [{ number: phone.number.trim(), description: phone.description?.trim() || null, primary: Boolean(phone.primary) }]
        : [],
    ),
    emails: (node.emails ?? []).flatMap((email) =>
      email.address?.trim()
        ? [{ address: email.address.trim(), description: email.description?.trim() || null, primary: Boolean(email.primary) }]
        : [],
    ),
    billingAddress: oneLine(node.billingAddress),
    url: node.jobberWebUri ?? null,
    notes: notesWithFiles(
      (node.notes?.nodes ?? []).map((note) => ({
        message: note.message?.trim() ?? '',
        createdAt: note.createdAt ?? null,
        author: (note.id ? authorOf.get(note.id) : null) ?? null,
      })),
      files ?? [],
    ).filter((note) => note.message || note.files?.length),
    notesTotal: node.notes?.totalCount ?? node.notes?.nodes.length ?? 0,
    noteFiles: files === null ? null : [],
    properties: [...properties.values()],
    work,
    visits,
    invoices: own.invoices.map(toBillingInvoice),
    payments: own.payments.map((payment) => ({
      invoiceId: payment.invoiceId,
      invoiceNumber: payment.invoice.number,
      paidOn: payment.paidOn.toISOString().slice(0, 10),
      amount: payment.amountCents / 100,
    })),
    lifetimeValue: own.paidCents / 100,
    balance: own.owedCents / 100,
    readAt: now.toISOString(),
  };
}
