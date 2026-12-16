import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  jobberJobStanding,
  notesWithFiles,
  type JobberBillingInvoice,
  type JobberJobCosting,
  type JobberJobDetails,
  type JobberJobExpense,
  type JobberJobLabor,
  type JobberJobLineItem,
  type JobberJobList,
  type JobberJobListItem,
  type JobberJobVisit,
  type JobberNoteFile,
} from '@texasrenters/shared';

import { MADE_IN_CONSOLE } from '../../admin/shown-invoices';
import { businessDate } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { withTenant } from '../../database/tenant-context';
import { JobberClient } from './jobber.client';

/** Read a job again from Jobber after this long; a second open within it is answered from the copy. */
const FRESH_MS = 5 * 60_000;
/** Most jobs remembered at once, across every organization. */
const REMEMBERED = 300;
/** Most job pages read from Jobber a Texas day an organization, however often they are opened. */
export const JOB_DAILY_CEILING = 400;
export const JOB_PAGE_SIZE = 50;

// Every field here is one the mirror already reads for a job on the live
// account (2026-11-25), plus `jobberWebUri`, which Visit details reads on a
// visit's job. So the main read cannot fail on a name Jobber lacks.
const JOB_QUERY = `
  query JobPage($id: EncodedId!) {
    job(id: $id) {
      id jobNumber title instructions jobStatus jobType startAt endAt completedAt total jobberWebUri
      client { id name }
      property { address { street1 street2 city province postalCode } }
      notes(first: 50) { totalCount nodes { __typename ... on JobNote { id message createdAt } } }
    }
  }`;

// `Job.visits` is verified, and so is every field asked of a visit. Read on its
// own all the same, so a refusal costs the visits and nothing else.
const JOB_VISITS_QUERY = `
  query JobPageVisits($id: EncodedId!) {
    job(id: $id) {
      visits(first: 50) {
        nodes { id title instructions startAt allDay completedAt assignedUsers(first: 5) { nodes { name { full } } } }
      }
    }
  }`;

// A job's own line items were not in the probe's output: read on their own, so
// a name Jobber does not have costs the line items and nothing else.
const JOB_LINE_ITEMS_QUERY = `
  query JobPageLineItems($id: EncodedId!) {
    job(id: $id) { lineItems(first: 50) { nodes { name description quantity unitPrice totalPrice } } }
  }`;

// The files on the job's notes, by the names Visit details and the mirror's
// file copy already read on Job.
export const JOB_NOTE_FILES = 50;
const JOB_NOTE_FILES_QUERY = `
  query JobPageNoteFiles($id: EncodedId!) {
    job(id: $id) { noteAttachments(first: ${JOB_NOTE_FILES}) { totalCount nodes { fileName contentType url createdAt } } }
  }`;

/*
 * The rest of Jobber's job page (the office, 2026-12-04: "full job details the
 * same as jobber"). NONE of the names below has been checked against Jobber's
 * live schema -- there was no way to ask it when this was written. So each is
 * a read of its own: one Jobber refuses costs that part of the page, which
 * then says it could not be read and points to Jobber, and is not asked for
 * again for UNREAD_REST_MS -- a name Jobber does not have is not sent on every
 * open of every job.
 */
const JOB_NOTE_AUTHORS_QUERY = `
  query JobPageNoteAuthors($id: EncodedId!) {
    job(id: $id) {
      notes(first: 50) { nodes { __typename ... on JobNote { id createdBy { __typename ... on User { name { full } } } } } }
    }
  }`;
const JOB_LABOR_QUERY = `
  query JobPageLabor($id: EncodedId!) {
    job(id: $id) { timeSheetEntries(first: 50) { nodes { startAt endAt finalDuration note user { name { full } } } } }
  }`;
const JOB_EXPENSES_QUERY = `
  query JobPageExpenses($id: EncodedId!) {
    job(id: $id) { expenses(first: 50) { nodes { title description date total } } }
  }`;
const JOB_COSTING_QUERY = `
  query JobPageCosting($id: EncodedId!) {
    job(id: $id) { jobCosting { totalRevenue totalCost profitAmount profitPercentage } }
  }`;
/** How long a part Jobber refused is left alone. */
export const UNREAD_REST_MS = 30 * 60_000;

