import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InspectionSource, WorkOrderImportStatus } from '@prisma/client';
import { CronJob } from 'cron';

import { UPCOMING_INSPECTION_STATUSES } from '../common/inspection-done';
import { PrismaService } from '../common/prisma.service';
import { withTenant } from '../database/tenant-context';
import { JobberClient } from '../integrations/jobber/jobber.client';
import { getJobberConfig } from '../integrations/jobber/jobber.config';
import { WorkOrderDoneReaderService, type JobberJobNote } from './work-order-done-reader';
import { workOrderHandoffSchema } from './work-order-handoff.schema';

/**
 * The Jobber job of a work order the maintenance app never named one for, and
 * the notes on every open work order's Jobber job (the office, 2026-12-18,
 * with work order 45022: Jobber had job 21348, "7718 ... - HVAC - #45022",
 * with a technician's note "Job completed", and the work order waited here in
 * Unscheduled under "No Jobber job" -- "there is a job, here we go again, i
 * thought we have sync!").
 *
 * A work order learned its Jobber job only from the maintenance app's
 * hand-off, and the sync reads visits: a job with no visit yet, made after the
 * hand-off, reached this app by neither. So Jobber is asked for the jobs that
 * changed since the last look:
 *
 * - A job whose title ends in a work order's number -- the maintenance app
 *   writes "... - #45022" -- is that work order's, when the work order has no
 *   job, is still open, and no other work order or job claims the same number.
 *   Linked, the sync's `followWorkOrders` gives it the job's visit, technician
 *   and day as for any other.
 * - The notes on an open work order's job go to the done reader
 *   (`WorkOrderDoneReaderService`), which asks the AI only when the text it
 *   reads has changed, under its own daily ceiling.
 *
 * It never changes anything in Jobber.
 *
 * Calls to Jobber (rate limited, not billed): none while no work order is
 * open; otherwise one page of changed jobs every ten minutes, and at most
 * `MOST_PAGES` when a process starts and looks `FIRST_LOOK_DAYS` back. What
 * was read through is this process's: a restart looks back again and finds
 * the same jobs already linked.
 */

const EVERY_TEN_MINUTES = '*/10 * * * *';
const PAGE = 50;
export const MOST_PAGES = 6;
const FIRST_LOOK_DAYS = 3;
/** A look's next "since" is this long before it began, so a job changed during it is read again. */
const OVERLAP_MS = 2 * 60_000;
const NOTES = 10;

