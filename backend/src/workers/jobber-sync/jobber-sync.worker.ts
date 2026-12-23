import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  InspectionSource,
  InspectionStatus,
  Prisma,
  JobberConnectionStatus,
  JobberLinkStatus,
  JobberOutboundKind,
  JobberOutboundStatus,
  JobberVisitImportStatus,
  TbpStopStatus,
} from '@prisma/client';
import { InspectionType } from '@prisma/client';
import {
  managementPlanExcludesHvac,
  NOTHING_FROM_APP_REASON,
  titleForInspectionType,
  withoutVisitServices,
} from '@texasrenters/shared';

import {
  insertInspection,
  resolveInspectionPlan,
} from '../../admin/inspection-creation';
import { followJobber } from '../../admin/actual-vs-budget-follow-jobber';
import { CacheInvalidationService } from '../../cache/cache-invalidation.service';
import { businessDate } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { isDoneInspectionStatus, UPCOMING_INSPECTION_STATUSES } from '../../common/inspection-done';
import { PrismaService } from '../../common/prisma.service';
import { storedJobLinks } from '../../work-orders/work-order-stored-job';
import { settleMovedInJobber, settleRebookedInJobber } from '../../common/reschedule-requests';
import { JobberClient } from '../../integrations/jobber/jobber.client';
import { getJobberConfig } from '../../integrations/jobber/jobber.config';
import { JobberError } from '../../integrations/jobber/jobber.errors';
import { VISIT_EDIT_KINDS } from '../../integrations/jobber/jobber.outbound';
import {
  JobberMappingService,
  jobberPropertyOf,
  type BuildingIndex,
} from '../../integrations/jobber/jobber.mapping.service';
import {
  visitsQuery,
  VISIT_BY_ID_QUERY,
  VISIT_DETAILS_FIELD,
  VISITS_BY_IDS_QUERY,
} from '../../integrations/jobber/jobber.queries';
import { JobberTaskService } from '../../integrations/jobber/jobber-task.service';
import { workOrderVisit, type WorkOrderVisit } from '../../integrations/jobber/jobber-work-order-visit';
import { jobberVisitsPageSchema, type JobberVisit } from '../../integrations/jobber/jobber.schemas';
import {
  allowsTechnicianCapture,
  benefitPackageInspectionInDetails,
  isSyncedType,
  notSyncedReason,
  namesAnInspection,
  NOT_AN_INSPECTION_REASON,
  pairedVisitTypes,
  resolveVisitType,
  visitTypeRules,
  type VisitTypeResolution,
} from '../../integrations/jobber/jobber.visit-type';
import {
  resolveAssignment,
  unknownAssigneeReason,
} from '../../integrations/jobber/jobber.assignment';
import { moveStopWithVisit } from '../../planning/move-stop-with-visit';
import { TechnicianEventsGateway } from '../../realtime/technician-events.gateway';
import {
  cancelledByJobberSync,
  JOBBER_CANCELLATION_PREFIXES,
  JOBBER_VISIT_DELETED,
  legacyRemovalReason,
  removeWithdrawnInspection,
  type JobberRemovalReason,
} from './jobber-visit-removal';

/**
 * Page size.
 *
 * Jobber prices a connection as `first` × requested fields. This query selects
 * roughly twenty, so 25 nodes costs ~500 points against a 10,000 bucket that
 * refills at 500/second — one page per second, indefinitely, with headroom.
 */
const PAGE_SIZE = 25;

/** A guard against a filter that does not narrow the way we think it does. */
const MAX_PAGES = 200;

/**
 * How many times a throttled page is retried before the run gives up.
 *
 * Five, with doubling waits, is roughly four minutes of patience — far longer
 * than Jobber's bucket needs to refill, and short enough that a genuine outage
 * still ends the run rather than hanging on it.
 */
const THROTTLE_RETRIES = 5;
const THROTTLE_BACKOFF_SECONDS = 5;

/** Linked visits asked for by id in one request -- the size `VISITS_BY_IDS_QUERY` asks for. */
const RECONCILE_BATCH = 25;

/**
 * The most inspections one sweep will take off their day for visits Jobber no
 * longer returns.
 *
 * A handful is an ordinary day's deletions. Dozens at once is far likelier to
 * be Jobber answering differently than the office deleting dozens of visits,
 * and acting on that would empty technicians' days; so past this nothing is
 * withdrawn, and the run says why.
 */
const MAX_WITHDRAWN_PER_RUN = 15;

/** Inspections the old withdrawal cancelled, removed per run (`sweepJobberCancellations`). */
const SWEEP_BATCH = 50;

/**
 * The types walked room by room on video, whose Jobber completion is flagged
 * when nothing came from the app (`completeFromJobber`). Not
 * `inspectionRequiresAreaRecording`: that also takes in roof, lockbox, filter
 * and work-order visits, which are often finished in Jobber alone.
 */
const WALKED_ON_VIDEO: ReadonlySet<InspectionType> = new Set([InspectionType.MOVE_IN, InspectionType.MOVE_OUT]);

/**
 * On a visit's import row while the inspection is off its day because Jobber
 * has the visit on none. `applyChanges` restores the inspection -- the same
 * one, same id, same plan stop -- when Jobber gives it a day again.
 */
export const JOBBER_VISIT_UNSCHEDULED = 'JOBBER_VISIT_UNSCHEDULED';

/**
 * On a linked visit's import row when the last sweep asked Jobber for it by id
 * and got nothing. A second sweep that finds the same takes the inspection off
 * its day; seeing the visit again clears it.
 */
export const JOBBER_VISIT_MISSING = 'JOBBER_VISIT_MISSING';
const MISSING_MESSAGE =
  'Jobber did not return this visit when the last sync asked for it. If the next sync finds the same, the inspection comes off its day.';

/**
 * On a held visit's row when its property is linked now but Jobber did not
 * give it back as a finished visit when the sync asked (`recheckHeldAddresses`).
 * It leaves the set asked for, so a visit Jobber no longer has costs one
 * request rather than one every run; the window still takes it up if it comes
 * back to a day inside it.
 */
export const JOBBER_VISIT_NOT_REPLAYED = 'JOBBER_VISIT_NOT_REPLAYED';
const NOT_REPLAYED_MESSAGE =
  'Its property is linked now, but Jobber did not return it as a finished visit when the sync asked. The sync takes it up again if it comes back to a day inside its window.';

/**
 * How long a held visit must have been left alone before it is asked for: one
 * the webhook is handling at this moment is the webhook's to finish.
 */
const HELD_SETTLED_MS = 10 * 60_000;

/** What the last sync kept of a visit it had imported. */
interface StoredVisit {
  /** The visit as Jobber returned it last time. */
  payload?: Prisma.JsonValue | null;
  failureCode?: string | null;
}

/**
 * Whether Jobber changed this part of a visit since the last sync stored it.
 *
 * How a console edit waiting to be sent tells "Jobber still has the old copy"
 * from "the office changed it in Jobber since" -- `Visit` has no `updatedAt`,
 * so the stored copy is the only clock there is. False when there is no stored
 * copy, or it lacks the field: with nothing to compare, nothing changed.
 *
 * Never true for a cancellation. Cancelling here is the stronger intent, and a
 * later move in Jobber is no reason to put back an inspection somebody called off.
 */
export function jobberChangedSince(kind: JobberOutboundKind, stored: unknown, visit: JobberVisit): boolean {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return false;
  const before = stored as Record<string, unknown>;
  const differs = (field: 'startAt' | 'endAt' | 'allDay' | 'title' | 'instructions') =>
    field in before && visit[field] !== undefined && (before[field] ?? null) !== (visit[field] ?? null);
  if (kind === JobberOutboundKind.VISIT_RESCHEDULE) return differs('startAt') || differs('endAt') || differs('allDay');
  if (kind === JobberOutboundKind.VISIT_EDIT) return differs('title') || differs('instructions');
  if (kind === JobberOutboundKind.VISIT_ASSIGN) {
    const assignees = (users: unknown) =>
      ((users as { nodes?: { id: string }[] } | null | undefined)?.nodes ?? [])
        .map((user) => user.id)
        .sort()
        .join(',');
    return (
      'assignedUsers' in before &&
      visit.assignedUsers !== undefined &&
      assignees(before.assignedUsers) !== assignees(visit.assignedUsers)
    );
  }
  return false;
}

export interface JobberSyncResult {
  correlationId: string;
  visitsSeen: number;
  imported: number;
  rescheduled: number;
  unmatched: number;
  rejected: number;
  /** Already finished in Jobber. Counted separately because it is the largest
   * group by far and is not a problem — 90 of the first 211 visits. */
  alreadyComplete: number;
  /** Typed, but a type this integration does not import. Also not a problem. */
  notSynced: number;
  /** Technicians copied across from Jobber this run. */
  assigned: number;
  /**
   * Inspections closed because Jobber says the visit is finished.
   *
   * Distinct from `alreadyComplete`, which counts visits that were finished
   * before we ever imported them. This counts inspections that existed here,
   * were never worked in this app, and have now been closed to match Jobber.
   */
  completedFromJobber: number;
  /**
   * Inspections taken off their day because Jobber has the visit on none: it
   * was deleted there, or moved to Unscheduled. One that comes back with a day
   * is restored and counted as rescheduled.
   */
  withdrawn: number;
  skipped: number;
  /**
   * Jobber still had more pages when the run stopped.
   *
   * `MAX_PAGES × PAGE_SIZE` is 5,000 visits, and the loop simply falls out at
   * the cap. Before this the result was indistinguishable from a complete run:
   * a truncated sync reported a number and nothing said the number was partial.
   * That matters most for exactly the case this field was added for — widening
   * the window to backfill a quarter, where the visit count is unknown in
   * advance and the cap is reachable.
   */
  truncated: boolean;
}

/** The slice of calendar a run covers. ISO 8601, as Jobber's filter wants. */
export interface JobberSyncWindow {
  startAfter: string;
  startBefore: string;
}

/**
 * The clock window a visit carries, or nulls when it has none.
 *
 * Jobber returns a `startAt` even for an all-day visit, so `allDay` is the only
 * honest signal that there is no time. Storing that midnight instead would put
 * "12:00 AM" in front of a technician for a visit nobody timed.
 */
function visitWindow(visit: JobberVisit) {
  if (visit.allDay || !visit.startAt) return { start: null, end: null };
  return {
    start: new Date(visit.startAt),
    end: visit.endAt ? new Date(visit.endAt) : null,
  };
}

const sameInstant = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * The day a Jobber visit is on, as the DATE column stores it: the Texas day of
 * its start, the day Jobber shows it on and the Day view reads it on.
 *
 * Until 2026-12-04 this was the UTC date of `startAt`, the Texas day only for a
 * visit starting before 6 p.m. (7 p.m. in summer). #20390, a visit at 7:33 p.m.
 * on Fri Nov 27 (01:33 on the 28th in UTC), was filed here on Sat Nov 28 and
 * stood on the daily check as Jobber's day differing. A whole-day visit is at
 * Texas midnight, so its day is the same either way. A rescheduled visit's plan
 * stop is given this same value (`moveStopWithVisit`), never one worked out again.
 */
export const dayOf = (iso: string) => new Date(`${businessDate(new Date(iso))}T00:00:00.000Z`);

/**
 * Whether a visit Jobber has closed is a second walk of one done here.
 *
 * The office walks a visit again by reopening it in Jobber and moving it to a
 * later day. While it stands open there the sync books its reservice
 * (`bookReservice`); this is the same visit when the technician has already
 * closed it in Jobber, so no pass ever saw it open.
 *
 * Every part is needed, because a visit Jobber has closed is nearly always the
 * one walk this app already holds:
 * - done here, and not under way: a walk still being recorded is one walk;
 * - Jobber's day is later than the day it has here;
 * - it was finished here before that day began. A visit Jobber moved that was
 *   then walked here, on the new day, is finished on that day: one walk, whose
 *   day here never followed, and booking another would count it twice;
 * - Jobber closed it on that day or after. A done visit whose date somebody
 *   corrected in Jobber was closed before the day it now stands on.
 */
export function walkedAgainInJobber(
  visit: Pick<JobberVisit, 'startAt' | 'completedAt'>,
  inspection: {
    status: InspectionStatus;
    scheduledAt: Date;
    submittedAt: Date | null;
    completedAt: Date | null;
  },
): boolean {
  if (!visit.startAt || !visit.completedAt) return false;
  if (!isDoneInspectionStatus(inspection.status)) return false;
  const finishedHere = inspection.submittedAt ?? inspection.completedAt;
  if (!finishedHere) return false;
  const jobberDay = dayOf(visit.startAt).getTime();
  return (
    jobberDay > inspection.scheduledAt.getTime() &&
    dayOf(finishedHere.toISOString()).getTime() < jobberDay &&
    dayOf(visit.completedAt).getTime() >= jobberDay
  );
}

/**
 * Jobber saying the details field does not exist, rather than any other error.
 *
 * Matched on the field name as well as the phrasing so an unrelated validation
 * failure is never mistaken for this one and silently swallowed -- that would
 * turn a real schema mismatch into a sync that quietly drops data.
 */
function mentionsUnknownDetailsField(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const text = message.toLowerCase();
  return (
    text.includes(VISIT_DETAILS_FIELD) &&
    (text.includes("doesn't exist") ||
      text.includes('does not exist') ||
      text.includes('undefined field') ||
      text.includes('cannot query field'))
  );
}

