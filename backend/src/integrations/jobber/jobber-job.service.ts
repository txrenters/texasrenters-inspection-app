import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  jobberJobStanding,
  type JobberJobDetails,
  type JobberJobLineItem,
  type JobberJobList,
  type JobberJobListItem,
  type JobberJobVisit,
} from '@texasrenters/shared';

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
      client { name }
      property { address { street1 street2 city province postalCode } }
      notes(first: 10) { totalCount nodes { __typename ... on JobNote { message createdAt } } }
    }
  }`;

// `Job.visits` is verified, and so is every field asked of a visit. Read on its
// own all the same, so a refusal costs the visits and nothing else.
const JOB_VISITS_QUERY = `
  query JobPageVisits($id: EncodedId!) {
    job(id: $id) {
      visits(first: 50) {
        nodes { id title startAt allDay completedAt assignedUsers(first: 5) { nodes { name { full } } } }
      }
    }
  }`;

// A job's own line items were not in the probe's output: read on their own, so
// a name Jobber does not have costs the line items and nothing else.
const JOB_LINE_ITEMS_QUERY = `
  query JobPageLineItems($id: EncodedId!) {
    job(id: $id) { lineItems(first: 50) { nodes { name description quantity unitPrice totalPrice } } }
  }`;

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
  client?: { name?: string | null } | null;
  property?: { address?: Address | null } | null;
  notes?: { totalCount?: number | null; nodes: { message?: string | null; createdAt?: string | null }[] } | null;
}
interface VisitNode {
  id: string;
  title?: string | null;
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
 * One job's page reads Jobber: at most three queries an open, none for the
 * same job opened again within five minutes, and no more than
 * JOB_DAILY_CEILING a Texas day an organization. Only a job the sync has a
 * visit of for this organization is ever asked for.
 */
@Injectable()
export class JobberJobService {
  private readonly logger = new Logger(JobberJobService.name);
  private readonly remembered = new Map<string, { at: number; details: JobberJobDetails }>();
  private readonly reads = new Map<string, { day: string; count: number }>();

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

  async details(organizationId: string, jobberJobId: string, now = new Date()): Promise<JobberJobDetails> {
    const key = `${organizationId}:${jobberJobId}`;
    const copy = this.remembered.get(key);
    if (copy && now.getTime() - copy.at < FRESH_MS) return copy.details;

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
    const [main, visits, lines] = await Promise.allSettled([
      ask<{ job: JobNode | null }>(JOB_QUERY),
      ask<{ job: { visits?: { nodes: VisitNode[] } | null } | null }>(JOB_VISITS_QUERY),
      ask<{ job: { lineItems?: { nodes: LineNode[] } | null } | null }>(JOB_LINE_ITEMS_QUERY),
    ]);
    if (main.status === 'rejected') throw main.reason;
    for (const [name, part] of [['visits', visits], ['line_items', lines]] as const)
      if (part.status === 'rejected')
        this.logger.warn({ event: `jobber_job_${name}_failed`, organizationId, message: String(part.reason?.message ?? part.reason) });

    const node = main.value.job;
    if (!node) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'Jobber no longer has that job.');
    const details = toJobDetails(
      node,
      visits.status === 'fulfilled' ? (visits.value.job?.visits?.nodes ?? []) : null,
      lines.status === 'fulfilled' ? (lines.value.job?.lineItems?.nodes ?? []) : null,
      now,
    );

    if (this.remembered.size >= REMEMBERED) this.remembered.delete(this.remembered.keys().next().value!);
    this.remembered.set(key, { at: now.getTime(), details });
    return details;
  }
}

const dayOf = (instant: string | null | undefined) => (instant ? businessDate(new Date(instant)) : null);

/** `visits` and `lines` are null when Jobber could not be read for them. */
export function toJobDetails(node: JobNode, visits: VisitNode[] | null, lines: LineNode[] | null, now: Date): JobberJobDetails {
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
    addressLines: [address?.street1, address?.street2, cityLine].map((line) => line?.trim() ?? '').filter(Boolean),
    url: node.jobberWebUri ?? null,
    lineItems: jobLines,
    visits: jobVisits,
    notes: (node.notes?.nodes ?? [])
      .filter((note) => note.message?.trim())
      .map((note) => ({ message: note.message!.trim(), createdAt: note.createdAt ?? null })),
    notesTotal: node.notes?.totalCount ?? node.notes?.nodes.length ?? 0,
    readAt: now.toISOString(),
  };
}
