import { Inject, Injectable, Logger } from '@nestjs/common';
import { notesWithFiles, type JobberVisitDetails } from '@texasrenters/shared';

import { businessDate } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { withTenant } from '../../database/tenant-context';
import { JobberClient } from './jobber.client';

/** Read again from Jobber after this long; a second open within it is answered from the copy. */
const FRESH_MS = 5 * 60_000;
/** Most visits remembered at once, across every organization. */
const REMEMBERED = 500;
/** Most reads from Jobber a Texas day an organization, however often Details is opened. */
export const DAILY_CEILING = 600;

// Every field here is one the schema probe printed for Visit, Job and Client on
// the live account (2026-11-25), so the read cannot fail on a name Jobber lacks.
const DETAILS_QUERY = `
  query VisitDetails($ids: [EncodedId!]) {
    visits(first: 1, filter: { ids: $ids }) {
      nodes {
        id title instructions startAt allDay completedAt incompleteJobFormsCount
        job { id jobNumber title jobberWebUri }
        client { name defaultPhones defaultEmails jobberWebUri }
        property { address { street1 street2 city province postalCode } }
        assignedUsers(first: 5) { nodes { name { full } } }
        notes(first: 10) {
          totalCount
          nodes { __typename ... on JobNote { id message createdAt } ... on ClientNote { message createdAt } }
        }
      }
    }
  }`;

// JobLineItem's fields were not in the probe's output: read on their own, so a
// name Jobber does not have costs the line items and nothing else.
const LINE_ITEMS_QUERY = `
  query VisitLineItems($ids: [EncodedId!]) {
    visits(first: 1, filter: { ids: $ids }) {
      nodes { lineItems(first: 20) { nodes { name description quantity totalPrice } } }
    }
  }`;

// The files on the job's notes, by the names the mirror's file copy already
// reads on Job (`mirrorFilesQuery`). On their own as well: a visit whose job
// cannot answer costs the attachments and nothing else.
const NOTE_FILES = 20;
const NOTE_FILES_QUERY = `
  query VisitNoteFiles($ids: [EncodedId!]) {
    visits(first: 1, filter: { ids: $ids }) {
      nodes { job { noteAttachments(first: ${NOTE_FILES}) { totalCount nodes { fileName contentType url createdAt } } } }
    }
  }`;

// Who wrote each note, as Jobber's Notes tab names them (the office, 2026-12-18,
// with the two windows side by side: "make jobber and the inspection app the
// same as possible"). The name the job's page already reads for its own notes.
// On its own: a visit this cannot be answered for costs the names, nothing else.
const NOTE_AUTHORS_QUERY = `
  query VisitNoteAuthors($ids: [EncodedId!]) {
    visits(first: 1, filter: { ids: $ids }) {
      nodes { notes(first: 10) { nodes { __typename ... on JobNote { id createdBy { __typename ... on User { name { full } } } } } } }
    }
  }`;

type Strings = string | string[] | null | undefined;
interface NoteAuthorsNode {
  notes?: { nodes: { id?: string | null; createdBy?: { name?: { full?: string | null } | null } | null }[] } | null;
}
interface DetailsNode {
  id: string;
  title?: string | null;
  instructions?: string | null;
  startAt?: string | null;
  allDay?: boolean | null;
  completedAt?: string | null;
  incompleteJobFormsCount?: number | null;
  job?: { id?: string | null; jobNumber?: number | string | null; title?: string | null; jobberWebUri?: string | null } | null;
  client?: { name?: string | null; defaultPhones?: Strings; defaultEmails?: Strings; jobberWebUri?: string | null } | null;
  property?: {
    address?: { street1?: string | null; street2?: string | null; city?: string | null; province?: string | null; postalCode?: string | null } | null;
  } | null;
  assignedUsers?: { nodes: { name?: { full?: string | null } | null }[] } | null;
  notes?: { totalCount?: number | null; nodes: { id?: string | null; message?: string | null; createdAt?: string | null }[] } | null;
}
interface LineItemsNode {
  lineItems?: {
    nodes: { name?: string | null; description?: string | null; quantity?: number | null; totalPrice?: number | null }[];
  } | null;
}