interface Address {
  street1?: string | null;
  street2?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
}
interface JobNode {
  id: string;
  jobNumber?: number | string | null;
  title?: string | null;
  instructions?: string | null;
  jobStatus?: string | null;
  jobType?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  completedAt?: string | null;
  total?: number | null;
  jobberWebUri?: string | null;
  client?: { id?: string | null; name?: string | null } | null;
  property?: { address?: Address | null } | null;
  notes?: { totalCount?: number | null; nodes: { id?: string | null; message?: string | null; createdAt?: string | null }[] } | null;
}
interface FileNode {
  fileName?: string | null;
  contentType?: string | null;
  url?: string | null;
  createdAt?: string | null;
}
interface AuthorNode {
  id?: string | null;
  createdBy?: { name?: { full?: string | null } | null } | null;
}
interface LaborNode {
  startAt?: string | null;
  endAt?: string | null;
  finalDuration?: number | null;
  note?: string | null;
  user?: { name?: { full?: string | null } | null } | null;
}
interface ExpenseNode {
  title?: string | null;
  description?: string | null;
  date?: string | null;
  total?: number | null;
}
interface CostingNode {
  totalRevenue?: number | null;
  totalCost?: number | null;
  profitAmount?: number | null;
  profitPercentage?: number | null;
}
/** What the page's other reads brought back; a part left out could not be read. */
export interface JobPageParts {
  files?: { totalCount?: number | null; nodes: FileNode[] } | null;
  authors?: AuthorNode[];
  labor?: LaborNode[];
  expenses?: ExpenseNode[];
  /** Null when Jobber has no costing for the job. */
  costing?: CostingNode | null;
  invoices?: JobberBillingInvoice[];
  /** Jobber's own words for why a part was refused; see `JobberJobDetails.unread`. */
  unread?: Partial<Record<'labor' | 'expenses' | 'costing', string>>;
}
interface VisitNode {
  id: string;
  title?: string | null;
  instructions?: string | null;
  startAt?: string | null;
  allDay?: boolean | null;
  completedAt?: string | null;
  assignedUsers?: { nodes: { name?: { full?: string | null } | null }[] } | null;
}
interface LineNode {
  name?: string | null;
  description?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  totalPrice?: number | null;
}
interface ListRow {
  id: string;
  number: string | null;
  title: string | null;
  client: string | null;
  address: string | null;
  visits: bigint | number;
  completed: bigint | number;
  first_at: Date | null;
  last_at: Date | null;
  days: Array<{ at: string | null; done: boolean }> | null;
  team: string[] | null;
  total: bigint | number;
}

/**
 * Jobber's jobs as pages of this app (the office, 2026-12-02: "also add a job
 * page"). Read-only: nothing here writes to Jobber or to an inspection.
 *
 * The list never calls Jobber. It is the jobs the sync already holds a visit
 * of, grouped from this app's own table and scoped to the organization, so it
 * can be searched and paged as often as anybody likes.
 *
 * One job's page reads Jobber: at most eight queries an open (Jobber's API is
 * rate-limited, not billed), none for the same job opened again within five
 * minutes, and no more than JOB_DAILY_CEILING opens a Texas day an
 * organization. Only a job the sync has a visit of for this organization is
 * ever asked for. Its invoices are this app's own copy: one read of its
 * database, and nothing asked of Jobber for them.
 */