export const CHANGED_JOBS_QUERY = `
  query WorkOrderJobs($first: Int!, $after: String, $since: ISO8601DateTime) {
    jobs(first: $first, after: $after, filter: { updatedAt: { after: $since } }) {
      nodes {
        id
        jobNumber
        title
        jobStatus
        notes(first: ${NOTES}) { nodes { __typename ... on JobNote { id message createdAt } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

export interface ChangedJob {
  id: string;
  jobNumber?: number | string | null;
  title?: string | null;
  jobStatus?: string | null;
  notes?: { nodes?: Array<{ message?: string | null; createdAt?: string | null } | null> | null } | null;
}

/**
 * The work order number a job's title ends in: "7718 Sagemark Ridge Dr - Zone 2 - HVAC - #45022" is 45022.
 *
 * And with no "#" (2026-12-23): Jobber job 21795 was titled "Zone 1 - General Maintenance - 45099", booked
 * for the next day with a technician, and work order 45099 stayed under "No Jobber job". A bare number is
 * read only as the title's last part after " - ", and only at five or six digits, the length of a work
 * order number: "Zone 4", "Unit 601" and a zip code after a comma are not one. Whether there is a work
 * order with that number, and only one job for it, is still the caller's to check.
 */
export function workOrderNumberIn(title: string | null | undefined): number | null {
  const match = /#\s*(\d{3,8})\s*$/.exec(title ?? '') ?? /\s-\s+(\d{5,6})\s*$/.exec(title ?? '');
  return match ? Number(match[1]) : null;
}

const notesOf = (job: ChangedJob): JobberJobNote[] =>
  (job.notes?.nodes ?? []).flatMap((note) =>
    note?.message?.trim() ? [{ message: note.message.trim().slice(0, 4000), createdAt: note.createdAt ?? null }] : [],
  );

export interface JobFinderResult {
  /** Open work orders looked for; 0 means Jobber was not asked. */
  open: number;
  jobsRead: number;
  linked: number;
  notesRead: number;
  /** More jobs had changed than one look reads; the rest are read on the next. */
  truncated: boolean;
}

@Injectable()
export class WorkOrderJobberJobFinder implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkOrderJobberJobFinder.name);
  private readonly config = getJobberConfig();
  private job: CronJob | null = null;
  private running = false;
  private readonly readThrough = new Map<string, Date>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    @Inject(WorkOrderDoneReaderService) private readonly doneReader: WorkOrderDoneReaderService,
  ) {}

  /** On under the Jobber sync's own switches, and off with them. */
  onModuleInit() {
    const { syncEnabled, schedulerOrganizationId } = this.config;
    if (!syncEnabled || !schedulerOrganizationId) return;
    this.job = new CronJob(EVERY_TEN_MINUTES, () => void this.tick(schedulerOrganizationId));
    this.job.start();
  }

  onModuleDestroy() {
    this.job?.stop();
    this.job = null;
  }

  private async tick(organizationId: string) {
    if (this.running) return;
    this.running = true;
    try {
      // A cron has no request: without a tenant context every read here is empty.
      const result = await withTenant(organizationId, () => this.run(organizationId));
      if (result.linked || result.notesRead || result.truncated)
        this.logger.log({ event: 'work_order_jobber_jobs_read', ...result });
    } catch (error) {
      // Jobber refusing, throttling or changing its schema: said, and tried again in ten minutes.
      this.logger.warn({
        event: 'work_order_jobber_jobs_failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running = false;
    }
  }

  async run(organizationId: string, now = new Date()): Promise<JobFinderResult> {
    const result: JobFinderResult = { open: 0, jobsRead: 0, linked: 0, notesRead: 0, truncated: false };
    const orders = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        source: InspectionSource.WORK_ORDER,
        status: { in: UPCOMING_INSPECTION_STATUSES },
        workOrderNumber: { not: null },
      },
      select: {
        id: true,
        workOrderNumber: true,
        jobberJobId: true,
        workOrderImports: {
          where: { status: WorkOrderImportStatus.PROCESSED },
          orderBy: { lastReceivedAt: 'desc' },
          take: 1,
          select: { payload: true },
        },
      },
    });
    result.open = orders.length;
    // Nothing waits for a job or a note: Jobber is not asked.
    if (!orders.length) return result;

    const since = this.readThrough.get(organizationId) ?? new Date(now.getTime() - FIRST_LOOK_DAYS * 86_400_000);
    const jobs: ChangedJob[] = [];
    let after: string | null = null;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const data: { jobs: { nodes: ChangedJob[]; pageInfo?: { hasNextPage?: boolean | null; endCursor?: string | null } | null } } =
        await this.client.request(organizationId, CHANGED_JOBS_QUERY, { first: PAGE, after, since: since.toISOString() });
      jobs.push(...data.jobs.nodes);
      after = data.jobs.pageInfo?.hasNextPage ? (data.jobs.pageInfo.endCursor ?? null) : null;
      if (!after) break;
    }
    result.jobsRead = jobs.length;
    result.truncated = Boolean(after);

    type Order = (typeof orders)[number];
    const byJob = new Map<string, Order>();
    for (const order of orders) if (order.jobberJobId) byJob.set(order.jobberJobId, order);
    // A number two of the jobs read end in, or two open work orders carry, is for a person to say.
    const jobsOfNumber = new Map<number, number>();
    for (const job of jobs) {
      const number = workOrderNumberIn(job.title);
      if (number !== null && !byJob.has(job.id)) jobsOfNumber.set(number, (jobsOfNumber.get(number) ?? 0) + 1);
    }

    for (const job of jobs) {
      let order = byJob.get(job.id);
      if (!order) {
        const number = workOrderNumberIn(job.title);
        if (number === null || jobsOfNumber.get(number) !== 1 || job.jobStatus?.toLowerCase() === 'archived') continue;
        const sameNumber = orders.filter((candidate) => candidate.workOrderNumber === number);
        if (sameNumber.length !== 1 || sameNumber[0]!.jobberJobId) continue;
        if (!(await this.link(organizationId, sameNumber[0]!, job))) continue;
        order = sameNumber[0]!;
        result.linked += 1;
      }
      const notes = notesOf(job);
      if (!notes.length) continue;
      const handoff = workOrderHandoffSchema.safeParse(order.workOrderImports[0]?.payload);
      if (!handoff.success) continue;
      // One work order the reader cannot read does not stop the others.
      await this.doneReader.read({ organizationId }, order.id, handoff.data, notes).then(
        () => (result.notesRead += 1),
        (error: unknown) =>
          this.logger.warn({
            event: 'work_order_jobber_notes_not_read',
            inspectionId: order!.id,
            reason: error instanceof Error ? error.message : String(error),
          }),
      );
    }

    // Read whole: the next look starts where this one began. Cut short: the same span is read again.
    if (!result.truncated) this.readThrough.set(organizationId, new Date(now.getTime() - OVERLAP_MS));
    return result;
  }

  /** The work order takes the job, unless either was taken since it was read. Audited. */
  private async link(organizationId: string, order: { id: string; workOrderNumber: number | null }, job: ChangedJob) {
    return this.prisma.$transaction(async (tx) => {
      const taken = await tx.inspection.findFirst({
        where: { organizationId, source: InspectionSource.WORK_ORDER, jobberJobId: job.id },
        select: { id: true },
      });
      if (taken) return false;
      const { count } = await tx.inspection.updateMany({
        where: { id: order.id, organizationId, jobberJobId: null, status: { in: UPCOMING_INSPECTION_STATUSES } },
        data: { jobberJobId: job.id, jobberJobNumber: job.jobNumber == null ? undefined : String(job.jobNumber) },
      });
      if (!count) return false;
      await tx.auditLog.create({
        data: {
          organizationId,
          action: 'WORK_ORDER_LINKED_TO_JOBBER_JOB',
          entityType: 'Inspection',
          entityId: order.id,
          metadata: {
            jobberJobId: job.id,
            jobberJobNumber: job.jobNumber == null ? null : String(job.jobNumber),
            workOrderNumber: order.workOrderNumber,
            title: job.title ?? null,
            by: 'title',
          },
        },
      });
      return true;
    });
  }
}