interface NoteFilesNode {
  job?: {
    noteAttachments?: {
      totalCount?: number | null;
      nodes: { fileName?: string | null; contentType?: string | null; url?: string | null; createdAt?: string | null }[];
    } | null;
  } | null;
}

const list = (value: Strings) =>
  (Array.isArray(value) ? value : (value ?? '').split(','))
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * One visit's "Visit details", read from Jobber when the office opens it
 * (2026-11-25: "when details is clicked a new modal will pop up like this").
 *
 * Read-only: nothing here writes to Jobber. One open is at most four Jobber
 * queries (the visit, its line items, its notes' files, its notes' authors -- Jobber's API is not
 * billed, it is rate-limited), the same visit opened again within five minutes is none, and an
 * organization reads no more than DAILY_CEILING a Texas day -- so a page left
 * open, or a click held down, cannot spend the account's rate limit.
 */
@Injectable()
export class JobberVisitDetailsService {
  private readonly logger = new Logger(JobberVisitDetailsService.name);
  private readonly remembered = new Map<string, { at: number; details: JobberVisitDetails }>();
  private readonly reads = new Map<string, { day: string; count: number }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
  ) {}

  async details(organizationId: string, jobberVisitId: string, now = new Date()): Promise<JobberVisitDetails> {
    const key = `${organizationId}:${jobberVisitId}`;
    const copy = this.remembered.get(key);
    if (copy && now.getTime() - copy.at < FRESH_MS) return copy.details;

    // Only a visit the sync stored for this organization: an id from anywhere
    // else is not read from Jobber on its behalf.
    const stored = await withTenant(organizationId, () =>
      this.prisma.jobberVisitImport.findFirst({ where: { organizationId, jobberVisitId }, select: { id: true } }),
    );
    if (!stored) throw new ApplicationError(404, 'JOBBER_VISIT_NOT_FOUND', 'That visit is not one the sync has from Jobber.');

    const day = businessDate(now);
    const read = this.reads.get(organizationId);
    const count = read?.day === day ? read.count : 0;
    if (count >= DAILY_CEILING)
      throw new ApplicationError(429, 'JOBBER_DETAILS_CEILING', 'Visit details from Jobber are paused until tomorrow. Open the visit in Jobber.');
    this.reads.set(organizationId, { day, count: count + 1 });

    const ask = <T>(query: string) =>
      withTenant(organizationId, () => this.client.request<T>(organizationId, query, { ids: [jobberVisitId] }));
    const [main, lines, files, authors] = await Promise.allSettled([
      ask<{ visits: { nodes: DetailsNode[] } }>(DETAILS_QUERY),
      ask<{ visits: { nodes: LineItemsNode[] } }>(LINE_ITEMS_QUERY),
      ask<{ visits: { nodes: NoteFilesNode[] } }>(NOTE_FILES_QUERY),
      ask<{ visits: { nodes: NoteAuthorsNode[] } }>(NOTE_AUTHORS_QUERY),
    ]);
    if (main.status === 'rejected') throw main.reason;
    if (lines.status === 'rejected')
      this.logger.warn({ event: 'jobber_visit_line_items_failed', organizationId, message: String(lines.reason?.message ?? lines.reason) });

    if (files.status === 'rejected')
      this.logger.warn({ event: 'jobber_visit_note_files_failed', organizationId, message: String(files.reason?.message ?? files.reason) });

    if (authors.status === 'rejected')
      this.logger.warn({ event: 'jobber_visit_note_authors_failed', organizationId, message: String(authors.reason?.message ?? authors.reason) });

    const node = main.value.visits.nodes[0];
    if (!node) throw new ApplicationError(404, 'JOBBER_VISIT_NOT_FOUND', 'Jobber no longer has that visit.');
    const details = toDetails(
      node,
      lines.status === 'fulfilled' ? (lines.value.visits.nodes[0] ?? null) : undefined,
      now,
      files.status === 'fulfilled' ? (files.value.visits.nodes[0] ?? null) : undefined,
      authors.status === 'fulfilled' ? (authors.value.visits.nodes[0] ?? null) : null,
    );

    if (this.remembered.size >= REMEMBERED) this.remembered.delete(this.remembered.keys().next().value!);
    this.remembered.set(key, { at: now.getTime(), details });
    return details;
  }
}