@Injectable()
export class JobberJobService {
  private readonly logger = new Logger(JobberJobService.name);
  private readonly remembered = new Map<string, { at: number; details: JobberJobDetails }>();
  private readonly reads = new Map<string, { day: string; count: number }>();
  /** Parts Jobber refused, and until when each is left alone. */
  private readonly resting = new Map<string, number>();
  /** What Jobber last said when it refused a part, by the part: shown on the page beside "could not be read". */
  private readonly refused = new Map<string, string>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  async list(organizationId: string, query: { search?: string; page?: string | number }, now = new Date()): Promise<JobberJobList> {
    const page = Math.max(1, Math.min(10_000, Math.trunc(Number(query.page)) || 1));
    const words = (query.search ?? '').trim().slice(0, 100);
    const like = `%${words.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const matches = words
      ? Prisma.sql`AND (
          visit.payload->>'title' ILIKE ${like}
          OR visit.payload->'job'->>'jobNumber' ILIKE ${like}
          OR visit.payload->'client'->>'name' ILIKE ${like}
          OR visit.payload->'property'->'address'->>'street1' ILIKE ${like}
        )`
      : Prisma.empty;
    const rows = await withTenant(organizationId, () =>
      this.prisma.$queryRaw<ListRow[]>`
        WITH job AS (
          SELECT COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') AS id,
                 max(visit.payload->'job'->>'jobNumber') AS number,
                 (array_agg(visit.payload->>'title' ORDER BY visit.payload->>'startAt' DESC NULLS LAST))[1] AS title,
                 max(visit.payload->'client'->>'name') AS client,
                 max(visit.payload->'property'->'address'->>'street1') AS address,
                 count(*) AS visits,
                 count(*) FILTER (WHERE visit.payload->>'completedAt' IS NOT NULL) AS completed,
                 min((visit.payload->>'startAt')::timestamptz) AS first_at,
                 max((visit.payload->>'startAt')::timestamptz) AS last_at,
                 jsonb_agg(jsonb_build_object('at', visit.payload->>'startAt', 'done', visit.payload->>'completedAt' IS NOT NULL)) AS days
            FROM "JobberVisitImport" AS visit
           WHERE visit."organizationId" = ${organizationId}::uuid
             AND visit.payload IS NOT NULL
             AND COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') IS NOT NULL
             ${matches}
           GROUP BY 1
        )
        SELECT job.*,
               count(*) OVER () AS total,
               -- Everyone on its visits. Asked for the page's jobs only, after the limit.
               ARRAY(
                 SELECT DISTINCT node->'name'->>'full'
                   FROM "JobberVisitImport" AS other,
                        jsonb_array_elements(
                          CASE WHEN jsonb_typeof(other.payload->'assignedUsers'->'nodes') = 'array'
                               THEN other.payload->'assignedUsers'->'nodes'
                               ELSE '[]'::jsonb END
                        ) AS node
                  WHERE other."organizationId" = ${organizationId}::uuid
                    AND COALESCE(other."jobberJobId", other.payload->'job'->>'id') = job.id
                    AND node->'name'->>'full' IS NOT NULL
               ) AS team
          FROM job
         ORDER BY job.last_at DESC NULLS LAST, job.id
         LIMIT ${JOB_PAGE_SIZE} OFFSET ${(page - 1) * JOB_PAGE_SIZE}
      `,
    );
    const today = businessDate(now);
    const items: JobberJobListItem[] = rows.map((row) => ({
      jobberJobId: row.id,
      number: row.number,
      title: row.title?.trim() || null,
      client: row.client?.trim() || null,
      address: row.address?.trim() || null,
      standing: jobberJobStanding(
        (row.days ?? []).map((day) => ({ date: day.at ? businessDate(new Date(day.at)) : null, completed: day.done })),
        today,
      ),
      visits: Number(row.visits),
      visitsCompleted: Number(row.completed),
      firstDate: row.first_at ? businessDate(row.first_at) : null,
      lastDate: row.last_at ? businessDate(row.last_at) : null,
      team: [...(row.team ?? [])].sort((a, b) => a.localeCompare(b)),
    }));
    return { items, page, pageSize: JOB_PAGE_SIZE, total: Number(rows[0]?.total ?? 0) };
  }

  /** Lets the next open read the job from Jobber again: visits were just added to it here (2026-12-10). */
  forget(organizationId: string, jobberJobId: string) {
    this.remembered.delete(`${organizationId}:${jobberJobId}`);
  }

  async details(organizationId: string, jobberJobId: string, now = new Date()): Promise<JobberJobDetails> {
    const key = `${organizationId}:${jobberJobId}`;
    const copy = this.remembered.get(key);
    if (copy && now.getTime() - copy.at < FRESH_MS) return this.withInspections(organizationId, copy.details);

    // Only a job the sync has a visit of for this organization: an id from
    // anywhere else is not read from Jobber on its behalf.
    const known = await withTenant(organizationId, () =>
      this.prisma.$queryRaw<Array<{ found: number }>>`
        SELECT 1 AS found
          FROM "JobberVisitImport" AS visit
         WHERE visit."organizationId" = ${organizationId}::uuid
           AND COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') = ${jobberJobId}
         LIMIT 1
      `,
    );
    if (!known.length) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'That job is not one the sync has from Jobber.');

    const day = businessDate(now);
    const read = this.reads.get(organizationId);
    const count = read?.day === day ? read.count : 0;
    if (count >= JOB_DAILY_CEILING)
      throw new ApplicationError(429, 'JOBBER_JOB_CEILING', 'Job pages from Jobber are paused until tomorrow. Open the job in Jobber.');
    this.reads.set(organizationId, { day, count: count + 1 });

    const ask = <T>(query: string) =>
      withTenant(organizationId, () => this.client.request<T>(organizationId, query, { id: jobberJobId }));
    // A part Jobber refused lately is not asked for: it answers as refused.
    const part = <T>(name: string, query: string): Promise<T> =>
      (this.resting.get(name) ?? 0) > now.getTime() ? Promise.reject(new Error('resting')) : ask<T>(query);
    const [main, visits, lines, files, authors, labor, expenses, costing, invoices] = await Promise.allSettled([
      ask<{ job: JobNode | null }>(JOB_QUERY),
      ask<{ job: { visits?: { nodes: VisitNode[] } | null } | null }>(JOB_VISITS_QUERY),
      ask<{ job: { lineItems?: { nodes: LineNode[] } | null } | null }>(JOB_LINE_ITEMS_QUERY),
      ask<{ job: { noteAttachments?: JobPageParts['files'] } | null }>(JOB_NOTE_FILES_QUERY),
      part<{ job: { notes?: { nodes: AuthorNode[] } | null } | null }>('note_authors', JOB_NOTE_AUTHORS_QUERY),
      part<{ job: { timeSheetEntries?: { nodes: LaborNode[] } | null } | null }>('labor', JOB_LABOR_QUERY),
      part<{ job: { expenses?: { nodes: ExpenseNode[] } | null } | null }>('expenses', JOB_EXPENSES_QUERY),
      part<{ job: { jobCosting?: CostingNode | null } | null }>('costing', JOB_COSTING_QUERY),
      this.invoices(organizationId, jobberJobId),
    ]);
    if (main.status === 'rejected') throw main.reason;
    const named = { visits, line_items: lines, note_files: files, note_authors: authors, labor, expenses, costing, invoices };
    for (const [name, answer] of Object.entries(named)) {
      // Read again: whatever Jobber refused it for before no longer holds.
      if (answer.status === 'fulfilled') this.refused.delete(name);
      if (answer.status !== 'rejected' || answer.reason?.message === 'resting') continue;
      this.logger.warn({ event: `jobber_job_${name}_failed`, organizationId, message: String(answer.reason?.message ?? answer.reason) });
      this.refused.set(name, String(answer.reason?.message ?? answer.reason).slice(0, 300));
      if (['note_authors', 'labor', 'expenses', 'costing'].includes(name)) this.resting.set(name, now.getTime() + UNREAD_REST_MS);
    }

    const node = main.value.job;
    if (!node) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'Jobber no longer has that job.');
    const details = toJobDetails(
      node,
      visits.status === 'fulfilled' ? (visits.value.job?.visits?.nodes ?? []) : null,
      lines.status === 'fulfilled' ? (lines.value.job?.lineItems?.nodes ?? []) : null,
      now,
      {
        ...(files.status === 'fulfilled' ? { files: files.value?.job?.noteAttachments ?? null } : {}),
        ...(authors.status === 'fulfilled' ? { authors: authors.value?.job?.notes?.nodes ?? [] } : {}),
        ...(labor.status === 'fulfilled' ? { labor: labor.value?.job?.timeSheetEntries?.nodes ?? [] } : {}),
        ...(expenses.status === 'fulfilled' ? { expenses: expenses.value?.job?.expenses?.nodes ?? [] } : {}),
        ...(costing.status === 'fulfilled' ? { costing: costing.value?.job?.jobCosting ?? null } : {}),
        ...(invoices.status === 'fulfilled' ? { invoices: invoices.value } : {}),
        // Why each part that was not read was refused, the last time Jobber was asked for it.
        unread: Object.fromEntries(
          (['labor', 'expenses', 'costing'] as const).flatMap((name) => {
            const why = { labor, expenses, costing }[name].status === 'rejected' ? this.refused.get(name) : undefined;
            return why ? [[name, why] as const] : [];
          }),
        ),
      },
    );

    if (this.remembered.size >= REMEMBERED) this.remembered.delete(this.remembered.keys().next().value!);
    this.remembered.set(key, { at: now.getTime(), details });
    return this.withInspections(organizationId, details);
  }

  /**
   * Each visit with the inspection here that carries it (2026-12-16).
   *
   * The job's page had no way to invoice it: its Billing said "No invoice for
   * this job here yet" and nothing more, and a job from Jobber reads as one
   * this app cannot bill (the office, job 21294: "it came from jobber ... we
   * need to be able to generate an invoice"). The inspection is what an
   * invoice is made for, so the page needs it for each visit.
   *
   * Read on every open, never kept with the copy above: an inspection made
   * after the page was read from Jobber -- a property linked a minute ago --
   * is there at once. One read of this app's own database.
   */
  private async withInspections(organizationId: string, details: JobberJobDetails): Promise<JobberJobDetails> {
    const visits = details.visits;
    if (!visits?.length) return details;
    const rows = await withTenant(organizationId, () =>
      this.prisma.inspection.findMany({
        where: { organizationId, jobberVisitId: { in: visits.map((visit) => visit.jobberVisitId) } },
        select: { id: true, status: true, jobberVisitId: true },
      }),
    );
    const carrying = new Map(rows.map((row) => [row.jobberVisitId, { id: row.id, status: row.status as string }]));
    return {
      ...details,
      visits: visits.map((visit) => ({ ...visit, inspection: carrying.get(visit.jobberVisitId) ?? null })),
    };
  }

  /** The job's invoices made in this app (2026-12-16: not Jobber's or Xero's copies). One read of its own database. */
  private async invoices(organizationId: string, jobberJobId: string): Promise<JobberBillingInvoice[]> {
    const rows = await withTenant(organizationId, () =>
      this.prisma.invoice.findMany({
        where: { organizationId, jobberJobId, ...MADE_IN_CONSOLE },
        orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
        take: 50,
        select: BILLING_INVOICE_SELECT,
      }),
    );
    return rows.map(toBillingInvoice);
  }
}

export const BILLING_INVOICE_SELECT = {
  id: true,
  number: true,
  subject: true,
  status: true,
  issuedOn: true,
  dueOn: true,
  totalCents: true,
  balanceCents: true,
  jobNumber: true,
} as const;

/** A `@db.Date` is the day itself at midnight UTC. */
const dateOnly = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

export function toBillingInvoice(row: {
  id: string;
  number: string | null;
  subject: string;
  status: string;
  issuedOn: Date | null;
  dueOn: Date | null;
  totalCents: number;
  balanceCents: number;
  jobNumber: string | null;
}): JobberBillingInvoice {
  return {
    id: row.id,
    number: row.number,
    subject: row.subject,
    status: row.status,
    issuedOn: dateOnly(row.issuedOn),
    dueOn: dateOnly(row.dueOn),
    total: row.totalCents / 100,
    balance: row.balanceCents / 100,
    jobNumber: row.jobNumber,
  };
}

/** Jobber's own links over HTTPS, or the file is not shown: the browser opens what is here. */
export function toNoteFiles(nodes: readonly FileNode[] | null | undefined): JobberNoteFile[] {
  return (nodes ?? [])
    .filter((file): file is FileNode & { url: string } => typeof file.url === 'string' && file.url.startsWith('https://'))
    .map((file) => ({
      name: file.fileName?.trim() || null,
      contentType: file.contentType?.trim() || null,
      url: file.url,
      createdAt: file.createdAt ?? null,
    }));
}

const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const dayOf = (instant: string | null | undefined) => (instant ? businessDate(new Date(instant)) : null);

/** `visits` and `lines` are null when Jobber could not be read for them. */
export function toJobDetails(
  node: JobNode,
  visits: VisitNode[] | null,
  lines: LineNode[] | null,
  now: Date,
  parts: JobPageParts = {},
): JobberJobDetails {
  const authorOf = new Map(
    (parts.authors ?? []).flatMap((entry) => (entry.id ? [[entry.id, entry.createdBy?.name?.full?.trim() || null] as const] : [])),
  );
  const files = parts.files === undefined ? null : toNoteFiles(parts.files?.nodes);
  const labor: JobberJobLabor[] | null =
    parts.labor === undefined
      ? null
      : parts.labor
          .map((entry) => ({
            person: entry.user?.name?.full?.trim() || null,
            date: dayOf(entry.startAt),
            startAt: entry.startAt ? new Date(entry.startAt).toISOString() : null,
            endAt: entry.endAt ? new Date(entry.endAt).toISOString() : null,
            seconds: amount(entry.finalDuration),
            note: entry.note?.trim() || null,
          }))
          .sort((a, b) => (b.startAt ?? '').localeCompare(a.startAt ?? ''));
  const expenses: JobberJobExpense[] | null =
    parts.expenses === undefined
      ? null
      : parts.expenses.map((expense) => ({
          title: expense.title?.trim() || null,
          description: expense.description?.trim() || null,
          date: expense.date ? (/^\d{4}-\d{2}-\d{2}$/.test(expense.date) ? expense.date : dayOf(expense.date)) : null,
          total: amount(expense.total),
        }));
  const costing: JobberJobCosting | null =
    parts.costing === undefined || parts.costing === null
      ? null
      : {
          revenue: amount(parts.costing.totalRevenue),
          cost: amount(parts.costing.totalCost),
          profit: amount(parts.costing.profitAmount),
          profitPercent: amount(parts.costing.profitPercentage),
        };
  const address = node.property?.address;
  const region = [address?.province, address?.postalCode].map((part) => part?.trim()).filter(Boolean).join(' ');
  const cityLine = [address?.city?.trim(), region].filter(Boolean).join(', ');
  const number = node.jobNumber;
  const jobVisits: JobberJobVisit[] | null =
    visits &&
    visits
      .map((visit) => ({
        jobberVisitId: visit.id,
        title: visit.title?.trim() || null,
        instructions: visit.instructions?.trim() || null,
        date: dayOf(visit.startAt),
        startAt: visit.startAt && !visit.allDay ? new Date(visit.startAt).toISOString() : null,
        completed: Boolean(visit.completedAt),
        team: (visit.assignedUsers?.nodes ?? []).map((user) => user.name?.full?.trim() ?? '').filter(Boolean),
      }))
      .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
  const jobLines: JobberJobLineItem[] | null =
    lines &&
    lines.map((line) => ({
      name: line.name ?? null,
      description: line.description?.trim() || null,
      quantity: line.quantity ?? null,
      unitPrice: line.unitPrice ?? null,
      totalPrice: line.totalPrice ?? null,
    }));
  return {
    jobberJobId: node.id,
    number: number === null || number === undefined || number === '' ? null : String(number),
    title: node.title?.trim() || null,
    jobType: node.jobType ?? null,
    jobStatus: node.jobStatus ?? null,
    // Without the visits, by the job's own dates: done when Jobber says so, else by the day it starts.
    standing: jobberJobStanding(
      jobVisits ?? [{ date: dayOf(node.startAt), completed: Boolean(node.completedAt) }],
      businessDate(now),
    ),
    startDate: dayOf(node.startAt),
    endDate: dayOf(node.endAt),
    completedAt: node.completedAt ?? null,
    total: typeof node.total === 'number' ? node.total : null,
    instructions: node.instructions?.trim() || null,
    client: node.client?.name?.trim() || null,
    clientId: node.client?.id ?? null,
    addressLines: [address?.street1, address?.street2, cityLine].map((line) => line?.trim() ?? '').filter(Boolean),
    url: node.jobberWebUri ?? null,
    lineItems: jobLines,
    visits: jobVisits,
    // Each file with the note it was added with; a note that is only pictures is a note all the same.
    notes: notesWithFiles(
      (node.notes?.nodes ?? []).map((note) => ({
        message: note.message?.trim() ?? '',
        createdAt: note.createdAt ?? null,
        author: (note.id ? authorOf.get(note.id) : null) ?? null,
      })),
      files ?? [],
    ).filter((note) => note.message || note.files?.length),
    notesTotal: node.notes?.totalCount ?? node.notes?.nodes.length ?? 0,
    // Null when the files could not be read: the notes above are then words only.
    noteFiles: files === null ? null : [],
    noteFilesTotal: parts.files?.totalCount ?? files?.length ?? 0,
    labor,
    expenses,
    costing,
    invoices: parts.invoices ?? [],
    ...(parts.unread && Object.keys(parts.unread).length ? { unread: parts.unread } : {}),
    readAt: now.toISOString(),
  };
}