@Injectable()
export class JobberSyncWorker {
  private readonly logger = new Logger(JobberSyncWorker.name);
  private readonly config = getJobberConfig();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    @Inject(JobberMappingService) private readonly mapping: JobberMappingService,
    // Optional so the worker builds in tests without them; the module graph
    // spec proves the running app hands both over.
    @Optional() @Inject(TechnicianEventsGateway) private readonly technicianEvents?: TechnicianEventsGateway,
    @Optional() @Inject(CacheInvalidationService) private readonly cacheInvalidation?: CacheInvalidationService,
    @Optional() @Inject(JobberTaskService) private readonly tasks?: JobberTaskService,
  ) {}

  /**
   * One pass over an organization's Jobber calendar.
   *
   * Every visit ends in a recorded outcome — imported, held, or refused with a
   * code. Nothing is dropped silently, because a visit this sync ignored is a
   * property visit nobody is going to.
   */
  async run(organizationId: string, over?: JobberSyncWindow): Promise<JobberSyncResult> {
    const correlationId = randomUUID();
    const result: JobberSyncResult = {
      correlationId,
      visitsSeen: 0,
      imported: 0,
      rescheduled: 0,
      unmatched: 0,
      rejected: 0,
      alreadyComplete: 0,
      notSynced: 0,
      assigned: 0,
      completedFromJobber: 0,
      withdrawn: 0,
      skipped: 0,
      truncated: false,
    };
    const connection = await this.prisma.jobberConnection.findUnique({
      where: { organizationId },
      select: { status: true },
    });
    if (connection?.status !== JobberConnectionStatus.CONNECTED)
      throw new JobberError(
        'This organization has not authorized Jobber.',
        'JOBBER_NOT_CONNECTED',
        409,
      );

    const startedAt = new Date();
    await this.prisma.jobberConnection.update({
      where: { organizationId },
      data: { lastSyncStartedAt: startedAt, lastSyncError: null },
    });

    try {
      // Built once for the whole run rather than per visit: the building set is
      // small, and re-reading it per page would be the most expensive thing here.
      const index = await this.mapping.buildingIndex(organizationId);
      const rules = visitTypeRules();
      /**
       * The rolling window unless a caller names one.
       *
       * The scheduled sync wants the moving window and always will. A backfill
       * wants a fixed slice of the past -- the third quarter, say -- which the
       * rolling one cannot reach: the lookback is seven days, so anything older
       * than a week is invisible to every run no matter how often it runs. That
       * is why only September appeared in the console.
       */
      const window = over ?? this.window();
      let cursor: string | null = null;
      /** Every visit the window returned, for `reconcileUnseen`. */
      const seen = new Set<string>();

      for (let page = 0; page < MAX_PAGES; page += 1) {
        const { data, cost } = await this.fetchVisitsPageWithRetry(
          organizationId,
          { first: PAGE_SIZE, after: cursor, ...window },
          correlationId,
        );
        const parsed = jobberVisitsPageSchema.safeParse(data);
        if (!parsed.success)
          // A shape we do not recognise stops the run. Continuing would mean
          // writing inspections from fields we cannot vouch for.
          throw new JobberError(
            'Jobber returned visits in an unexpected shape.',
            'JOBBER_VISIT_SCHEMA_MISMATCH',
            502,
          );

        for (const visit of parsed.data.visits.nodes) {
          result.visitsSeen += 1;
          seen.add(visit.id);
          await this.processVisit(organizationId, visit, index, rules, result);
        }

        const { hasNextPage, endCursor } = parsed.data.visits.pageInfo;
        if (!hasNextPage || !endCursor) break;
        cursor = endCursor;
        // The last page allowed, and Jobber has more. Said out loud rather
        // than left as a number that looks complete.
        if (page === MAX_PAGES - 1) {
          result.truncated = true;
          this.logger.warn({
            event: 'jobber_sync_truncated',
            correlationId,
            visitsSeen: result.visitsSeen,
            reason: `Stopped at the ${MAX_PAGES}-page cap with more visits pending.`,
          });
        }
        await this.pace(cost);
      }

      // Only for the rolling window, and only when it was read to the end: a
      // backfill's fixed slice says nothing about what is scheduled now, and a
      // truncated run did not see everything it would call missing.
      // Nor does it fail the run: the window's work is done and recorded, and
      // anything this misses is asked again in five minutes.
      if (!over && !result.truncated)
        await this.reconcileUnseen(organizationId, seen, window, index, rules, result, correlationId).catch((error) =>
          this.logger.warn({
            event: 'jobber_reconcile_failed',
            correlationId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      // Held addresses asked again against the properties active now, and the
      // finished visits behind any linked since brought in (2026-12-16) -- both
      // beyond what the window reads. Nor does it fail the run.
      if (!over)
        await this.recheckHeldAddresses(organizationId, index, rules, result, correlationId).catch((error) =>
          this.logger.warn({
            event: 'jobber_held_recheck_failed',
            correlationId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      if (!over)
        await this.sweepJobberCancellations(organizationId, result).catch((error) =>
          this.logger.warn({
            event: 'jobber_cancellation_sweep_failed',
            correlationId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );

      // A row the office typed in Actual vs Budget for a day still to come, for a job Jobber has moved since, goes
      // where Jobber has it now (2026-11-23). Only after the rolling window was read to the end: the visits it did not read are the ones
      // Jobber no longer has, and a backfill's slice says nothing about where a job is now. Nor does it fail the run.
      if (!over && !result.truncated)
        await followJobber(this.prisma, organizationId, { since: startedAt, to: businessDate(new Date(window.startBefore)) })
          .then((followed) => {
            if (followed.moved || followed.folded || followed.failed)
              this.logger.log({ event: 'revenue_rows_followed_jobber', correlationId, ...followed });
          })
          .catch((error) =>
            this.logger.warn({
              event: 'revenue_rows_follow_failed',
              correlationId,
              reason: error instanceof Error ? error.message : String(error),
            }),
          );

      // Work orders take the day, technician and completion of the visit Jobber has for their job
      // (2026-12-04). Only after the rolling window was read to the end, for the reason above: a
      // visit it did not return has left its day. Nor does it fail the run.
      if (!over && !result.truncated)
        await this.followWorkOrders(organizationId, window, startedAt, result).catch((error) =>
          this.logger.warn({
            event: 'jobber_work_orders_follow_failed',
            correlationId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );

      // Jobber's tasks of the same window (2026-12-08: "Key information"), for
      // the Schedule: one more query a run, a page of 50. Only for the rolling
      // window -- a backfill of visits says nothing about tasks. Nor does it
      // fail the run: the visits are done and recorded, and a query Jobber
      // refuses is not sent again (`JobberTaskService.refused`).
      if (!over && this.tasks)
        await this.tasks
          .sync(organizationId, window, correlationId)
          .then((tasks) => {
            if (tasks && (tasks.written || tasks.removed || tasks.truncated))
              this.logger.log({ event: 'jobber_tasks_synced', correlationId, ...tasks });
          })
          .catch((error) =>
            this.logger.warn({
              event: 'jobber_task_sync_failed',
              correlationId,
              reason: error instanceof Error ? error.message : String(error),
            }),
          );

      await this.prisma.jobberConnection.update({
        where: { organizationId },
        data: {
          lastSyncCompletedAt: new Date(),
          lastSyncVisitCount: result.visitsSeen,
          // What the pages measure "left Jobber's day" from, kept until the
          // next full run finishes: a run under way has not read everything yet.
          ...(!over && !result.truncated ? { lastCompletedSyncStartedAt: startedAt } : {}),
        },
      });
      return result;
    } catch (error) {
      const message =
        error instanceof JobberError || error instanceof ApplicationError
          ? error.message
          : 'The Jobber sync failed.';
      await this.prisma.jobberConnection.update({
        where: { organizationId },
        data: { lastSyncError: message },
      });
      throw error;
    }
  }

  /**
   * Processes exactly one visit, for the webhook path.
   *
   * Deliberately the same `processVisit` the paged sync uses. A webhook tells
   * us *that* a visit changed and nothing more — the payload carries only an
   * id — so this fetches it and hands it to the one place that knows what a
   * visit is allowed to become. A second writer here would drift from the
   * sync's rules the first time either changed.
   *
   * The building index is rebuilt for a single visit, which is wasteful and
   * fine: it is one query over ~145 rows, against a webhook that must return
   * inside a second and is therefore already running off the request thread.
   */
  async syncVisit(organizationId: string, jobberVisitId: string): Promise<JobberSyncResult> {
    const correlationId = randomUUID();
    const result: JobberSyncResult = {
      correlationId,
      visitsSeen: 0,
      imported: 0,
      rescheduled: 0,
      unmatched: 0,
      rejected: 0,
      alreadyComplete: 0,
      notSynced: 0,
      assigned: 0,
      completedFromJobber: 0,
      withdrawn: 0,
      skipped: 0,
      truncated: false,
    };
    const connection = await this.prisma.jobberConnection.findUnique({
      where: { organizationId },
      select: { status: true },
    });
    if (connection?.status !== JobberConnectionStatus.CONNECTED)
      throw new JobberError(
        'This organization has not authorized Jobber.',
        'JOBBER_NOT_CONNECTED',
        409,
      );

    const data = await this.client.request(
      organizationId,
      VISIT_BY_ID_QUERY,
      { ids: [jobberVisitId] },
      correlationId,
    );
    const parsed = jobberVisitsPageSchema.safeParse(data);
    if (!parsed.success)
      throw new JobberError(
        'Jobber returned a visit in an unexpected shape.',
        'JOBBER_VISIT_SCHEMA_MISMATCH',
        502,
      );
    const visit = parsed.data.visits.nodes[0];
    // Deleted in Jobber between the webhook firing and this fetch, or never
    // visible to us. Not an error: the periodic sweep is what reconciles
    // anything this path cannot see.
    if (!visit) {
      result.skipped += 1;
      return result;
    }

    result.visitsSeen = 1;
    await this.processVisit(
      organizationId,
      visit,
      await this.mapping.buildingIndex(organizationId),
      visitTypeRules(),
      result,
    );
    return result;
  }

  /**
   * The slice of calendar this sync cares about.
   *
   * A moving window, not an "updated since" cursor. A visit moved from next
   * week to next month has to be seen at both ends for the move to register,
   * and an incremental cursor keyed on modification time would show it once, in
   * a window that no longer contains it.
   */
  private window() {
    const now = Date.now();
    const day = 86_400_000;
    return {
      startAfter: new Date(now - this.config.syncLookbackDays * day).toISOString(),
      startBefore: new Date(now + this.config.syncHorizonDays * day).toISOString(),
    };
  }

  /**
   * Waits out the leaky bucket when a page has drained it.
   *
   * Jobber refuses a query whose estimated cost exceeds what is currently
   * available, so pacing on the returned balance avoids the refusal rather than
   * recovering from it. Doing nothing while there is headroom keeps a small
   * calendar fast.
   */
  private async pace(cost?: { throttleStatus: { currentlyAvailable: number; restoreRate: number } }) {
    if (!cost?.throttleStatus) return;
    const { currentlyAvailable, restoreRate } = cost.throttleStatus;
    const needed = PAGE_SIZE * 20;
    if (currentlyAvailable >= needed || restoreRate <= 0) return;
    const seconds = (needed - currentlyAvailable) / restoreRate;
    // Capped, but generously. Thirty seconds was not enough to outlast a
    // drained bucket on a quarter-wide backfill: the next page fired early,
    // Jobber answered THROTTLED, and the run ended. The cap exists to stop a
    // pathological sleep, not to cut a legitimate one short.
    await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 120) * 1_000));
  }

  /**
   * One page of visits, dropping the details field if Jobber rejects it.
   *
   * `instructions` is the only field in that query whose name is not proven
   * against this account pinned schema -- it was added to read
   * "+ Occupied Inspection" out of a Tenant Benefit Package visit. An unknown
   * field fails the *whole* query in GraphQL, so without this a wrong guess
   * would stop every sync to gain one enrichment.
   *
   * Remembered for the life of the process rather than retried per page: the
   * answer cannot change mid-run, and retrying each page would double every
   * request for the whole run.
   */
  private detailsFieldRejected = false;

  /**
   * The same page, after waiting out a throttle.
   *
   * `JobberClient` already decides that a THROTTLED response is recoverable and
   * sets `retryable` on the error — and nothing read it, so the sync aborted on
   * a failure it had itself labelled as temporary. A quarter-wide backfill died
   * this way after importing forty inspections: the work was done, the run
   * reported a rejection, and the remaining pages were simply never fetched.
   *
   * Retrying the *same cursor* rather than advancing, because a rejected page
   * returned nothing — moving on would skip the visits it would have carried,
   * silently, which is the one outcome worse than stopping.
   */
  private async fetchVisitsPageWithRetry(
    organizationId: string,
    variables: Record<string, unknown>,
    correlationId?: string,
  ) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.fetchVisitsPage(organizationId, variables, correlationId);
      } catch (error) {
        const recoverable = error instanceof JobberError && error.retryable;
        if (!recoverable || attempt >= THROTTLE_RETRIES) throw error;
        // Jobber's bucket refills on a clock, so waiting longer each time is
        // the whole remedy; there is nothing to negotiate.
        const seconds = Math.min(2 ** attempt * THROTTLE_BACKOFF_SECONDS, 120);
        this.logger.warn({
          event: 'jobber_sync_throttled_retry',
          correlationId,
          attempt: attempt + 1,
          waitingSeconds: seconds,
        });
        await new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
      }
    }
  }

  private async fetchVisitsPage(
    organizationId: string,
    variables: Record<string, unknown>,
    correlationId?: string,
  ) {
    try {
      return await this.client.requestDetailed(
        organizationId,
        visitsQuery(this.detailsFieldRejected ? null : VISIT_DETAILS_FIELD),
        variables,
        correlationId,
      );
    } catch (error) {
      if (this.detailsFieldRejected || !mentionsUnknownDetailsField(error)) throw error;
      this.detailsFieldRejected = true;
      this.logger.warn({
        event: 'jobber_visit_details_field_rejected',
        field: VISIT_DETAILS_FIELD,
        // Said explicitly because the consequence is silent otherwise: the sync
        // keeps working and only the occupied-inspection rule stops firing.
        consequence: 'Occupied inspections inside filter-delivery visits will not be detected.',
      });
      return this.client.requestDetailed(
        organizationId,
        visitsQuery(null),
        variables,
        correlationId,
      );
    }
  }

  private async processVisit(
    organizationId: string,
    visit: JobberVisit,
    index: BuildingIndex,
    rules: Record<InspectionType, string[]>,
    result: JobberSyncResult,
  ) {
    const existing = await this.prisma.jobberVisitImport.findUnique({
      where: { organizationId_jobberVisitId: { organizationId, jobberVisitId: visit.id } },
      // The payload before it is replaced below: `applyChanges` compares it with
      // this copy to see what Jobber changed since the last sync.
      select: { id: true, status: true, inspectionId: true, payload: true, failureCode: true },
    });

    // A visit a person has already ruled out stays ruled out. Re-deciding it
    // every run is how a queue somebody cleared fills straight back up.
    if (existing?.status === JobberVisitImportStatus.IGNORED) {
      result.skipped += 1;
      return;
    }

    const record = await this.prisma.jobberVisitImport.upsert({
      where: { organizationId_jobberVisitId: { organizationId, jobberVisitId: visit.id } },
      create: {
        organizationId,
        jobberVisitId: visit.id,
        jobberJobId: visit.job?.id ?? null,
        payload: visit as object,
        attempts: 1,
        lastAttemptAt: new Date(),
      },
      update: {
        jobberJobId: visit.job?.id ?? null,
        payload: visit as object,
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
      },
      select: { id: true },
    });

    if (existing?.status === JobberVisitImportStatus.IMPORTED && existing.inspectionId) {
      // Jobber has it after all: whatever made the last sweep miss it, it is not gone.
      if (existing.failureCode === JOBBER_VISIT_MISSING)
        await this.prisma.jobberVisitImport.update({
          where: { id: record.id },
          data: { failureCode: null, failureMessage: null },
        });
      await this.applyChangesWithCompanions(organizationId, visit, existing.inspectionId, result, {
        payload: existing.payload,
        failureCode: existing.failureCode === JOBBER_VISIT_MISSING ? null : existing.failureCode,
      });
      return;
    }

    /**
     * An inspection already carries this visit, whatever its row says.
     *
     * `Inspection.jobberVisitId` is the link; this row is bookkeeping about
     * it. A benefit-package visit on Moses's October 1 had a linked inspection and a row
     * still reading "not imported, no day yet" (2026-10-01), so every pass
     * took it for a visit it had never met: Jobber moved it to Unscheduled
     * and the inspection stayed on its day, and a day in Jobber would have
     * tried to make a second inspection for it. The row is put right and the
     * visit handled as the imported one it is.
     *
     * Its old code goes with it: "no day yet" written while nothing was
     * imported says nothing about an inspection a person may have cancelled,
     * and `applyChanges` would read it as one this sync took off its day.
     */
    const linked = await this.prisma.inspection.findFirst({
      where: { organizationId, jobberVisitId: visit.id },
      select: { id: true },
    });
    if (linked) {
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          status: JobberVisitImportStatus.IMPORTED,
          inspectionId: linked.id,
          failureCode: null,
          failureMessage: null,
        },
      });
      this.logger.warn({
        event: 'jobber_import_link_repaired',
        jobberVisitId: visit.id,
        inspectionId: linked.id,
        was: existing?.status ?? null,
        wasInspectionId: existing?.inspectionId ?? null,
        wasFailureCode: existing?.failureCode ?? null,
      });
      await this.applyChangesWithCompanions(organizationId, visit, linked.id, result, { payload: existing?.payload ?? null });
      return;
    }

    /**
     * Work that had already happened before we ever saw it.
     *
     * The window reaches seven days into the past, so a normal run sees plenty
     * of finished visits — 90 of the first 211. Turning those into inspections
     * would put jobs on a technician's phone that somebody already did.
     *
     * Checked after the imported branch on purpose: a visit completed *since*
     * we created its inspection keeps that inspection and its link, because the
     * work it represents is real and may still be under review here.
     *
     * Jobber cannot express "not completed" in its filter — `status` takes a
     * single enum value and `ACTIVE` returns everything — so this is the only
     * place the distinction can be made.
     */
    const titled = resolveVisitType(visit.title, rules);
    /**
     * A filter delivery whose details say a walkthrough happens too.
     *
     * This office books both as one visit -- "Q3 2026 Tenant Benefit Package"
     * with details reading "Filter Change ... + Occupied Inspection" -- so the
     * title alone typed it a delivery and dropped it. Seventy-three of them,
     * and not one occupied inspection had ever reached this system.
     *
     * Only ever upgrades a delivery, never anything else: see
     * `occupiedInspectionInDetails` for why free text must not overrule a title
     * somebody chose.
     *
     * In Q2 and Q4 the walkthrough is an HVAC inspection for a tenancy on the
     * HVAC plan, and the details say "+ HVAC Inspection" instead.
     */
    const packaged =
      titled.outcome === 'RESOLVED' && titled.inspectionType === InspectionType.AC_FILTER_DELIVERY
        ? benefitPackageInspectionInDetails(visit.instructions)
        : null;
    /**
     * An HVAC and an occupied inspection booked on one visit (2026-10-13): two
     * jobs. The visit becomes the HVAC inspection, and the occupied one is
     * created beside it as its companion -- see `pairedVisitTypes`.
     */
    const paired = pairedVisitTypes(titled, visit.instructions);
    const type: VisitTypeResolution = paired
      ? { outcome: 'RESOLVED', inspectionType: paired.primary }
      : packaged
        ? { outcome: 'RESOLVED', inspectionType: packaged }
        : titled;
    /** Named as an inspection by its title or its details, or a benefit-package visit carrying one. */
    const namedAnInspection = namesAnInspection(visit.title, visit.instructions) || packaged !== null || paired !== null;

    const isComplete = Boolean(visit.completedAt || visit.visitStatus === 'COMPLETED');

    /**
     * A move-in that was walked before we ever saw it.
     *
     * Kept, where every other finished visit is skipped, because this one has a
     * job left to do here: it is the baseline a later move-out is compared
     * against. Jobber closes a move-in when the visit completes, and the
     * walkthrough itself happened in Inspect & Cloud, so the record arrives
     * finished and empty — which is exactly the shape the report import
     * consumes. Without it there is nothing to seed, and the move-out has
     * nothing to compare against.
     *
     * Recorded `COMPLETED`, never `SCHEDULED`. That is what answers the concern
     * the skip was written for: the technician queue is `SCHEDULED` and
     * `IN_PROGRESS` only, so a finished visit cannot reappear as work somebody
     * already did.
     *
     * **No longer move-ins alone.** It was, and the reasoning was sound at the
     * time: of the 130 finished visits then sitting here, 47 were filter
     * deliveries and 77 carried a job number for a title and no type at all, so
     * importing them would have been inventing history rather than recovering
     * it.
     *
     * Both of those are now excluded by guards that did not exist when this was
     * written. The 77 untyped ones fail `outcome === 'RESOLVED'`. The filter
     * deliveries fail `namesAnInspection` — unless their details say
     * "+ Occupied Inspection", in which case `type` was already upgraded above
     * and the visit genuinely *is* an occupied inspection. So the type
     * restriction was the only part still doing work, and what it excluded was
     * every completed occupied inspection and move-out in the office's history.
     *
     * That cost was invisible until a quarter was backfilled: 700 of 856 Q3
     * visits came back `alreadyComplete`, and July finished with zero occupied
     * inspections against seventy in September — the difference being that
     * September's had not happened yet.
     *
     * `namesAnInspection` is repeated here rather than relied on below, because
     * the check below runs *after* this branch: a finished visit keeps
     * SKIPPED_COMPLETE, which says more about it. Recovering one without
     * repeating the check would import exactly what that comment feared.
     */
    const isRecoverable =
      type.outcome === 'RESOLVED' &&
      Boolean(visit.property?.id) &&
      Boolean(visit.startAt) &&
      namedAnInspection;

    if (isComplete && !isRecoverable) {
      /**
       * A finished visit that *called itself an inspection* and still could not
       * be recovered is worth being able to find again.
       *
       * Without a code it is one of 494 rows reading SKIPPED_COMPLETE with no
       * reason -- indistinguishable from the cleaning, the drywall and the
       * water leaks, which is exactly where three real inspections sat until
       * somebody went looking (2026-09-22). The status is unchanged, because
       * the visit genuinely is finished and skipped; only the reason is
       * recorded, so `failureCode IS NOT NULL` answers "what did we miss".
       *
       * Left null for everything else. A completed drywall repair has no
       * reason to give, and inventing one would bury the three again.
       */
      const missedReason = !namedAnInspection
        ? null
        : type.outcome === 'AMBIGUOUS'
          ? 'JOBBER_VISIT_TYPE_AMBIGUOUS'
          : type.outcome === 'UNKNOWN'
            ? 'JOBBER_VISIT_TYPE_UNKNOWN'
            : !visit.property?.id
              ? 'JOBBER_PROPERTY_UNMATCHED'
              : 'JOBBER_VISIT_UNSCHEDULED';
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          status: JobberVisitImportStatus.SKIPPED_COMPLETE,
          failureCode: missedReason,
          failureMessage: missedReason
            ? 'Finished in Jobber and named an inspection, but could not be typed or placed.'
            : null,
        },
      });
      result.alreadyComplete += 1;
      return;
    }

    /**
     * Other work, not an inspection.
     *
     * The maintenance calendar is most of what Jobber holds — cleaning, a water
     * leak, drywall, a smoke alarm, and repair work orders on the very
     * equipment the type rules name. Ten of those resolved to HVAC and were
     * imported as inspections; eighteen more matched nothing and were *refused*,
     * which put them in the console as a queue of work waiting for a person.
     * Neither was ever going to become an inspection.
     *
     * Skipped rather than refused, for the reason the filter-delivery branch
     * below gives: this is a decision already made, not a question for someone.
     *
     * Placed after the completed branch so a finished visit keeps
     * SKIPPED_COMPLETE, which says more about it than this would — and before
     * the property is resolved, which is the ordering `notSyncedReason` had to
     * learn: resolving first put work we never import into the mapping queue as
     * addresses to reconcile.
     */
    if (!namedAnInspection) {
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          status: JobberVisitImportStatus.SKIPPED_NOT_SYNCED,
          failureCode: null,
          failureMessage: NOT_AN_INSPECTION_REASON,
        },
      });
      result.notSynced += 1;
      return;
    }

    if (!visit.property?.id) {
      await this.reject(record.id, 'JOBBER_VISIT_HAS_NO_PROPERTY', 'This visit has no property in Jobber.', result);
      return;
    }
    if (!visit.startAt) {
      // Unscheduled in Jobber. Held rather than refused: it becomes importable
      // the moment somebody puts it on a day, with no human step here.
      await this.hold(record.id, JobberVisitImportStatus.PENDING, 'JOBBER_VISIT_UNSCHEDULED', 'This visit has no date in Jobber yet.', result);
      return;
    }

    /**
     * Typed, but a type this integration does not import.
     *
     * Checked before the outcome branch below so it reads as a decision rather
     * than a failure: filter delivery resolves perfectly well, it simply is not
     * an inspection.
     *
     * And checked before the property is resolved, which is the ordering that
     * matters. Resolving the property first meant a filter delivery at an
     * unmapped address created a mapping-queue entry — so the console listed
     * properties to map on behalf of work it was never going to import. Five of
     * six live entries were exactly that.
     */
    if (type.outcome === 'RESOLVED' && !isSyncedType(type.inspectionType)) {
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          status: JobberVisitImportStatus.SKIPPED_NOT_SYNCED,
          failureCode: null,
          failureMessage: notSyncedReason(type.inspectionType),
        },
      });
      result.notSynced += 1;
      return;
    }
    if (type.outcome !== 'RESOLVED') {
      await this.reject(
        record.id,
        type.outcome === 'AMBIGUOUS' ? 'JOBBER_VISIT_TYPE_AMBIGUOUS' : 'JOBBER_VISIT_TYPE_UNKNOWN',
        type.outcome === 'AMBIGUOUS'
          ? `This visit's title matches ${type.matches.length} inspection types. Rename it or set the type by hand.`
          : 'No inspection type matches this visit title.',
        result,
      );
      return;
    }


    const link = await this.mapping.resolveProperty(
      organizationId,
      jobberPropertyOf(visit.property, visit.client),
      index,
    );
    if (link.status !== JobberLinkStatus.LINKED || !link.propertywareBuildingId) {
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          linkId: link.id,
          status: JobberVisitImportStatus.UNMATCHED_PROPERTY,
          failureCode: 'JOBBER_PROPERTY_UNMATCHED',
          failureMessage: link.unresolvedReason ?? 'This Jobber property is not mapped yet.',
        },
      });
      result.unmatched += 1;
      return;
    }
    /**
     * A benefit-package visit naming an HVAC inspection, for a BX or MX tenancy:
     * an occupied inspection.
     *
     * BX and MX never take the HVAC inspection, even "On our AC Plan" (the
     * office, 2026-11-04). The planner knows it, but a visit reaches here by
     * its words alone, and the words on ten BX visits of Q4 2026 said "HVAC
     * Inspection" -- every one was walked as that (2026-11-24: "that should not
     * happen"). The benefit package is the wrapper and its inspection follows
     * the plan, so the plan settles it here too. And such a visit booking both
     * is the occupied inspection alone, not two jobs.
     *
     * Only a benefit-package visit. An HVAC inspection the office names in a
     * title of its own -- "Inspect AC" on a work order -- is work somebody
     * asked for, not the package's, and comes in as it is named.
     */
    const hvacExcluded =
      (packaged === InspectionType.HVAC || paired !== null) &&
      (await this.managementPlanWithoutHvac(organizationId, link.propertywareBuildingId));
    if (hvacExcluded)
      this.logger.warn(`Jobber visit ${visit.id} names an HVAC inspection for a BX or MX tenancy; imported as occupied.`);
    const bookedType = hvacExcluded ? InspectionType.OCCUPIED : type.inspectionType;
    const pair = hvacExcluded ? null : paired;
    /**
     * Booked by hand already: the office does not wait for a release.
     *
     * The first visit to book both jobs (2026-10-13) was refused for days, so
     * the office made its occupied inspection by hand and closed the visit in
     * Jobber -- and the next such visit may well be handled the same way while
     * still open there. Making the pair as well would put the same work on the
     * technician's phone twice. The booking rule only refuses an exact match --
     * same type, same day, still scheduled -- so a hand-made job a day off, or
     * already started, would not have stopped it.
     *
     * So the pair is made only where nothing of either type is booked here, by
     * hand or otherwise without a visit, within a week of the visit's day.
     * Refused with the reason, which re-reads on every sync: cancel the
     * hand-made one and the visit comes in.
     */
    if (pair) {
      const day = dayOf(visit.startAt!);
      const week = 7 * 24 * 60 * 60 * 1000;
      const byHand = await this.prisma.inspection.findFirst({
        where: {
          organizationId,
          propertywareBuildingId: link.propertywareBuildingId,
          inspectionType: { in: [pair.primary, pair.companion] },
          jobberVisitId: null,
          jobberCompanionOfId: null,
          status: { not: InspectionStatus.CANCELLED },
          scheduledAt: { gte: new Date(day.getTime() - week), lte: new Date(day.getTime() + week) },
        },
        select: { inspectionType: true, scheduledAt: true },
      });
      if (byHand) {
        await this.reject(
          record.id,
          'JOBBER_VISIT_BOOKED_BY_HAND',
          `An ${byHand.inspectionType === InspectionType.HVAC ? 'HVAC' : 'occupied'} inspection is already booked here for ${byHand.scheduledAt
            .toISOString()
            .slice(0, 10)}, so this visit's two jobs were not made beside it. Cancel that one to have the visit make them.`,
          result,
          link.id,
        );
        return;
      }
    }
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const plan = await resolveInspectionPlan(tx, {
          organizationId,
          buildingId: link.propertywareBuildingId!,
          unitId: link.propertywareUnitId,
          leaseId: link.propertywareLeaseId,
          inspectionType: bookedType,
          // Only for the off-cycle types — see allowsTechnicianCapture. Without
          // it these are refused outright on a property with no approved plan,
          // which is currently every property in this portfolio.
          allowTechnicianAreaCapture: allowsTechnicianCapture(bookedType),
          scheduledAt: dayOf(visit.startAt!),
          scheduledStartAt: visitWindow(visit).start,
          scheduledEndAt: visitWindow(visit).end,
        });
        const inspection = await insertInspection(tx, plan, {
          priority: 'STANDARD',
          // No human created this, and attributing it to one would put a name
          // against a decision nobody made.
          createdById: null,
          source: InspectionSource.JOBBER,
          jobberVisitId: visit.id,
          jobberJobId: visit.job?.id ?? null,
          jobberJobNumber: visitJobNumber(visit),
          jobberVisitTitle: visit.title ?? null,
          jobberVisitDetails: visitDetailsText(visit.instructions),
          // Only ever set for the recovered move-ins above: work Jobber had
          // already closed arrives finished, and must not read as scheduled.
          ...(isComplete
            ? {
                status: InspectionStatus.COMPLETED,
                completedAt: visit.completedAt ? new Date(visit.completedAt) : new Date(),
              }
            : {}),
        });
        // A benefit-package visit that was published with no day and has just
        // been given one in Jobber (2026-09-20): the quarter's stop takes the
        // inspection that came back, so the plan stops saying it is waiting.
        await tx.tbpQuarterPlanStop.updateMany({
          where: { organizationId, jobberVisitId: visit.id, inspectionId: null },
          data: {
            inspectionId: inspection.id,
            status: TbpStopStatus.PUBLISHED,
            scheduledOn: dayOf(visit.startAt!),
            blockedCode: null,
            blockedMessage: null,
          },
        });

        /**
         * A visit a coordinator booked again in Jobber answers the request
         * that asked for it (2026-10-21), so the queue does not offer to book a
         * second one. Not for work Jobber already closed: that is history
         * arriving late, not a rebooking.
         */
        const rebookOf = isComplete
          ? null
          : await settleRebookedInJobber(tx, {
              organizationId,
              inspection: {
                id: inspection.id,
                propertywareBuildingId: link.propertywareBuildingId,
                propertywareUnitId: link.propertywareUnitId,
                inspectionType: bookedType,
                scheduledAt: dayOf(visit.startAt!),
              },
            });

        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_CREATED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: inspection.id,
            metadata: {
              jobberVisitId: visit.id,
              jobberJobId: visit.job?.id ?? null,
              inspectionType: bookedType,
              areasInspected: plan.scopedAreas.length,
              ...(rebookOf ? { answeredRescheduleRequest: rebookOf } : {}),
            },
          },
        });

        /**
         * The second job the visit books, beside the first and in the same
         * transaction: both, or -- with the refusal said against the visit --
         * neither. No visit of its own (`jobberVisitId` is the first one's),
         * and the visit's Details without the services line, which the first
         * answers.
         */
        let companionId: string | null = null;
        if (pair) {
          const companionPlan = await resolveInspectionPlan(tx, {
            organizationId,
            buildingId: link.propertywareBuildingId!,
            unitId: link.propertywareUnitId,
            leaseId: link.propertywareLeaseId,
            inspectionType: pair.companion,
            allowTechnicianAreaCapture: allowsTechnicianCapture(pair.companion),
            scheduledAt: dayOf(visit.startAt!),
            scheduledStartAt: visitWindow(visit).start,
            scheduledEndAt: visitWindow(visit).end,
          });
          const companion = await insertInspection(tx, companionPlan, {
            priority: 'STANDARD',
            createdById: null,
            source: InspectionSource.JOBBER,
            jobberVisitId: null,
            jobberJobId: visit.job?.id ?? null,
            jobberJobNumber: visitJobNumber(visit),
            jobberVisitTitle: visit.title ?? null,
            jobberVisitDetails: withoutVisitServices(visitDetailsText(visit.instructions)),
            jobberCompanionOfId: inspection.id,
            ...(isComplete
              ? {
                  status: InspectionStatus.COMPLETED,
                  completedAt: visit.completedAt ? new Date(visit.completedAt) : new Date(),
                }
              : {}),
          });
          await tx.auditLog.create({
            data: {
              organizationId,
              action: 'INSPECTION_CREATED_FROM_JOBBER',
              entityType: 'Inspection',
              entityId: companion.id,
              metadata: {
                jobberVisitId: visit.id,
                jobberJobId: visit.job?.id ?? null,
                inspectionType: pair.companion,
                companionOf: inspection.id,
                areasInspected: companionPlan.scopedAreas.length,
              },
            },
          });
          companionId = companion.id;
        }
        return { inspectionId: inspection.id, companionId };
      });
      const { inspectionId, companionId } = created;
      await this.prisma.jobberVisitImport.update({
        where: { id: record.id },
        data: {
          linkId: link.id,
          status: JobberVisitImportStatus.IMPORTED,
          inspectionId,
          failureCode: null,
          failureMessage: null,
        },
      });
      result.imported += companionId ? 2 : 1;
      await this.applyAssignment(organizationId, visit, inspectionId, result);
      if (companionId) await this.applyAssignment(organizationId, visit, companionId, result);
    } catch (error) {
      // A scheduling rule refusing this visit is information, not a crash: the
      // office needs to see "no approved areas" against the visit that hit it.
      // Anything that is not an ApplicationError is a real fault and stops the run.
      if (!(error instanceof ApplicationError)) throw error;
      await this.reject(record.id, error.code, error.message, result, link.id);
    }
  }

  /**
   * Keeps the visit's title and Details on the inspection current.
   *
   * Before the completion and reschedule checks, because both return early and
   * an edit to the Details is neither: a coordinator adding a gate code the day
   * before is exactly the change a technician needs to see. A response that did
   * not carry the field leaves the stored text alone -- a query that dropped it
   * would otherwise wipe what the office wrote.
   */
  private async applyVisitText(
    organizationId: string,
    visit: JobberVisit,
    inspection: {
      id: string;
      jobberVisitTitle: string | null;
      jobberVisitDetails: string | null;
      inspectionType: InspectionType;
    },
    /** A visit's second job: its services are answered on the first (`withoutVisitServices`). */
    options: { withoutServices?: boolean } = {},
  ) {
    const data: { jobberVisitTitle?: string | null; jobberVisitDetails?: string | null } = {};
    /**
     * Named for the kind it is here (2026-12-17). A move-in made a move-out in
     * the console keeps "Move out" in its title when Jobber's copy still says
     * "Move in" -- a rename Jobber refused, or one not sent while pushing edits
     * is off -- as every title of it does (`titleForInspectionType`).
     */
    const title = titleForInspectionType(visit.title ?? null, inspection.inspectionType);
    if (visit.title !== undefined && title !== inspection.jobberVisitTitle) data.jobberVisitTitle = title;
    if (visit.instructions !== undefined) {
      const text = visitDetailsText(visit.instructions);
      const details = options.withoutServices ? withoutVisitServices(text) : text;
      if (details !== inspection.jobberVisitDetails) data.jobberVisitDetails = details;
    }
    if (!Object.keys(data).length) return;
    await this.prisma.inspection.updateMany({ where: { id: inspection.id, organizationId }, data });
  }

  /**
   * The console edits to this inspection that still hold Jobber's copy back.
   *
   * An edit made here and not yet in Jobber wins over Jobber's copy of the same
   * thing -- see `applyChanges`. But only while it can still get there, and
   * only until Jobber itself changes that thing:
   *
   * - With pushes switched off it is never sent, and holding for it froze the
   *   visit for good. A quarter rebuild queued its moves whatever the switch
   *   said, so Jobber moved those visits and the console kept the old days:
   *   three of Moses's October 1 stops that Jobber no longer had there
   *   (2026-10-01).
   * - Jobber changing it after the edit was made is the office changing its
   *   mind in Jobber, and the newer change wins -- told by comparing Jobber's
   *   copy with the one the last sync stored (`jobberChangedSince`).
   *
   * An edit that no longer holds is withdrawn rather than left waiting, so that
   * switching pushes on later cannot send Jobber a change it has since overruled.
   */
  private async heldConsoleEdits(
    organizationId: string,
    inspectionId: string,
    visit: JobberVisit,
    stored: StoredVisit,
  ): Promise<Set<JobberOutboundKind>> {
    const waiting = await this.prisma.jobberOutboundTask.findMany({
      where: {
        organizationId,
        inspectionId,
        kind: { in: [...VISIT_EDIT_KINDS] },
        status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
      },
      select: { id: true, kind: true },
    });
    const held = new Set<JobberOutboundKind>();
    const overruled: { id: string; kind: JobberOutboundKind }[] = [];
    for (const task of waiting)
      if (this.config.pushEditsEnabled && !jobberChangedSince(task.kind, stored.payload, visit)) held.add(task.kind);
      else overruled.push(task);
    if (overruled.length)
      await this.prisma.$transaction(async (tx) => {
        await tx.jobberOutboundTask.deleteMany({
          where: {
            id: { in: overruled.map((task) => task.id) },
            status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'JOBBER_CONSOLE_EDIT_WITHDRAWN',
            entityType: 'Inspection',
            entityId: inspectionId,
            metadata: {
              jobberVisitId: visit.id,
              kinds: overruled.map((task) => task.kind),
              reason: this.config.pushEditsEnabled ? 'CHANGED_IN_JOBBER' : 'PUSH_EDITS_OFF',
            },
          },
        });
      });
    return held;
  }

  /**
   * `applyChanges` for the inspection a visit is linked to, then for the
   * companions it booked with it (`Inspection.jobberCompanionOfId`): the same
   * day, technician, Details and removal, so the two jobs of one visit never
   * drift apart (2026-10-13).
   *
   * The companions are read first. Jobber deleting the visit removes the
   * inspection, which takes untouched companions with it and clears the link
   * of any it has to leave (`removeWithdrawnInspection`).
   */
  private async applyChangesWithCompanions(
    organizationId: string,
    visit: JobberVisit,
    inspectionId: string,
    result: JobberSyncResult,
    stored: StoredVisit = {},
  ) {
    const companions = await this.prisma.inspection.findMany({
      where: { organizationId, jobberCompanionOfId: inspectionId },
      select: { id: true },
    });
    await this.applyChanges(organizationId, visit, inspectionId, result, stored);
    for (const companion of companions)
      await this.applyChanges(organizationId, visit, companion.id, result, stored, { companion: true });
  }

  /**
   * Applies a Jobber-side change to an inspection we already created.
   *
   * The ownership split is enforced here: Jobber owns the schedule, and only
   * until a technician arrives. Once `startedAt` is set, a reschedule becomes a
   * note for the office instead of a silent move — evidence is already being
   * collected against the original visit, and `finalizedAt` freezes it for good.
   *
   * `companion`: the second job of the visit, which has no visit of its own.
   * Its Details leave out the services line, and one the office cancelled
   * stays cancelled.
   */
  private async applyChanges(
    organizationId: string,
    visit: JobberVisit,
    inspectionId: string,
    result: JobberSyncResult,
    stored: StoredVisit = {},
    options: { companion?: boolean } = {},
  ) {
    const inspection = await this.prisma.inspection.findFirst({
      where: { id: inspectionId, organizationId },
      select: {
        id: true,
        status: true,
        startedAt: true,
        scheduledAt: true,
        scheduledStartAt: true,
        scheduledEndAt: true,
        jobberVisitTitle: true,
        jobberVisitDetails: true,
        jobberJobNumber: true,
        // A move-in or move-out Jobber closes with nothing from the app is flagged (`completeFromJobber`).
        inspectionType: true,
        // When it was finished here, to tell a second walk from the first (`walkedAgainInJobber`).
        submittedAt: true,
        completedAt: true,
      },
    });
    if (!inspection) {
      result.skipped += 1;
      return;
    }

    // The job's number, kept current on every pass (2026-11-06): no console
    // edit holds it back, nothing in the console changes it, and a visit the
    // console booked only learns it from Jobber's copy. A response without one
    // leaves the stored number alone.
    const jobNumber = visitJobNumber(visit);
    if (jobNumber && jobNumber !== inspection.jobberJobNumber)
      await this.prisma.inspection.updateMany({
        where: { id: inspection.id, organizationId },
        data: { jobberJobNumber: jobNumber },
      });

    /**
     * Assignment is reconciled on every pass, not only at import.
     *
     * This is the case that actually matters here. Coordinators schedule 15 to
     * 30 days ahead and attach a technician afterwards, so the visit almost
     * always arrives before its assignee does. Copying assignment only at
     * creation would leave every one of those inspections unassigned for good.
     */
    /**
     * An edit made in the console and not yet in Jobber wins over Jobber's copy.
     *
     * Until the push lands, Jobber still holds the old day, technician or
     * Details, and applying them here would undo the office's edit a minute
     * after they made it -- one property's move-in, re-dated at 1:28 and put
     * back at 1:30, was exactly that. Once the push is sent the two agree and
     * this reconciles as before; if it is abandoned, Jobber's copy wins again.
     * So does a change made in Jobber after the edit (`heldConsoleEdits`).
     */
    const held = await this.heldConsoleEdits(organizationId, inspectionId, visit, stored);
    if (!held.has(JobberOutboundKind.VISIT_ASSIGN))
      await this.applyAssignment(organizationId, visit, inspectionId, result);
    if (!held.has(JobberOutboundKind.VISIT_EDIT))
      await this.applyVisitText(organizationId, visit, inspection, { withoutServices: options.companion });

    /**
     * Jobber says the visit is finished.
     *
     * Checked before the reschedule comparison: a completed visit is not a
     * move, and comparing its window would either do nothing or mistake the
     * completion for a change of plan.
     */
    if (visit.completedAt || visit.visitStatus === 'COMPLETED') {
      /**
       * Walked again and closed in Jobber before any pass saw it open.
       *
       * A reservice was booked only while its visit stood open on the later
       * day. The office reopened #21098 (done here Nov 25), the technician
       * walked it again on Dec 3 and closed it in Jobber, and nothing here ever
       * said so: the console kept one visit, on Nov 25, and the office's own
       * record of Dec 3 had no row to stand on ("the info in Jobber did not
       * reflect", 2026-12-08). It is booked the same way, on Jobber's day with
       * Jobber's technician, and closed at once as Jobber closed it.
       */
      if (walkedAgainInJobber(visit, inspection)) {
        const reserviceId = await this.bookReservice(organizationId, visit, inspection, result);
        if (reserviceId)
          await this.completeFromJobber(
            organizationId,
            visit,
            {
              id: reserviceId,
              status: InspectionStatus.SCHEDULED,
              startedAt: null,
              inspectionType: inspection.inspectionType,
            },
            result,
          );
        return;
      }
      await this.completeFromJobber(organizationId, visit, inspection, result);
      return;
    }

    if (held.has(JobberOutboundKind.VISIT_RESCHEDULE) || held.has(JobberOutboundKind.VISIT_CANCEL)) {
      result.skipped += 1;
      return;
    }

    // A companion the office cancelled: its own decision, not the visit's.
    if (options.companion && inspection.status === InspectionStatus.CANCELLED) {
      result.skipped += 1;
      return;
    }

    // Taken off its day because Jobber had it on none. Back on one now?
    if (inspection.status === InspectionStatus.CANCELLED && stored.failureCode === JOBBER_VISIT_UNSCHEDULED) {
      if (visit.startAt) await this.restoreWithdrawn(organizationId, visit, inspectionId, result);
      else result.skipped += 1;
      return;
    }

    if (!visit.startAt) {
      await this.withdrawFromDay(organizationId, visit.id, inspection, 'UNSCHEDULED', result, options);
      return;
    }
    /**
     * The schedule itself is the comparison, because `Visit` has no `updatedAt`.
     *
     * That turned out to be the better signal regardless: it detects the change
     * this sync exists to propagate, rather than firing on any edit to any
     * field. Our own `updatedAt` is unusable here — it moves every time a
     * technician touches the inspection, so ordinary local progress would read
     * as a reschedule.
     */
    const window = visitWindow(visit);
    const day = dayOf(visit.startAt);
    const changed =
      inspection.scheduledAt.getTime() !== day.getTime() ||
      !sameInstant(inspection.scheduledStartAt, window.start) ||
      !sameInstant(inspection.scheduledEndAt, window.end);
    if (!changed) {
      result.skipped += 1;
      return;
    }
    /**
     * A job still to do follows Jobber's day; a walk under way, or a visit
     * already done, does not.
     *
     * It used to follow only while SCHEDULED, and that left the job the office
     * most needed moved where it was. A move-in walked on Nov 30 reached the
     * server empty and was reopened here (IN_PROGRESS, never started) for a
     * reservice; the office put its Jobber visit on Dec 3, and the console kept
     * it on Nov 30, so it was not on the technician's day (2026-12-03). The
     * office then booked a second move-in by hand to get it onto a phone.
     *
     * Moving the day touches none of the work recorded on the job: its videos,
     * photos and answers belong to the inspection, not to a day. What the guard
     * is for is the technician in the middle of a walk -- the job must not jump
     * to another day under them -- and a done visit, whose new day in Jobber is
     * a reservice: new work, booked as a job of its own (`bookReservice`).
     */
    const underWay = inspection.status === InspectionStatus.IN_PROGRESS && Boolean(inspection.startedAt);
    if (!underWay && isDoneInspectionStatus(inspection.status)) {
      await this.bookReservice(organizationId, visit, inspection, result);
      return;
    }
    if (underWay || !UPCOMING_INSPECTION_STATUSES.includes(inspection.status)) {
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId: visit.id },
        data: {
          failureCode: 'JOBBER_RESCHEDULE_NEEDS_REVIEW',
          failureMessage: underWay
            ? 'Jobber moved this visit while the walk is under way. Someone has to decide what happens to the work already recorded.'
            : 'Jobber moved this visit after it was cancelled here.',
        },
      });
      result.skipped += 1;
      return;
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.inspection.update({
          where: { id: inspectionId },
          data: {
            scheduledAt: day,
            scheduledStartAt: window.start,
            scheduledEndAt: window.end,
          },
        });
        const planStop = await moveStopWithVisit(tx, organizationId, inspectionId, day);
        // A technician who asked for another day is answered by the move a
        // coordinator made in Jobber (2026-10-21).
        const answered = await settleMovedInJobber(tx, { organizationId, inspectionId });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_RESCHEDULED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: inspectionId,
            metadata: {
              jobberVisitId: visit.id,
              scheduledAt: visit.startAt,
              ...(planStop ? { planStop } : {}),
              ...(answered.count ? { answeredRescheduleRequests: answered.count } : {}),
            },
          },
        });
      });
      result.rescheduled += 1;
    } catch (error) {
      /**
       * Jobber moved this visit onto a day that already holds the same booking.
       *
       * `Inspection_scheduled_booking_key` refuses it, and rightly — but a
       * clash on one visit must not end the run and strand every visit after
       * it, so this is recorded against that visit and the sync moves on. It
       * needs a person either way: the office has two bookings for the same
       * work and only they can say which survives.
       */
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        await this.prisma.jobberVisitImport.updateMany({
          where: { organizationId, jobberVisitId: visit.id },
          data: {
            failureCode: 'JOBBER_RESCHEDULE_CLASHES',
            failureMessage:
              'Jobber moved this visit onto a day that already has the same inspection booked.',
          },
        });
        result.skipped += 1;
        return;
      }
      throw error;
    }
  }

  /**
   * A visit done here that Jobber has given a later day: a reservice, booked as
   * a job of its own (the office, 2026-12-03: "book it automatically").
   *
   * The office walks a visit again by reopening it in Jobber and moving it to a
   * new day. Nothing here followed: the done inspection rightly keeps its day,
   * and nobody had the new one on their phone. Two done visits were moved like
   * that in one week, and one was walked again with nothing from the app.
   *
   * The reservice takes the Jobber visit over. `jobberVisitId` is unique, and
   * the visit is now about the reservice: the sync gives it Jobber's
   * technician and day from here on, a console edit is pushed to the visit, and
   * submitting it completes the visit. The done inspection keeps everything
   * else -- its job number, its Details, its report, its invoice (see
   * `matchVisit`) -- and its audit says where the visit went. The reservice
   * names it as its parent, the first walk of the visit, and counts the round.
   *
   * A new day only when Jobber already knew the visit was done, so a completion
   * still on its way there is never taken for a reservice; only a later day,
   * so a date corrected backwards books nothing; and not for a visit that
   * booked two jobs, which a person books by hand. Each refusal is said on the
   * visit's import row, as the booking rules' are.
   */
  private async bookReservice(
    organizationId: string,
    visit: JobberVisit,
    done: { id: string; scheduledAt: Date },
    result: JobberSyncResult,
  ): Promise<string | null> {
    const day = dayOf(visit.startAt!);
    const window = visitWindow(visit);
    const notBooked = async (failureMessage: string, failureCode = 'JOBBER_RESERVICE_NOT_BOOKED') => {
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId: visit.id },
        data: { failureCode, failureMessage },
      });
      result.skipped += 1;
      return null;
    };

    if (day.getTime() <= done.scheduledAt.getTime())
      return notBooked(
        'Jobber changed this visit after it was done here, without giving it a later day. Only a later day books a reservice.',
        'JOBBER_RESCHEDULE_NEEDS_REVIEW',
      );
    const unsent = await this.prisma.jobberOutboundTask.count({
      where: {
        organizationId,
        inspectionId: done.id,
        kind: JobberOutboundKind.VISIT_COMPLETED,
        status: { not: JobberOutboundStatus.SENT },
      },
    });
    if (unsent)
      return notBooked(
        'Jobber has not been told this visit is done yet, so its new day was not taken for a reservice. Book one here if it is.',
      );
    const original = await this.prisma.inspection.findFirst({
      where: { id: done.id, organizationId },
      select: {
        inspectionType: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        propertywareLeaseId: true,
        parentInspectionId: true,
        inspectionRound: true,
        _count: { select: { jobberCompanions: true } },
      },
    });
    if (!original?.propertywareBuildingId) return notBooked('This visit has no property here to book a reservice at.');
    if (original._count.jobberCompanions)
      return notBooked('This visit booked two jobs here, so its reservice is booked by hand.');
    // A lease that has since ended is left off, as a booking by hand would be.
    const lease =
      original.propertywareLeaseId && original.propertywareUnitId
        ? await this.prisma.propertywareLease.findFirst({
            where: { id: original.propertywareLeaseId, organizationId, isActive: true },
            select: { id: true },
          })
        : null;
    const firstWalk = original.parentInspectionId ?? done.id;

    try {
      const reserviceId = await this.prisma.$transaction(async (tx) => {
        // Claimed on the visit id: a second pass that read the same done
        // visit finds it already moved and books nothing.
        const claimed = await tx.inspection.updateMany({
          where: { id: done.id, organizationId, jobberVisitId: visit.id },
          data: { jobberVisitId: null },
        });
        if (claimed.count !== 1) return null;
        const plan = await resolveInspectionPlan(tx, {
          organizationId,
          buildingId: original.propertywareBuildingId!,
          unitId: original.propertywareUnitId,
          leaseId: lease?.id ?? null,
          inspectionType: original.inspectionType,
          allowTechnicianAreaCapture: allowsTechnicianCapture(original.inspectionType),
          scheduledAt: day,
          scheduledStartAt: window.start,
          scheduledEndAt: window.end,
        });
        const reservice = await insertInspection(tx, plan, {
          priority: 'STANDARD',
          createdById: null,
          source: InspectionSource.JOBBER,
          jobberVisitId: visit.id,
          jobberJobId: visit.job?.id ?? null,
          jobberJobNumber: visitJobNumber(visit),
          jobberVisitTitle: visit.title ?? null,
          jobberVisitDetails: visitDetailsText(visit.instructions),
          parentInspectionId: firstWalk,
          inspectionRound: (original.inspectionRound ?? 1) + 1,
        });
        // A technician's "book it again" is answered by it, as by any visit booked again in Jobber.
        const rebookOf = await settleRebookedInJobber(tx, {
          organizationId,
          inspection: {
            id: reservice.id,
            propertywareBuildingId: original.propertywareBuildingId!,
            propertywareUnitId: original.propertywareUnitId,
            inspectionType: original.inspectionType,
            scheduledAt: day,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_CREATED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: reservice.id,
            metadata: {
              jobberVisitId: visit.id,
              jobberJobId: visit.job?.id ?? null,
              inspectionType: original.inspectionType,
              areasInspected: plan.scopedAreas.length,
              reserviceOf: done.id,
              ...(rebookOf ? { answeredRescheduleRequest: rebookOf } : {}),
            },
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_RESERVICE_BOOKED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: done.id,
            metadata: { jobberVisitId: visit.id, reserviceId: reservice.id, scheduledAt: visit.startAt },
          },
        });
        await tx.jobberVisitImport.updateMany({
          where: { organizationId, jobberVisitId: visit.id },
          data: {
            status: JobberVisitImportStatus.IMPORTED,
            inspectionId: reservice.id,
            failureCode: null,
            failureMessage: null,
          },
        });
        return reservice.id;
      });
      if (!reserviceId) {
        result.skipped += 1;
        return null;
      }
      result.imported += 1;
      await this.applyAssignment(organizationId, visit, reserviceId, result);
      return reserviceId;
    } catch (error) {
      // Refused by a booking rule -- most often the same job already booked by
      // hand on that day. Nothing moved: the visit stays with the done one.
      if (!(error instanceof ApplicationError)) throw error;
      return notBooked(
        `Jobber gave this done visit a new day, ${day.toISOString().slice(0, 10)}, and its reservice could not be booked here: ${error.message}`,
      );
    }
  }

  /**
   * Takes an inspection off the console because Jobber has its visit on no day.
   *
   * `UNSCHEDULED`: Jobber returned the visit with no day -- it was moved to
   * Unscheduled there. `MISSING`: two sweeps running asked Jobber for it by id
   * and got nothing -- deleted. Either way the console has to stop showing it on
   * the old day, which it did not: three of Moses's October 1 stops were visits
   * Jobber no longer had there (2026-10-01).
   *
   * Deleted, not cancelled (the office, 2026-10-07): a cancelled inspection kept
   * its technician and kept turning up on the map, the dashboard and the phone.
   * A visit moved to Unscheduled that Jobber later gives a day comes back as a
   * new inspection. Work already under way is left for a person.
   */
  private async withdrawFromDay(
    organizationId: string,
    jobberVisitId: string,
    inspection: { id: string; status: InspectionStatus; startedAt: Date | null },
    why: 'UNSCHEDULED' | 'MISSING',
    result: JobberSyncResult,
    options: { companion?: boolean } = {},
  ) {
    const outcome = await this.removeFromConsole(organizationId, jobberVisitId, inspection.id, why, options);
    if (outcome === 'REMOVED') result.withdrawn += 1;
    else result.skipped += 1;
  }

  /**
   * Removes an inspection whose visit Jobber deleted or took off the calendar,
   * tells its technician, and refreshes the console (`removeWithdrawnInspection`).
   * What cannot be removed is said on the visit's Jobber row for a person.
   */
  private async removeFromConsole(
    organizationId: string,
    jobberVisitId: string,
    inspectionId: string,
    why: JobberRemovalReason,
    options: { companion?: boolean } = {},
  ) {
    const removal = await removeWithdrawnInspection(this.prisma, {
      organizationId,
      inspectionId,
      jobberVisitId,
      why,
      companion: options.companion,
    });
    if (removal.outcome === 'REMOVED') {
      if (removal.notify)
        this.technicianEvents?.publish(removal.notify.technicianId, inspectionId, 'CANCELLED', removal.notify.detail);
      // The visit's second job, removed with it: its technician is told too.
      for (const companion of removal.companions ?? [])
        if (companion.notify)
          this.technicianEvents?.publish(
            companion.notify.technicianId,
            companion.inspectionId,
            'CANCELLED',
            companion.notify.detail,
          );
      await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId });
      this.logger.log(`Removed inspection ${inspectionId}: its Jobber visit was ${why.toLowerCase()}.`);
    } else if (removal.outcome === 'IN_USE') {
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId },
        data: {
          failureCode: why === 'DELETED' ? 'JOBBER_VISIT_DELETED_NEEDS_REVIEW' : 'JOBBER_RESCHEDULE_NEEDS_REVIEW',
          failureMessage:
            why === 'DELETED'
              ? 'Jobber deleted this visit after the inspection was already under way. Someone has to decide what happens to the work already recorded.'
              : 'Jobber no longer has this visit on a day, and the inspection is already under way. Someone has to decide what happens to the work already recorded.',
        },
      });
    } else if (removal.outcome === 'KEPT_BY_OFFICE' && why !== 'UNSCHEDULED' && !options.companion) {
      // Not for a companion the office cancelled: the visit is still the other
      // job's, which must keep syncing.
      // Cancelled here first -- the console's cancel deletes the visit in Jobber,
      // and this is that deletion coming back. The office's record stays.
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId },
        data: { status: JobberVisitImportStatus.IGNORED, inspectionId: null, failureCode: null },
      });
    }
    return removal.outcome;
  }

  /**
   * Removes the inspections the sync cancelled before it deleted (2026-10-07):
   * cancelled with a Jobber reason, and nothing done on them. Their technicians
   * are not told -- those jobs left their schedule when they were cancelled.
   * A batch a run, so a backlog clears over a few runs rather than in one.
   */
  private async sweepJobberCancellations(organizationId: string, result: JobberSyncResult) {
    const cancelled = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        status: InspectionStatus.CANCELLED,
        startedAt: null,
        jobberVisitId: { not: null },
        OR: JOBBER_CANCELLATION_PREFIXES.map((prefix) => ({ cancellationReason: { startsWith: prefix } })),
      },
      select: { id: true, jobberVisitId: true, cancellationReason: true },
      take: SWEEP_BATCH,
    });
    for (const row of cancelled) {
      if (!row.jobberVisitId || !cancelledByJobberSync(row.cancellationReason)) continue;
      const removal = await removeWithdrawnInspection(this.prisma, {
        organizationId,
        inspectionId: row.id,
        jobberVisitId: row.jobberVisitId,
        why: legacyRemovalReason(row.cancellationReason),
      });
      if (removal.outcome === 'REMOVED') result.withdrawn += 1;
    }
    if (cancelled.length) await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId });
  }

  /**
   * Puts back an inspection `withdrawFromDay` took off, on the day Jobber has
   * now given its visit.
   *
   * The same inspection -- its id, assignment, plan stop and Details -- not a
   * new one: `Inspection.jobberVisitId` is unique, and a visit coming back is
   * the same visit. The plan stop follows it as it follows any Jobber move.
   */
  private async restoreWithdrawn(
    organizationId: string,
    visit: JobberVisit,
    inspectionId: string,
    result: JobberSyncResult,
  ) {
    const window = visitWindow(visit);
    const day = dayOf(visit.startAt!);
    try {
      const restored = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.inspection.updateMany({
          where: { id: inspectionId, organizationId, status: InspectionStatus.CANCELLED },
          data: {
            status: InspectionStatus.SCHEDULED,
            cancelledAt: null,
            cancellationReason: null,
            scheduledAt: day,
            scheduledStartAt: window.start,
            scheduledEndAt: window.end,
          },
        });
        if (!count) return false;
        const planStop = await moveStopWithVisit(tx, organizationId, inspectionId, day);
        await tx.jobberVisitImport.updateMany({
          where: { organizationId, jobberVisitId: visit.id },
          data: { failureCode: null, failureMessage: null },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_RESCHEDULED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: inspectionId,
            metadata: {
              jobberVisitId: visit.id,
              scheduledAt: visit.startAt,
              restoredFromUnscheduled: true,
              ...(planStop ? { planStop } : {}),
            },
          },
        });
        return true;
      });
      if (restored) result.rescheduled += 1;
      else result.skipped += 1;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      // The code stays, so a later sweep restores it once the office has
      // decided which of the two bookings on that day survives.
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId: visit.id },
        data: {
          failureMessage: 'Jobber gave this visit a day again, and that day already has the same inspection booked.',
        },
      });
      result.skipped += 1;
    }
  }

  /**
   * Linked inspections whose visit the window did not return.
   *
   * The window only returns visits that still have a day inside it, so three
   * changes in Jobber never reached a sweep: a visit deleted, one moved to
   * Unscheduled, and one moved outside the window. The webhook reports each --
   * when its delivery arrives, and for a job deleted whole it may never -- and a
   * missed one left the inspection on its old day for good.
   *
   * So every scheduled inspection whose day is inside the window and whose
   * visit was not in it is asked for by id. A visit that comes back goes through
   * `processVisit` like any other, which moves, withdraws or completes it. One
   * that does not is marked, and withdrawn by the next sweep that finds the same
   * -- so one odd answer from Jobber cannot take anything off a technician's
   * day, and a withdrawal is undone if the visit reappears.
   */
  /**
   * Held addresses asked again, and the finished visits behind a linked one
   * brought in (2026-12-16).
   *
   * Both halves are about what the window never reaches, since it reads seven
   * days back. A property that became active after its only visit had aged out
   * is asked about by `recheckHeld`. And a visit held behind a property that is
   * linked now -- by that, or by a person pressing Link -- is fetched by id:
   * linking released it, but nothing read it again, so a finished move-in from
   * months before stayed out of the console however its address was answered.
   *
   * Finished visits alone. The window imports work still to do, on its day; an
   * unfinished visit from months ago is not a technician's work now, and would
   * land on a day long past. A finished one is recorded COMPLETED by
   * `processVisit`'s recovery: the baseline a later move-out is compared with.
   *
   * At most one Jobber request a run, and none while nothing finished is held
   * behind a linked property -- which is every run but the one after a link.
   */
  private async recheckHeldAddresses(
    organizationId: string,
    index: BuildingIndex,
    rules: Record<InspectionType, string[]>,
    result: JobberSyncResult,
    correlationId: string,
  ) {
    const rechecked = await this.mapping.recheckHeld(organizationId, index);
    if (rechecked.changed)
      this.logger.log({
        event: 'jobber_held_addresses_rechecked',
        correlationId,
        asked: rechecked.asked,
        changed: rechecked.changed,
        linked: rechecked.linked.length,
      });

    const held = await this.prisma.jobberVisitImport.findMany({
      where: {
        organizationId,
        link: { status: JobberLinkStatus.LINKED },
        // Finished, by the visit the sync last stored: the year of Jobber's completion time.
        payload: { path: ['completedAt'], string_starts_with: '2' },
        AND: [
          {
            OR: [
              // Held by the sync before its property was linked.
              { status: JobberVisitImportStatus.UNMATCHED_PROPERTY, failureCode: 'JOBBER_PROPERTY_UNMATCHED' },
              // Released by a person's Link, which writes nothing else on it.
              { status: JobberVisitImportStatus.PENDING, failureCode: null },
            ],
          },
          { OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: new Date(Date.now() - HELD_SETTLED_MS) } }] },
        ],
      },
      orderBy: { lastAttemptAt: 'asc' },
      take: RECONCILE_BATCH,
      select: { id: true, jobberVisitId: true },
    });
    if (!held.length) return;

    const data = await this.client.request(
      organizationId,
      VISITS_BY_IDS_QUERY,
      { ids: held.map((row) => row.jobberVisitId) },
      correlationId,
    );
    const parsed = jobberVisitsPageSchema.safeParse(data);
    if (!parsed.success)
      throw new JobberError(
        'Jobber returned visits in an unexpected shape.',
        'JOBBER_VISIT_SCHEMA_MISMATCH',
        502,
      );
    const found = new Map(parsed.data.visits.nodes.map((visit) => [visit.id, visit]));
    // Nothing back at all, for several, is an answer about the query rather
    // than the visits (`reconcileUnseen` reads it the same way): nothing is marked.
    if (!found.size && held.length > 3) {
      this.logger.warn({ event: 'jobber_held_visits_found_nothing', correlationId, asked: held.length });
      return;
    }

    for (const row of held) {
      const visit = found.get(row.jobberVisitId);
      if (visit?.completedAt) {
        result.visitsSeen += 1;
        const failed = await this.processVisit(organizationId, visit, index, rules, result).then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        if (!failed) continue;
        this.logger.warn({ event: 'jobber_held_visit_failed', correlationId, jobberVisitId: visit.id, reason: failed });
      }
      // Gone from Jobber, no longer finished there, or refused here: marked, so
      // it is asked once. Only while it is still held -- never over an outcome.
      await this.prisma.jobberVisitImport.updateMany({
        where: {
          id: row.id,
          status: { in: [JobberVisitImportStatus.UNMATCHED_PROPERTY, JobberVisitImportStatus.PENDING] },
        },
        data: {
          failureCode: JOBBER_VISIT_NOT_REPLAYED,
          failureMessage: NOT_REPLAYED_MESSAGE,
          lastAttemptAt: new Date(),
        },
      });
    }
  }

  private async reconcileUnseen(
    organizationId: string,
    seen: ReadonlySet<string>,
    window: JobberSyncWindow,
    index: BuildingIndex,
    rules: Record<InspectionType, string[]>,
    result: JobberSyncResult,
    correlationId: string,
  ) {
    const day = 86_400_000;
    const linked = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        status: InspectionStatus.SCHEDULED,
        startedAt: null,
        jobberVisitId: { not: null },
        // A day in from each end: the window's edges are instants and an
        // inspection's day is a date, so a visit on the first or last day can
        // be inside one and outside the other. Those are the next sweep's.
        scheduledAt: {
          gte: new Date(Date.parse(window.startAfter) + day),
          lte: new Date(Date.parse(window.startBefore) - day),
        },
      },
      select: { id: true, status: true, startedAt: true, jobberVisitId: true, jobberJobId: true },
    });
    const unseen = linked.filter(
      (row): row is typeof row & { jobberVisitId: string } =>
        row.jobberVisitId !== null && !seen.has(row.jobberVisitId),
    );
    if (!unseen.length) return;

    const found = new Map<string, JobberVisit>();
    for (let start = 0; start < unseen.length; start += RECONCILE_BATCH) {
      const data = await this.client.request(
        organizationId,
        VISITS_BY_IDS_QUERY,
        { ids: unseen.slice(start, start + RECONCILE_BATCH).map((row) => row.jobberVisitId) },
        correlationId,
      );
      const parsed = jobberVisitsPageSchema.safeParse(data);
      if (!parsed.success)
        throw new JobberError(
          'Jobber returned visits in an unexpected shape.',
          'JOBBER_VISIT_SCHEMA_MISMATCH',
          502,
        );
      for (const visit of parsed.data.visits.nodes) found.set(visit.id, visit);
    }
    for (const visit of found.values()) {
      result.visitsSeen += 1;
      // One visit this cannot handle does not stop the others being looked at.
      await this.processVisit(organizationId, visit, index, rules, result).catch((error) =>
        this.logger.warn({
          event: 'jobber_reconcile_visit_failed',
          correlationId,
          jobberVisitId: visit.id,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    const missing = unseen.filter((row) => !found.has(row.jobberVisitId));
    if (!missing.length) return;
    /**
     * Nothing back at all, for several visits we hold, is an answer about the
     * query rather than the visits -- a filter Jobber changed, say. Nothing is
     * marked, so a wrong answer never counts towards a withdrawal.
     */
    if (!found.size && missing.length > 3) {
      this.logger.warn({ event: 'jobber_reconcile_found_nothing', correlationId, asked: missing.length });
      return;
    }

    const rows = await this.prisma.jobberVisitImport.findMany({
      where: { organizationId, jobberVisitId: { in: missing.map((row) => row.jobberVisitId) } },
      select: { jobberVisitId: true, failureCode: true },
    });
    const missedBefore = new Set(
      rows.filter((row) => row.failureCode === JOBBER_VISIT_MISSING).map((row) => row.jobberVisitId),
    );
    for (const row of missing.filter((row) => !missedBefore.has(row.jobberVisitId)))
      await this.prisma.jobberVisitImport.upsert({
        where: { organizationId_jobberVisitId: { organizationId, jobberVisitId: row.jobberVisitId } },
        // A visit booked here before the booking claimed its row has none.
        create: {
          organizationId,
          jobberVisitId: row.jobberVisitId,
          jobberJobId: row.jobberJobId,
          status: JobberVisitImportStatus.IMPORTED,
          inspectionId: row.id,
          failureCode: JOBBER_VISIT_MISSING,
          failureMessage: MISSING_MESSAGE,
        },
        update: { failureCode: JOBBER_VISIT_MISSING, failureMessage: MISSING_MESSAGE },
      });

    const confirmed = missing.filter((row) => missedBefore.has(row.jobberVisitId));
    if (confirmed.length > MAX_WITHDRAWN_PER_RUN) {
      this.logger.warn({
        event: 'jobber_reconcile_withdrawals_capped',
        correlationId,
        missing: confirmed.length,
        cap: MAX_WITHDRAWN_PER_RUN,
      });
      return;
    }
    for (const row of confirmed) await this.withdrawFromDay(organizationId, row.jobberVisitId, row, 'MISSING', result);
  }

  /**
   * Removes the inspection whose Jobber visit was deleted.
   *
   * For the webhook's VISIT_DESTROY, the one case that knows the visit is gone
   * rather than unseen: the inspection is deleted from the console and the
   * import row ruled out for good (`removeFromConsole`). Without this the
   * subscription would be inert: the delivery recorded, the inspection left on
   * a technician's phone for work that no longer exists.
   *
   * Work already under way is never removed from here. Once a technician has
   * started, evidence exists and someone has to decide what happens to it, so
   * that is recorded against the visit for a person rather than resolved by a
   * webhook.
   *
   * A deleted visit with no inspection still leaves things to put right: its
   * row in the console's queue, and a plan stop published to Jobber with no day.
   */
  async withdrawDeletedVisit(organizationId: string, jobberVisitId: string) {
    const inspection = await this.prisma.inspection.findFirst({
      where: { organizationId, jobberVisitId },
      select: { id: true },
    });
    if (inspection) {
      await this.removeFromConsole(organizationId, jobberVisitId, inspection.id, 'DELETED');
      return;
    }
    await this.prisma.jobberVisitImport.updateMany({
      where: { organizationId, jobberVisitId, status: { not: JobberVisitImportStatus.IGNORED } },
      data: {
        status: JobberVisitImportStatus.IGNORED,
        inspectionId: null,
        failureCode: JOBBER_VISIT_DELETED,
        failureMessage: 'Deleted in Jobber.',
      },
    });
    // Waiting as this visit, whatever a rebuild made of it since: given a day
    // here and not published yet, it would otherwise re-date a visit Jobber no
    // longer has (2026-10-15).
    await this.prisma.tbpQuarterPlanStop.updateMany({
      where: {
        organizationId,
        jobberVisitId,
        inspectionId: null,
        status: { in: [TbpStopStatus.UNSCHEDULED, TbpStopStatus.PLANNED, TbpStopStatus.BLOCKED, TbpStopStatus.FAILED] },
      },
      data: {
        status: TbpStopStatus.EXCLUDED,
        jobberVisitId: null,
        jobberJobId: null,
        scheduledOn: null,
        positionInDay: null,
        blockedMessage: `Its Jobber visit was deleted on ${businessDate()}.`,
      },
    });
  }

  /**
   * Puts Jobber's technician on our inspection, when we recognise them.
   *
   * Never guesses. About half the assignees on a live calendar are Jobber users
   * this app does not know, and putting the wrong technician on an inspection
   * sends the wrong person to somebody's home. An unrecognised assignee is
   * recorded by name against the visit and the inspection stays unassigned,
   * which the console already surfaces on its own.
   *
   * Work in progress is left alone: once a technician has started, reassigning
   * underneath them would move evidence they are actively collecting.
   */
  /**
   * Closes an inspection because Jobber says its visit is finished.
   *
   * Technicians are still working in Jobber while this app is rolled out, so
   * the common case is a visit completed there that was never opened here.
   * Without this the inspection sits SCHEDULED for ever: the sync window only
   * reaches seven days back, so once the visit falls out of it nothing will
   * ever look at that inspection again.
   *
   * COMPLETED, but deliberately **not** finalized. `finalizedAt` is an
   * administrator's sign-off on a report, it freezes the evidence permanently,
   * and spec §11 reserves it for a human — none of which a webhook may claim,
   * least of all for an inspection that holds no evidence at all. Everything
   * that governs frozen evidence keys on `finalizedAt` rather than the status,
   * so leaving it null keeps all of it correct. `completedAt` carries Jobber's
   * own timestamp, because that is when the work actually finished.
   *
   * Work under way here is never touched. Once a technician has started, this
   * app holds evidence and its own lifecycle owns the outcome — an
   * administrator finalizes it. That guard is also what stops a loop: our own
   * completion push makes Jobber fire VISIT_COMPLETE straight back at us, and
   * by then the inspection is submitted or finalized, so it is left alone.
   *
   * **A move-in or move-out with nothing from the app is flagged** (2026-12-02).
   * Both are walked on video, so when Jobber closes one the phone never
   * started, and no video or photo is on the server, the completion has no
   * report behind it. It still reads COMPLETED, because Jobber is right that
   * the visit is finished. `completionBlockedReason` says nothing arrived,
   * which is what the console flags on the list and the inspection page. On
   * 11-30 one property's move-in was walked, nothing reached the server,
   * Jobber's completion closed it, and nobody knew until the office opened an
   * empty report the next day. Other types are closed as before:
   * HVAC, occupied and filter visits are often finished in Jobber alone.
   */
  private async completeFromJobber(
    organizationId: string,
    visit: JobberVisit,
    inspection: {
      id: string;
      status: InspectionStatus;
      startedAt: Date | null;
      inspectionType: InspectionType;
    },
    result: JobberSyncResult,
  ) {
    if (inspection.startedAt || inspection.status !== InspectionStatus.SCHEDULED) {
      result.skipped += 1;
      return;
    }

    const completedAt = visit.completedAt ? new Date(visit.completedAt) : new Date();
    const walkedOnVideo = WALKED_ON_VIDEO.has(inspection.inspectionType);
    let nothingFromApp = false;
    await this.prisma.$transaction(async (tx) => {
      // Any row counts, even an upload still pending: it means the phone got
      // through to the server. Asked only of the types walked on video.
      const appEvidence = walkedOnVideo
        ? Boolean(
            (await tx.inspectionMedia.findFirst({ where: { inspectionId: inspection.id }, select: { id: true } })) ??
              (await tx.inspectionPhoto.findFirst({ where: { inspectionId: inspection.id }, select: { id: true } })),
          )
        : null;
      const flagged = appEvidence === false;
      /**
       * The status is re-asserted in the WHERE clause.
       *
       * The read above ran outside this transaction, so a technician who
       * started the inspection in between would otherwise have their work
       * closed underneath them by a webhook.
       */
      const { count } = await tx.inspection.updateMany({
        where: { id: inspection.id, organizationId, status: InspectionStatus.SCHEDULED, startedAt: null },
        data: {
          status: InspectionStatus.COMPLETED,
          completedAt,
          ...(flagged ? { completionBlockedReason: NOTHING_FROM_APP_REASON } : {}),
        },
      });
      if (count === 0) return;
      await tx.auditLog.create({
        data: {
          organizationId,
          action: 'INSPECTION_COMPLETED_FROM_JOBBER',
          entityType: 'Inspection',
          entityId: inspection.id,
          metadata: {
            jobberVisitId: visit.id,
            completedAt: visit.completedAt ?? null,
            // Recorded because it is the whole point: no inspection was carried
            // out in this app, so there is no report behind this completion.
            capturedInApp: false,
            // For a move-in or move-out: whether any video or photo had reached
            // the server, and so whether the completion was flagged.
            ...(appEvidence === null ? {} : { appEvidence, flaggedNothingFromApp: flagged }),
          },
        },
      });
      result.completedFromJobber += 1;
      nothingFromApp = flagged;
    });
    if (nothingFromApp)
      this.logger.warn({
        event: 'jobber_completed_with_nothing_from_app',
        inspectionId: inspection.id,
        jobberVisitId: visit.id,
        inspectionType: inspection.inspectionType,
      });
  }

  private async applyAssignment(
    organizationId: string,
    visit: JobberVisit,
    inspectionId: string,
    result: JobberSyncResult,
  ) {
    const inspection = await this.prisma.inspection.findFirst({
      where: { id: inspectionId, organizationId },
      select: { startedAt: true, status: true },
    });
    if (!inspection) return;

    const current = await this.prisma.inspectionAssignment.findFirst({
      where: { inspectionId, isCurrent: true },
      select: { id: true, technicianId: true },
    });

    /**
     * Work already under way here keeps the technician it has.
     *
     * Reassigning an inspection somebody has started or finished would rewrite
     * who did it, which is exactly what this guard exists to prevent.
     *
     * But it used to refuse anything that was not SCHEDULED, and that was too
     * broad. A move-in the sync recovers arrives *created* complete — Jobber
     * closed it before we ever saw the visit — so it has never had an
     * assignment for a later pass to overwrite. Recording the first one is not
     * a rewrite; that assignee is the history, not a change to it. 144 recovered
     * inspections read "Unassigned" for this reason while Jobber knew all along
     * who had walked them.
     *
     * So the refusal now needs both halves: the work has begun *and* somebody is
     * already named against it.
     *
     * "Begun" was still read as "anything but SCHEDULED", which kept a job still
     * to do with the old technician: one reopened for a reservice (IN_PROGRESS,
     * nothing started here) or waiting on a follow-up. The office reuses the
     * same Jobber visit for a reservice and gives it to whoever goes, and the
     * sync now follows that visit's day (`applyChanges`) but kept its technician,
     * so the job sat on a phone of somebody Jobber was not sending. 2026-12-03: a
     * reopened move-in Jobber gave to one technician stayed with another here,
     * and the office booked a second move-in by hand so the first could see it.
     * Begun is now what it says: started here, or no longer to do (done or
     * cancelled). A walk recorded here keeps its technician as before.
     */
    const worked = Boolean(inspection.startedAt) || !UPCOMING_INSPECTION_STATUSES.includes(inspection.status);
    if (worked && current) return;

    /**
     * `worked` is only ever true here with nobody named -- the guard above
     * returned otherwise -- so this is exactly the case where the assignment is
     * history rather than a routing decision, and a technician who has since
     * left may be recorded. See `resolveAssignment`.
     */
    const resolution = await resolveAssignment(this.prisma, organizationId, visit, {
      includeDeactivated: worked,
      keepTechnicianId: current?.technicianId,
    });
    if (resolution.outcome === 'NO_ASSIGNEE') return;
    if (resolution.outcome === 'UNKNOWN_ASSIGNEE') {
      await this.prisma.jobberVisitImport.updateMany({
        where: { organizationId, jobberVisitId: visit.id },
        data: { failureMessage: unknownAssigneeReason(resolution.misses) },
      });
      return;
    }

    if (current?.technicianId === resolution.match.technicianId) return;

    try {
      await this.prisma.$transaction(async (tx) => {
        if (current)
          await tx.inspectionAssignment.update({
            where: { id: current.id },
            data: {
              isCurrent: false,
              status: 'UNASSIGNED',
              endedAt: new Date(),
              reason: 'Reassigned in Jobber.',
            },
          });
        await tx.inspectionAssignment.create({
          data: {
            inspectionId,
            technicianId: resolution.match.technicianId,
            // Null on purpose: no person here made this call. See the migration.
            assignedById: null,
            reason: `Assigned in Jobber to ${resolution.match.email}.`,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: current ? 'INSPECTION_REASSIGNED_FROM_JOBBER' : 'INSPECTION_ASSIGNED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: inspectionId,
            metadata: {
              jobberVisitId: visit.id,
              technicianId: resolution.match.technicianId,
              matchedOn: resolution.match.email,
            },
          },
        });
      });
    } catch (error) {
      /**
       * Another pass over the same visit assigned it first.
       *
       * A webhook and the five-minute sweep can read "nobody is current" in the
       * same second, and each added a technician: a move-in carried two current
       * rows from its import until a reassign split them between two people
       * (2026-12-03). `InspectionAssignment_one_current_key` now refuses the
       * second row, so the pass that loses steps aside -- the job has its
       * technician, and the next pass reconciles it with Jobber as usual. It
       * must not end the run and strand every visit after this one.
       */
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        this.logger.warn({ event: 'jobber_assignment_raced', jobberVisitId: visit.id, inspectionId });
        return;
      }
      throw error;
    }
    result.assigned += 1;
  }

  /**
   * Every open work order with a Jobber job, brought to the visit Jobber has
   * for that job (2026-12-04; see `workOrderVisit` for why).
   *
   * Jobber's technician goes on it, its day moves to the visit's, and it closes
   * when every visit of the job is done -- by the same rules an inspection
   * follows its own visit: work started here keeps its technician and its day,
   * and only a work order nobody started is closed. The visit's row names the
   * work order (`inspectionId`), which is how the Day view and the map draw the
   * two as one card.
   *
   * It never makes anything and never sends anything to Jobber: the maintenance
   * app made the job, and the office books its visits there. A work order is
   * never linked through `Inspection.jobberVisitId`, because the sync deletes
   * an inspection whose linked visit is deleted or unscheduled, and a work
   * order lives on in the maintenance app whatever happens to one visit.
   *
   * Reads stored visits only: one query for the open work orders and one for
   * their jobs' visits, every run. No call to Jobber; the sync's assignment
   * sends no email or push.
   */
  private async followWorkOrders(
    organizationId: string,
    window: JobberSyncWindow,
    since: Date,
    result: JobberSyncResult,
  ) {
    // First, a work order with no job takes the one its stored visit names: followed below in this same run.
    await this.linkWorkOrdersToStoredJobs(organizationId).catch((error) =>
      this.logger.warn({
        event: 'jobber_work_orders_link_failed',
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    const orders = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        source: InspectionSource.WORK_ORDER,
        jobberJobId: { not: null },
        status: { in: UPCOMING_INSPECTION_STATUSES },
      },
      select: {
        id: true,
        status: true,
        startedAt: true,
        scheduledAt: true,
        scheduledStartAt: true,
        scheduledEndAt: true,
        jobberJobId: true,
        jobberJobNumber: true,
        inspectionType: true,
      },
    });
    if (!orders.length) return;

    const jobIds = [...new Set(orders.map((order) => order.jobberJobId!))];
    const rows = await this.prisma.jobberVisitImport.findMany({
      where: { organizationId, jobberJobId: { in: jobIds } },
      select: { jobberVisitId: true, jobberJobId: true, status: true, payload: true, lastAttemptAt: true, inspectionId: true },
    });
    const ordersOfJob = new Map<string, number>();
    for (const order of orders) ordersOfJob.set(order.jobberJobId!, (ordersOfJob.get(order.jobberJobId!) ?? 0) + 1);
    const today = businessDate();
    // A day or technician set here and still owed to Jobber (2026-12-18): Jobber's older copy
    // would put the work order back before the outbound worker, which runs after this, has sent it.
    const owed = new Set(
      (
        await this.prisma.jobberOutboundTask.findMany({
          where: {
            organizationId,
            kind: JobberOutboundKind.WORK_ORDER_VISIT,
            status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
            inspectionId: { in: orders.map((order) => order.id) },
          },
          select: { inspectionId: true },
        })
      ).map((task) => task.inspectionId),
    );

    let followed = 0;
    for (const order of orders) {
      if (owed.has(order.id)) continue;
      // Two open work orders on one Jobber job: which visit is whose is for a person to say.
      if ((ordersOfJob.get(order.jobberJobId!) ?? 0) > 1) continue;
      const ofJob = rows.filter((row) => row.jobberJobId === order.jobberJobId);
      // A visit an inspection holds is that inspection's, never a work order's.
      const free = ofJob.filter(
        (row) =>
          row.status !== JobberVisitImportStatus.IMPORTED && (!row.inspectionId || row.inspectionId === order.id),
      );
      const decision = workOrderVisit(free, { today, readThrough: { ...window, since } });
      // One work order this cannot handle does not stop the others.
      const changed = await this.followWorkOrder(organizationId, order, decision, free, result).catch((error) => {
        this.logger.warn({
          event: 'jobber_work_order_follow_failed',
          inspectionId: order.id,
          reason: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
      if (changed) followed += 1;
    }
    if (followed) {
      this.logger.log({ event: 'jobber_work_orders_followed', followed });
      await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId });
    }
  }

  /**
   * An open work order with no Jobber job takes the job of the stored visit whose title ends in its
   * number (`storedJobLinks`, 2026-12-23). Up to three queries a run while a work order waits for a
   * job, none otherwise; no call to Jobber. Each link is guarded and audited, as the job finder's.
   */
  private async linkWorkOrdersToStoredJobs(organizationId: string) {
    const unlinked = (
      await this.prisma.inspection.findMany({
        where: {
          organizationId,
          source: InspectionSource.WORK_ORDER,
          jobberJobId: null,
          workOrderNumber: { not: null },
          status: { in: UPCOMING_INSPECTION_STATUSES },
        },
        select: { id: true, workOrderNumber: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      })
    ).filter((order) => typeof order.workOrderNumber === 'number');
    if (!unlinked.length) return;

    const visits = await this.prisma.jobberVisitImport.findMany({
      where: {
        organizationId,
        jobberJobId: { not: null },
        status: { not: JobberVisitImportStatus.IGNORED },
        OR: unlinked.map((order) => ({ payload: { path: ['title'], string_ends_with: String(order.workOrderNumber) } })),
      },
      select: { jobberJobId: true, status: true, payload: true },
    });
    if (!visits.length) return;

    const jobIds = [...new Set(visits.map((visit) => visit.jobberJobId!))];
    const taken = new Set(
      (
        await this.prisma.inspection.findMany({
          where: { organizationId, source: InspectionSource.WORK_ORDER, jobberJobId: { in: jobIds } },
          select: { jobberJobId: true },
        })
      ).map((held) => held.jobberJobId!),
    );
    const links = storedJobLinks(
      unlinked,
      visits.map((visit) => {
        const payload = visit.payload as { title?: string | null; job?: { jobNumber?: string | number | null } | null } | null;
        return { jobberJobId: visit.jobberJobId, status: visit.status, title: payload?.title, jobNumber: payload?.job?.jobNumber };
      }),
      taken,
    );

    let linked = 0;
    for (const link of links) {
      const done = await this.prisma.$transaction(async (tx) => {
        const held = await tx.inspection.findFirst({
          where: { organizationId, source: InspectionSource.WORK_ORDER, jobberJobId: link.jobberJobId },
          select: { id: true },
        });
        if (held) return false;
        const { count } = await tx.inspection.updateMany({
          where: { id: link.inspectionId, organizationId, jobberJobId: null, status: { in: UPCOMING_INSPECTION_STATUSES } },
          data: { jobberJobId: link.jobberJobId, jobberJobNumber: link.jobberJobNumber ?? undefined },
        });
        if (!count) return false;
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'WORK_ORDER_LINKED_TO_JOBBER_JOB',
            entityType: 'Inspection',
            entityId: link.inspectionId,
            metadata: {
              jobberJobId: link.jobberJobId,
              jobberJobNumber: link.jobberJobNumber,
              workOrderNumber: link.workOrderNumber,
              title: link.title,
              by: 'stored visit',
            },
          },
        });
        return true;
      });
      if (done) linked += 1;
    }
    if (linked) this.logger.log({ event: 'jobber_work_orders_linked_from_stored_visits', linked });
  }

  /** One work order brought to its Jobber visit; whether anything changed. */
  private async followWorkOrder(
    organizationId: string,
    order: {
      id: string;
      status: InspectionStatus;
      startedAt: Date | null;
      scheduledAt: Date;
      scheduledStartAt: Date | null;
      scheduledEndAt: Date | null;
      jobberJobId: string | null;
      jobberJobNumber: string | null;
      inspectionType: InspectionType;
    },
    decision: WorkOrderVisit,
    ofJob: ReadonlyArray<{ jobberVisitId: string; inspectionId: string | null }>,
    result: JobberSyncResult,
  ): Promise<boolean> {
    const visit = decision.kind === 'NONE' ? null : decision.visit;
    let changed = await this.linkWorkOrderVisit(organizationId, order, visit?.id ?? null, ofJob);
    if (!visit) return (await this.releaseWorkOrder(organizationId, order)) || changed;

    const jobNumber = visitJobNumber(visit);
    if (jobNumber && jobNumber !== order.jobberJobNumber)
      await this.prisma.inspection.updateMany({
        where: { id: order.id, organizationId },
        data: { jobberJobNumber: jobNumber },
      });

    const assigned = result.assigned;
    await this.applyAssignment(organizationId, visit, order.id, result);
    if (result.assigned > assigned) changed = true;

    // Its day was only ever "the day it came in" (`scheduledDayFor`): the visit's is the real one,
    // and for a job done in Jobber, the day the work was done.
    if (await this.moveWorkOrder(organizationId, order, visit, result)) changed = true;

    if (decision.kind === 'DONE') {
      const completed = result.completedFromJobber;
      await this.completeFromJobber(organizationId, visit, order, result);
      if (result.completedFromJobber > completed) changed = true;
    }
    return changed;
  }

  /**
   * The visit's row names the work order, and no other row of its job does.
   * Audited when it changes, so how a work order came by its day and
   * technician can be traced to the visit that gave them.
   */
  private async linkWorkOrderVisit(
    organizationId: string,
    order: { id: string; jobberJobId: string | null },
    jobberVisitId: string | null,
    ofJob: ReadonlyArray<{ jobberVisitId: string; inspectionId: string | null }>,
  ): Promise<boolean> {
    const held = ofJob.filter((row) => row.inspectionId === order.id).map((row) => row.jobberVisitId);
    if (jobberVisitId ? held.length === 1 && held[0] === jobberVisitId : !held.length) return false;
    await this.prisma.$transaction(async (tx) => {
      const others = held.filter((id) => id !== jobberVisitId);
      if (others.length)
        await tx.jobberVisitImport.updateMany({
          where: {
            organizationId,
            jobberVisitId: { in: others },
            inspectionId: order.id,
            status: { not: JobberVisitImportStatus.IMPORTED },
          },
          data: { inspectionId: null },
        });
      if (jobberVisitId)
        await tx.jobberVisitImport.updateMany({
          where: {
            organizationId,
            jobberVisitId,
            status: { not: JobberVisitImportStatus.IMPORTED },
            OR: [{ inspectionId: null }, { inspectionId: order.id }],
          },
          data: { inspectionId: order.id },
        });
      await tx.auditLog.create({
        data: {
          organizationId,
          action: jobberVisitId ? 'WORK_ORDER_FOLLOWS_JOBBER_VISIT' : 'WORK_ORDER_LEFT_JOBBER_VISIT',
          entityType: 'Inspection',
          entityId: order.id,
          metadata: { jobberJobId: order.jobberJobId, jobberVisitId, previous: held },
        },
      });
    });
    return true;
  }

  /**
   * A work order with nothing on a day in Jobber gives back the technician
   * Jobber's visit gave it (the office, 2026-12-21, shown #45013 on Moses's day
   * here, Unscheduled in Jobber and with no service schedule in the
   * maintenance app: "why on jobber it says unsched yet on inspection app it
   * says scheduled?").
   *
   * It kept its last day and technician (2026-12-04), so a job the office took
   * off its day in Jobber -- that one with the note "DO NOT SCHEDULE! OWNER
   * DOES NOT WANT ANYONE TO DO REPAIRS" -- stayed on the technician's day and
   * the map for as long as it was open. With nobody on it, it is what it was
   * before the visit had a day: waiting, in Unscheduled.
   *
   * Only what the sync itself gave: a person the office put on it here is
   * theirs to take off, and that choice is owed to Jobber, not undone by it
   * (`owed` above skips those before this is reached). Never under a
   * technician who has started. Every run, not only the one that sees the
   * visit leave, so the work orders already left on a day are released too.
   */
  private async releaseWorkOrder(
    organizationId: string,
    order: { id: string; status: InspectionStatus; startedAt: Date | null; jobberJobId: string | null },
  ): Promise<boolean> {
    if (order.startedAt || !UPCOMING_INSPECTION_STATUSES.includes(order.status)) return false;
    const current = await this.prisma.inspectionAssignment.findFirst({
      where: { inspectionId: order.id, isCurrent: true },
      select: { id: true, technicianId: true, assignedById: true, reason: true },
    });
    if (!current || current.assignedById || !current.reason?.startsWith('Assigned in Jobber')) return false;
    return this.prisma.$transaction(async (tx) => {
      // The guard re-asserted: one a technician started since the read keeps them.
      const { count } = await tx.inspectionAssignment.updateMany({
        where: {
          id: current.id,
          isCurrent: true,
          inspection: { organizationId, startedAt: null, status: { in: UPCOMING_INSPECTION_STATUSES } },
        },
        data: {
          isCurrent: false,
          status: 'UNASSIGNED',
          endedAt: new Date(),
          reason: 'Jobber no longer has the visit on a day.',
        },
      });
      if (!count) return false;
      await tx.auditLog.create({
        data: {
          organizationId,
          action: 'WORK_ORDER_UNASSIGNED_NO_JOBBER_DAY',
          entityType: 'Inspection',
          entityId: order.id,
          metadata: { jobberJobId: order.jobberJobId, technicianId: current.technicianId },
        },
      });
      return true;
    });
  }

  /** A work order nobody has started, moved to its visit's day and hours. */
  private async moveWorkOrder(
    organizationId: string,
    order: {
      id: string;
      status: InspectionStatus;
      startedAt: Date | null;
      scheduledAt: Date;
      scheduledStartAt: Date | null;
      scheduledEndAt: Date | null;
      jobberJobId: string | null;
    },
    visit: JobberVisit,
    result: JobberSyncResult,
  ): Promise<boolean> {
    // Under way here: the job must not jump days under the technician.
    if (order.startedAt || !UPCOMING_INSPECTION_STATUSES.includes(order.status) || !visit.startAt) return false;
    const window = visitWindow(visit);
    const day = dayOf(visit.startAt);
    if (
      order.scheduledAt.getTime() === day.getTime() &&
      sameInstant(order.scheduledStartAt, window.start) &&
      sameInstant(order.scheduledEndAt, window.end)
    )
      return false;
    try {
      const moved = await this.prisma.$transaction(async (tx) => {
        // The guard re-asserted: a technician who started it since the read keeps its day.
        const { count } = await tx.inspection.updateMany({
          where: { id: order.id, organizationId, startedAt: null, status: { in: UPCOMING_INSPECTION_STATUSES } },
          data: { scheduledAt: day, scheduledStartAt: window.start, scheduledEndAt: window.end },
        });
        if (!count) return false;
        // A technician who asked for another day is answered by the move the office made in Jobber.
        const answered = await settleMovedInJobber(tx, { organizationId, inspectionId: order.id });
        await tx.auditLog.create({
          data: {
            organizationId,
            action: 'INSPECTION_RESCHEDULED_FROM_JOBBER',
            entityType: 'Inspection',
            entityId: order.id,
            metadata: {
              jobberVisitId: visit.id,
              jobberJobId: order.jobberJobId,
              scheduledAt: visit.startAt,
              from: order.scheduledAt.toISOString().slice(0, 10),
              workOrder: true,
              ...(answered.count ? { answeredRescheduleRequests: answered.count } : {}),
            },
          },
        });
        return true;
      });
      if (moved) result.rescheduled += 1;
      return moved;
    } catch (error) {
      // The same booking already on that day: for the office to sort out, never the end of the run.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        this.logger.warn({ event: 'jobber_work_order_move_clashes', inspectionId: order.id, jobberVisitId: visit.id });
        return false;
      }
      throw error;
    }
  }

  /** Whether a tenancy at this building is on BX or MX, the plans that never take the HVAC inspection. */
  private async managementPlanWithoutHvac(organizationId: string, propertywareBuildingId: string): Promise<boolean> {
    const tenancies = await this.prisma.propertywareTenant.findMany({
      where: { organizationId, propertywareBuildingId, isActive: true },
      select: { managementPlan: true },
    });
    return tenancies.some((tenancy) => managementPlanExcludesHvac(tenancy.managementPlan));
  }

  private async reject(
    importId: string,
    failureCode: string,
    failureMessage: string,
    result: JobberSyncResult,
    linkId?: string,
  ) {
    await this.prisma.jobberVisitImport.update({
      where: { id: importId },
      data: { status: JobberVisitImportStatus.REJECTED, failureCode, failureMessage, ...(linkId ? { linkId } : {}) },
    });
    result.rejected += 1;
  }

  private async hold(
    importId: string,
    status: JobberVisitImportStatus,
    failureCode: string,
    failureMessage: string,
    result: JobberSyncResult,
  ) {
    await this.prisma.jobberVisitImport.update({
      where: { id: importId },
      data: { status, failureCode, failureMessage },
    });
    result.skipped += 1;
  }
}

/** The Details as written, or null when there are none worth keeping. */
export function visitDetailsText(instructions: string | null | undefined): string | null {
  return instructions && instructions.trim() ? instructions : null;
}

/** Jobber's number for the visit's job as text, "20625"; null when the visit names none. */
export function visitJobNumber(visit: Pick<JobberVisit, 'job'>): string | null {
  const number = visit.job?.jobNumber;
  if (number === null || number === undefined) return null;
  const text = String(number).trim();
  return text || null;
}