/**
 * `lines` undefined when the line items could not be read; null when Jobber
 * returned no visit for them. `files` the same, for the notes' attachments.
 * `authors` null when who wrote the notes could not be read: they are then unnamed.
 */
export function toDetails(
  node: DetailsNode,
  lines: LineItemsNode | null | undefined,
  now: Date,
  files?: NoteFilesNode | null,
  authors?: NoteAuthorsNode | null,
): JobberVisitDetails {
  const attached = files?.job?.noteAttachments;
  const authorOf = new Map(
    (authors?.notes?.nodes ?? []).flatMap((entry) => (entry.id ? [[entry.id, entry.createdBy?.name?.full?.trim() || null] as const] : [])),
  );
  // Jobber's own links, over HTTPS, or they are not shown: the browser opens what is here.
  const noteFiles = (attached?.nodes ?? [])
    .filter((file): file is typeof file & { url: string } => typeof file.url === 'string' && file.url.startsWith('https://'))
    .map((file) => ({
      name: file.fileName?.trim() || null,
      contentType: file.contentType?.trim() || null,
      url: file.url,
      createdAt: file.createdAt ?? null,
    }));
  const address = node.property?.address;
  const region = [address?.province, address?.postalCode].map((part) => part?.trim()).filter(Boolean).join(' ');
  const cityLine = [address?.city?.trim(), region].filter(Boolean).join(', ');
  const jobNumber = node.job?.jobNumber;
  return {
    jobberVisitId: node.id,
    title: node.title ?? null,
    completed: Boolean(node.completedAt),
    startAt: node.startAt && !node.allDay ? new Date(node.startAt).toISOString() : null,
    date: node.startAt ? businessDate(new Date(node.startAt)) : null,
    addressLines: [address?.street1, address?.street2, cityLine].map((line) => line?.trim() ?? '').filter(Boolean),
    instructions: node.instructions?.trim() || null,
    job: node.job
      ? {
          id: node.job.id ?? null,
          number: jobNumber === null || jobNumber === undefined || jobNumber === '' ? null : String(jobNumber),
          title: node.job.title ?? null,
          url: node.job.jobberWebUri ?? null,
        }
      : null,
    team: (node.assignedUsers?.nodes ?? []).map((user) => user.name?.full?.trim() ?? '').filter(Boolean),
    client: node.client
      ? {
          name: node.client.name ?? null,
          phones: list(node.client.defaultPhones),
          emails: list(node.client.defaultEmails),
          url: node.client.jobberWebUri ?? null,
        }
      : null,
    // As Jobber's Notes tab: newest first, each with who wrote it and the pictures added with it.
    // A note that is only pictures is a note all the same; one with neither words nor files is left out.
    notes: notesWithFiles(
      (node.notes?.nodes ?? []).map((note) => ({
        message: note.message?.trim() ?? '',
        createdAt: note.createdAt ?? null,
        author: (note.id ? authorOf.get(note.id) : null) ?? null,
      })),
      noteFiles,
    ).filter((note) => note.message || note.files?.length),
    notesTotal: node.notes?.totalCount ?? node.notes?.nodes.length ?? 0,
    noteFiles:
      files === undefined
        ? null
        : noteFiles,
    noteFilesTotal: attached?.totalCount ?? attached?.nodes.length ?? 0,
    checklistsToDo: node.incompleteJobFormsCount ?? null,
    lineItems:
      lines === undefined
        ? null
        : (lines?.lineItems?.nodes ?? []).map((item) => ({
            name: item.name ?? null,
            description: item.description?.trim() || null,
            quantity: item.quantity ?? null,
            totalPrice: item.totalPrice ?? null,
          })),
    readAt: now.toISOString(),
  };
}
