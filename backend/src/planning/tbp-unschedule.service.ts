import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  InspectionStatus,
  InspectionType,
  JobberOutboundKind,
  JobberOutboundStatus,
  JobberVisitImportStatus,
  TbpPlanStatus,
  TbpStopStatus,
  type Prisma,
} from '@prisma/client';

import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import { type AuthenticatedUser, auditActor } from '../common/auth';
import { businessDate } from '../common/business-day';
import { eraseInspectionRows } from '../common/erase-inspection';
import { ApplicationError } from '../common/errors';
import { jobInWords } from '../common/job-in-words';
import { PrismaService } from '../common/prisma.service';
import { getJobberConfig } from '../integrations/jobber/jobber.config';
import { TechnicianEventsGateway } from '../realtime/technician-events.gateway';

/** On a visit's import row once the office unscheduled it here: the visit it named is about to go. */
export const UNSCHEDULED_IN_CONSOLE = 'UNSCHEDULED_IN_CONSOLE';

/** The same, once the office unpublished it: the visit is taken out of Jobber altogether. */
export const UNPUBLISHED_IN_CONSOLE = 'UNPUBLISHED_IN_CONSOLE';

/** Why a visit was left on its day. Each is work somebody did, or a decision somebody made. */
export type KeptReason =
  /** Started, recorded on, or finished: a record, not a booking. */
  | 'IN_USE'
  /** Called off by a person, who kept it as their record. */
  | 'CANCELLED'
  /** A second job on the same Jobber visit has work on it. */
  | 'COMPANION_IN_USE'
  /** Jobber was asked to book or move it and has not answered: what it holds is not known yet. */
  | 'AT_JOBBER';

/**
 * What becomes of a booked visit: moved to Jobber's Unscheduled list to be
 * grouped again, or taken out of Jobber and back to the plan it was published from.
 */
type Undo = 'UNSCHEDULE' | 'UNPUBLISH';

/** Which visits to take off their days: every one from a day on, or the ones named. */
export interface UnscheduleInput {
  /** `YYYY-MM-DD`: every visit of the quarter on this day or later. */
  from?: string;
  /** These visits, whatever their day. */
  stopIds?: string[];
}

export interface UnschedulePreview {
  /** Booked visits that go to Jobber's Unscheduled list (or, never sent there, back to the plan). */
  booked: number;
  /** Visits with a day that were never booked: they only lose the day. */
  notBooked: number;
  kept: { stopId: string; address: string | null; date: string | null; reason: KeptReason }[];
  firstDay: string | null;
  lastDay: string | null;
  /** Some of them are in Jobber and Jobber cannot be told: unscheduling is refused. */
  jobberSwitchedOff: boolean;
}

export interface UnscheduleSummary {
  planId: string;
  /** Moved to Jobber's Unscheduled list; their inspections were deleted. */
  unscheduled: number;
  /** Booked here but never in Jobber: their inspections were deleted, nothing to tell Jobber. */
  removed: number;
  /** Never booked: only their day was taken off. */
  daysCleared: number;
  kept: UnschedulePreview['kept'];
}

/** What unpublishing would do, or did not do and why. */
export interface UnpublishPreview {
  /** Booked visits on a day: inspection deleted here, visit and job taken out of Jobber. */
  booked: number;
  /** Published with no day, waiting in Jobber's Unscheduled list: taken out of it. */
  waiting: number;
  kept: UnschedulePreview['kept'];
  firstDay: string | null;
  lastDay: string | null;
  /** Nothing of the quarter would be left booked, so it is a draft again. */
  backToDraft: boolean;
  /** Some of them are in Jobber and Jobber cannot be told: unpublishing is refused. */
  jobberSwitchedOff: boolean;
}

export interface UnpublishSummary {
  planId: string;
  /** Booked visits taken back: their inspections were deleted. */
  unpublished: number;
  /** Taken out of Jobber's Unscheduled list; they never had an inspection. */
  waitingRemoved: number;
  /** How many of them Jobber has, and is being told to remove. */
  toldJobber: number;
  kept: UnschedulePreview['kept'];
  /** Nothing of the quarter is booked any more: it is a draft again. */
  backToDraft: boolean;
}

/** A visit with no day: where a stop goes when it is taken off one. */
const OFF_ITS_DAY = {
  inspectionId: null,
  scheduledOn: null,
  assignedTechnicianId: null,
  positionInDay: null,
  driveSecondsForecast: null,
  // Taken off by a person, so nothing a person placed is left to keep: the
  // next build groups it like any visit without a day.
  scheduleOverriddenAt: null,
  technicianOverriddenAt: null,
  blockedCode: null,
  blockedMessage: null,
} satisfies Prisma.TbpQuarterPlanStopUncheckedUpdateInput;

const CANDIDATE_SELECT = {
  id: true,
  status: true,
  scheduledOn: true,
  assignedTechnicianId: true,
  jobberVisitId: true,
  jobberJobId: true,
  tenant: { select: { addressLine1: true } },
  inspection: {
    select: {
      id: true,
      status: true,
      startedAt: true,
      scheduledAt: true,
      jobberVisitId: true,
      jobberJobId: true,
      assignments: { where: { isCurrent: true }, take: 1, select: { technicianId: true } },
      jobberCompanions: { select: { id: true } },
    },
  },
} satisfies Prisma.TbpQuarterPlanStopSelect;

type Candidate = Prisma.TbpQuarterPlanStopGetPayload<{ select: typeof CANDIDATE_SELECT }>;

/**
 * Of a stop with no inspection, that something of it is in Jobber or on its way
 * there. Not its status alone: a rebuild may have given one a day again, and a
 * publish may have failed on it, with its visit still in Jobber.
 */
const HELD_BY_JOBBER = [
  { status: TbpStopStatus.UNSCHEDULED },
  { jobberVisitId: { not: null } },
  { jobberJobId: { not: null } },
] satisfies Prisma.TbpQuarterPlanStopWhereInput[];

/** The tasks that put a stop with no inspection in Jobber. */
const STOP_TASK_KINDS = [JobberOutboundKind.TBP_JOB_UNSCHEDULED, JobberOutboundKind.TBP_VISIT_UNSCHEDULE];

const TASK_SELECT = {
  id: true,
  kind: true,
  status: true,
  jobberVisitId: true,
  jobberJobId: true,
  jobCreateUnansweredAt: true,
  visitCreateUnansweredAt: true,
} satisfies Prisma.JobberOutboundTaskSelect;

type StopTask = Prisma.JobberOutboundTaskGetPayload<{ select: typeof TASK_SELECT }>;

/**
 * Whether Jobber may be making something of this task's that is not known here.
 *
 * A visit's mark stays until the task is sent, so one whose visit is already
 * kept is answered: on the task for the kinds that make a visit, and on the stop
 * for one unscheduled, whose task holds the dated visit it replaces.
 */
function unanswered(task: StopTask, heldVisitId: string | null): boolean {
  if (task.jobCreateUnansweredAt) return true;
  if (!task.visitCreateUnansweredAt) return false;
  return task.kind === JobberOutboundKind.TBP_VISIT_UNSCHEDULE
    ? !heldVisitId || heldVisitId === task.jobberVisitId
    : !task.jobberVisitId;
}

/** What one visit's undoing did: what Jobber is told, and which technician. */
interface Undone {
  inJobber: boolean;
  tell: { technicianId: string; inspectionId: string; detail: string } | null;
}

/** Thrown inside a visit's transaction to undo it whole: Jobber may be making this visit now. */
class AtJobberError extends Error {}

/**
 * Takes a published benefit-package quarter's visits off their days, so the
 * office can group them again (2026-10-15: "we should have a way to unschedule
 * them too ... starting next week unschedule all tbp that was scheduled so we
 * can regroup them").
 *
 * A booked visit is undone the way Jobber undoes one when it is moved to
 * Unscheduled there (`removeWithdrawnInspection`): its inspection is deleted,
 * only while nothing was done on it, and the plan stop waits without a day.
 * Jobber is told the same way round -- the visit goes to its Unscheduled list,
 * on the same job (`TBP_VISIT_UNSCHEDULE`) -- and publishing the stop again
 * gives that same visit its new day.
 *
 * Or takes the publishing itself back (`unpublish`; the office, 2026-12-24: "an
 * option to unschedule/unbook or remove the published TBP too, meaning its
 * schedules should be deleted ... and its booking on jobber"): the inspection
 * goes the same way, the visit and its job leave Jobber as a cancelled
 * inspection's do (`VISIT_CANCEL`), and the stop is a planned visit again on the
 * day the plan gave it. A quarter with nothing left booked is a draft again.
 *
 * Work somebody started, recorded or finished stays where it is, and so does a
 * visit a person called off: each is reported back, never quietly skipped.
 *
 * Calls to Jobber: none from here. The outbound worker makes two for each visit
 * unpublished, 25 visits a run. Jobber is not a billed provider.
 */
@Injectable()
export class TbpUnscheduleService {
  private readonly logger = new Logger(TbpUnscheduleService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    // Optional so the service builds in tests without them; the module graph
    // spec proves the running app hands them over.
    @Optional() @Inject(TechnicianEventsGateway) private readonly technicianEvents?: TechnicianEventsGateway,
    @Optional() @Inject(CacheInvalidationService) private readonly cacheInvalidation?: CacheInvalidationService,
  ) {}

  /** What unscheduling would do, changing nothing: the console's confirmation. */
  async preview(user: AuthenticatedUser, planId: string, input: UnscheduleInput): Promise<UnschedulePreview> {
    const { booked, notBooked, kept } = await this.sorted(user, planId, input);
    const days = [...booked, ...notBooked].map(dayOf).filter((day): day is string => Boolean(day)).sort();
    return {
      booked: booked.length,
      notBooked: notBooked.length,
      kept,
      firstDay: days[0] ?? null,
      lastDay: days[days.length - 1] ?? null,
      jobberSwitchedOff: booked.some((stop) => stop.inspection?.jobberVisitId) && !jobberCanBeTold(),
    };
  }

  async unschedule(user: AuthenticatedUser, planId: string, input: UnscheduleInput): Promise<UnscheduleSummary> {
    const { booked, notBooked, kept } = await this.sorted(user, planId, input);
    // Refused before anything is deleted: an inspection gone here while Jobber
    // keeps its day is exactly the disagreement this exists to prevent.
    if (booked.some((stop) => stop.inspection?.jobberVisitId) && !jobberCanBeTold())
      throw new ApplicationError(
        409,
        'JOBBER_EDITS_OFF',
        'Sending changes to Jobber is switched off, so these visits cannot be moved to its Unscheduled list. Unschedule them in Jobber instead.',
      );

    const touchedDays = new Map<string, { date: Date; technicianId: string }>();
    const remember = (stop: Candidate) => {
      if (stop.scheduledOn && stop.assignedTechnicianId)
        touchedDays.set(`${stop.scheduledOn.toISOString()}|${stop.assignedTechnicianId}`, {
          date: stop.scheduledOn,
          technicianId: stop.assignedTechnicianId,
        });
    };

    let unscheduled = 0;
    let removed = 0;
    const tell: { technicianId: string; inspectionId: string; detail: string }[] = [];
    // One visit at a time, each its own transaction: a quarter is a few hundred
    // and the pooler drops a long transaction (see `deleteInspections`).
    for (const stop of booked) {
      const outcome = await this.undoBooked(user, planId, stop, 'UNSCHEDULE');
      if (typeof outcome === 'string') {
        kept.push(keptRow(stop, outcome));
        continue;
      }
      remember(stop);
      if (outcome.inJobber) unscheduled += 1;
      else removed += 1;
      if (outcome.tell) tell.push(outcome.tell);
    }

    if (notBooked.length) {
      notBooked.forEach(remember);
      await this.prisma.tbpQuarterPlanStop.updateMany({
        where: { id: { in: notBooked.map((stop) => stop.id) }, organizationId: user.organizationId, inspectionId: null },
        data: OFF_ITS_DAY,
      });
    }

    await this.recountDays(user.organizationId, planId, [...touchedDays.values()]);
    await this.countPublished(user.organizationId, planId);

    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_VISITS_UNSCHEDULED',
        entityType: 'TbpQuarterPlan',
        entityId: planId,
        metadata: {
          from: input.from ?? null,
          stopIds: input.stopIds?.length ?? null,
          unscheduled,
          removed,
          daysCleared: notBooked.length,
          kept: kept.length,
        },
      },
    });

    // After every commit. The technician is told only about a job they could be
    // on their way to; the rest leave the phone at its next refresh.
    for (const job of tell) this.technicianEvents?.publish(job.technicianId, job.inspectionId, 'CANCELLED', job.detail);
    if (unscheduled + removed)
      await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId: user.organizationId });

    this.logger.log({
      event: 'tbp_plan_visits_unscheduled',
      organizationId: user.organizationId,
      planId,
      unscheduled,
      removed,
      daysCleared: notBooked.length,
      kept: kept.length,
    });
    return { planId, unscheduled, removed, daysCleared: notBooked.length, kept };
  }

  /** What unpublishing would do, changing nothing: the console's confirmation. */
  async previewUnpublish(user: AuthenticatedUser, planId: string, input: UnscheduleInput): Promise<UnpublishPreview> {
    const { booked, waiting, kept } = await this.sorted(user, planId, input, 'UNPUBLISH');
    const days = booked.map(dayOf).filter((day): day is string => Boolean(day)).sort();
    const taken = [...booked, ...waiting].map((stop) => stop.id);
    return {
      booked: booked.length,
      waiting: waiting.length,
      kept,
      firstDay: days[0] ?? null,
      lastDay: days[days.length - 1] ?? null,
      backToDraft: taken.length > 0 && (await this.stillPublished(user.organizationId, planId, taken)) === 0,
      jobberSwitchedOff: [...booked, ...waiting].some(inJobberNow) && !getJobberConfig().pushEditsEnabled,
    };
  }

  /**
   * The publishing of these visits taken back: gone from the schedule, the
   * phones and Jobber, and planned again as they were.
   *
   * A visit keeps the day the plan gave it, unless that day has gone by, so the
   * quarter reads as it did before Publish and can be published again, moved or
   * rebuilt. Nothing books it again until somebody does.
   */
  async unpublish(user: AuthenticatedUser, planId: string, input: UnscheduleInput): Promise<UnpublishSummary> {
    const { booked, waiting, kept } = await this.sorted(user, planId, input, 'UNPUBLISH');
    // Before anything is deleted, as for unscheduling. Only the edits' switch:
    // taking a visit out books nothing.
    if ([...booked, ...waiting].some(inJobberNow) && !getJobberConfig().pushEditsEnabled)
      throw new ApplicationError(
        409,
        'JOBBER_EDITS_OFF',
        'Sending changes to Jobber is switched off, so these visits cannot be removed from it. Nothing was changed.',
      );

    let unpublished = 0;
    let waitingRemoved = 0;
    let toldJobber = 0;
    const tell: NonNullable<Undone['tell']>[] = [];
    const offTheirDay = new Map<string, { date: Date; technicianId: string }>();
    for (const stop of [...booked, ...waiting]) {
      const outcome = stop.inspection
        ? await this.undoBooked(user, planId, stop, 'UNPUBLISH')
        : await this.unpublishWaiting(user, planId, stop);
      if (typeof outcome === 'string') {
        kept.push(keptRow(stop, outcome));
        continue;
      }
      if (stop.inspection) unpublished += 1;
      else waitingRemoved += 1;
      if (outcome.inJobber) toldJobber += 1;
      if (outcome.tell) tell.push(outcome.tell);
      if (stop.scheduledOn && stop.assignedTechnicianId && !keepsItsDay(stop))
        offTheirDay.set(`${stop.scheduledOn.toISOString()}|${stop.assignedTechnicianId}`, {
          date: stop.scheduledOn,
          technicianId: stop.assignedTechnicianId,
        });
    }

    await this.recountDays(user.organizationId, planId, [...offTheirDay.values()]);
    const backToDraft =
      unpublished + waitingRemoved > 0 && (await this.stillPublished(user.organizationId, planId, [])) === 0;
    if (backToDraft) await this.draftAgain(user.organizationId, planId);
    else await this.countPublished(user.organizationId, planId);

    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_UNPUBLISHED',
        entityType: 'TbpQuarterPlan',
        entityId: planId,
        metadata: {
          from: input.from ?? null,
          stopIds: input.stopIds?.length ?? null,
          unpublished,
          waitingRemoved,
          toldJobber,
          kept: kept.length,
          backToDraft,
        },
      },
    });

    for (const job of tell) this.technicianEvents?.publish(job.technicianId, job.inspectionId, 'CANCELLED', job.detail);
    if (unpublished)
      await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId: user.organizationId });

    this.logger.log({
      event: 'tbp_plan_unpublished',
      organizationId: user.organizationId,
      planId,
      unpublished,
      waitingRemoved,
      toldJobber,
      kept: kept.length,
      backToDraft,
    });
    return { planId, unpublished, waitingRemoved, toldJobber, kept, backToDraft };
  }

  /** The quarter's visits still booked, or still in Jobber, apart from these. */
  private stillPublished(organizationId: string, planId: string, apartFrom: string[]) {
    return this.prisma.tbpQuarterPlanStop.count({
      where: {
        planId,
        organizationId,
        ...(apartFrom.length ? { id: { notIn: apartFrom } } : {}),
        OR: [
          { inspectionId: { not: null } },
          // One left out on purpose is a decision, not a booking.
          { status: { not: TbpStopStatus.EXCLUDED }, OR: HELD_BY_JOBBER },
        ],
      },
    });
  }

  /**
   * The quarter as it was before Publish: a draft, with nothing booked. A visit
   * whose inspection somebody had deleted since, or whose booking failed, is
   * planned again with the rest: a draft could neither move it nor lay it out.
   */
  private async draftAgain(organizationId: string, planId: string) {
    await this.prisma.tbpQuarterPlanStop.updateMany({
      where: { planId, organizationId, status: { in: [TbpStopStatus.PUBLISHED, TbpStopStatus.FAILED] }, inspectionId: null },
      data: { status: TbpStopStatus.PLANNED, blockedCode: null, blockedMessage: null },
    });
    await this.prisma.tbpQuarterPlan.updateMany({
      where: { id: planId, organizationId, status: { in: [TbpPlanStatus.PUBLISHED, TbpPlanStatus.PUBLISH_FAILED] } },
      data: {
        status: TbpPlanStatus.DRAFT,
        publishStartedAt: null,
        publishedAt: null,
        publishedById: null,
        publishedCount: 0,
        lastError: null,
      },
    });
  }

  private async countPublished(organizationId: string, planId: string) {
    const publishedCount = await this.prisma.tbpQuarterPlanStop.count({
      where: { planId, organizationId, status: { in: [TbpStopStatus.PUBLISHED, TbpStopStatus.UNSCHEDULED] } },
    });
    await this.prisma.tbpQuarterPlan.update({ where: { id: planId }, data: { publishedCount } });
  }

  /**
   * The plan's visits the request names, sorted: booked and free to undo, with
   * a day and never booked, and left where they are with the reason. To
   * unpublish, those waiting in Jobber with no day too, and never those Jobber
   * has nothing of: they are not published.
   */
  private async sorted(user: AuthenticatedUser, planId: string, input: UnscheduleInput, how: Undo = 'UNSCHEDULE') {
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId: user.organizationId },
      select: { status: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    if (
      plan.status !== TbpPlanStatus.DRAFT &&
      plan.status !== TbpPlanStatus.PUBLISHED &&
      plan.status !== TbpPlanStatus.PUBLISH_FAILED
    )
      throw new ApplicationError(
        409,
        'PLAN_NOT_EDITABLE',
        `This quarter is ${plan.status.toLowerCase()}. Wait for it to finish before taking visits off it.`,
      );

    const named = input.stopIds?.length ? [...new Set(input.stopIds)] : null;
    if (!named && !input.from)
      throw new ApplicationError(422, 'NOTHING_TO_UNSCHEDULE', 'Choose the first day to start from, or the visits.');
    // From a day on means from today on: a day gone by is a record of what
    // happened, and visits missed then are moved one at a time.
    if (!named && input.from! < businessDate())
      throw new ApplicationError(422, 'DATE_PASSED', 'Start from today or a later day.');
    const from = input.from ? new Date(`${input.from}T00:00:00.000Z`) : null;

    const stops = await this.prisma.tbpQuarterPlanStop.findMany({
      where: {
        planId,
        organizationId: user.organizationId,
        ...(named
          ? { id: { in: named } }
          : {
              OR: [
                // The inspection's day decides, not the stop's: Jobber may have moved it.
                { inspection: { scheduledAt: { gte: from! } } },
                how === 'UNPUBLISH'
                  ? {
                      inspectionId: null,
                      status: { not: TbpStopStatus.EXCLUDED },
                      OR: [{ scheduledOn: null }, { scheduledOn: { gte: from! } }],
                      AND: [{ OR: HELD_BY_JOBBER }],
                    }
                  : {
                      inspectionId: null,
                      scheduledOn: { gte: from! },
                      status: { in: [TbpStopStatus.PLANNED, TbpStopStatus.BLOCKED, TbpStopStatus.UNSCHEDULED] },
                    },
              ],
            }),
      },
      orderBy: [{ scheduledOn: 'asc' }, { positionInDay: 'asc' }],
      select: CANDIDATE_SELECT,
    });

    const booked: Candidate[] = [];
    const notBooked: Candidate[] = [];
    const waiting: Candidate[] = [];
    const kept: UnschedulePreview['kept'] = [];
    const inspected = stops.filter((stop) => stop.inspection);
    const worked = await this.workedOn(
      inspected.flatMap((stop) => [stop.inspection!.id, ...stop.inspection!.jobberCompanions.map((c) => c.id)]),
    );
    for (const stop of stops) {
      const inspection = stop.inspection;
      if (!inspection) {
        if (stop.status === TbpStopStatus.EXCLUDED) continue;
        if (how === 'UNPUBLISH') {
          if (waitsInJobber(stop)) waiting.push(stop);
        } else if (stop.scheduledOn) notBooked.push(stop);
        continue;
      }
      if (inspection.status === InspectionStatus.CANCELLED) kept.push(keptRow(stop, 'CANCELLED'));
      else if (inspection.status !== InspectionStatus.SCHEDULED || inspection.startedAt || worked.has(inspection.id))
        kept.push(keptRow(stop, 'IN_USE'));
      else if (inspection.jobberCompanions.some((companion) => worked.has(companion.id)))
        kept.push(keptRow(stop, 'COMPANION_IN_USE'));
      else booked.push(stop);
    }
    return { booked, notBooked, waiting, kept };
  }

  /** Inspections with a recording, a photograph or a checklist answer on them. */
  private async workedOn(inspectionIds: string[]) {
    if (!inspectionIds.length) return new Set<string>();
    const [recorded, photographed, answered] = await Promise.all([
      this.prisma.inspectionMedia.findMany({
        where: { inspectionId: { in: inspectionIds } },
        select: { inspectionId: true },
        distinct: ['inspectionId'],
      }),
      this.prisma.inspectionPhoto.findMany({
        where: { inspectionId: { in: inspectionIds } },
        select: { inspectionId: true },
        distinct: ['inspectionId'],
      }),
      this.prisma.inspectionArea.findMany({
        where: {
          inspectionId: { in: inspectionIds },
          checklistResponses: {
            some: {
              OR: [
                { isClean: { not: null } },
                { isUndamaged: { not: null } },
                { isWorking: { not: null } },
                { textValue: { not: null } },
                { numericValue: { not: null } },
              ],
            },
          },
        },
        select: { inspectionId: true },
        distinct: ['inspectionId'],
      }),
    ]);
    return new Set([...recorded, ...photographed, ...answered].map((row) => row.inspectionId));
  }

  /**
   * One booked visit undone: its inspection (and an untouched second job of the
   * same visit) deleted, Jobber told, and the stop waiting without a day -- or,
   * unpublished, planned again on the day it had.
   *
   * The inspection is claimed under its row's lock first, so a technician
   * pressing Start at the same moment either wins -- and the visit is kept -- or
   * finds nothing to start.
   */
  private async undoBooked(
    user: AuthenticatedUser,
    planId: string,
    stop: Candidate,
    how: Undo,
  ): Promise<'IN_USE' | 'AT_JOBBER' | Undone> {
    const inspection = stop.inspection!;
    const organizationId = user.organizationId;
    const undone = await this.whole(async (tx) => {
      // The tasks before the inspection, in the order the worker writes them: the
      // other way round, the two could each wait on what the other holds.
      const tasks = await this.lockTasks(tx, {
        organizationId,
        OR: [
          { inspectionId: inspection.id, kind: JobberOutboundKind.TBP_VISIT_CREATE },
          ...(how === 'UNPUBLISH' ? [{ tbpStopId: stop.id, kind: { in: STOP_TASK_KINDS } }] : []),
        ],
      });
      const { count } = await tx.inspection.updateMany({
        where: { id: inspection.id, organizationId, startedAt: null, status: InspectionStatus.SCHEDULED },
        data: { updatedAt: new Date() },
      });
      if (!count) return null;

      // Read again under the lock: Jobber may have booked it since the list was read.
      const linked = await tx.inspection.findUnique({
        where: { id: inspection.id },
        select: { jobberVisitId: true, jobberJobId: true },
      });
      const jobberVisitId = linked?.jobberVisitId ?? null;
      const jobberJobId = linked?.jobberJobId ?? null;
      const inJobber = Boolean(jobberVisitId && jobberJobId);
      // All of it, unpublished; unscheduled, only what a booking Jobber had not
      // finished left there -- a job with no visit on it.
      const removed =
        how === 'UNPUBLISH' || !jobberVisitId ? await this.takeOutOfJobber(tx, user, tasks, { jobberVisitId, jobberJobId }) : 0;

      if (how === 'UNSCHEDULE' && inJobber) {
        // Re-armed, not refused, when the stop was unscheduled before: it has
        // been given a day and a new visit since, and this is that visit.
        const visit = { jobberVisitId, jobberJobId };
        await tx.jobberOutboundTask.upsert({
          where: {
            organizationId_tbpStopId_kind: {
              organizationId,
              tbpStopId: stop.id,
              kind: JobberOutboundKind.TBP_VISIT_UNSCHEDULE,
            },
          },
          create: {
            organizationId,
            tbpStopId: stop.id,
            kind: JobberOutboundKind.TBP_VISIT_UNSCHEDULE,
            createdById: user.id,
            ...visit,
          },
          update: {
            status: JobberOutboundStatus.PENDING,
            attempts: 0,
            nextAttemptAt: new Date(),
            lastError: null,
            sentAt: null,
            createdById: user.id,
            ...visit,
          },
        });
        // The dated visit is not an inspection any more: the sync leaves it be,
        // and the visit that replaces it is imported when it gets a day.
        await tx.jobberVisitImport.updateMany({
          where: { organizationId, jobberVisitId: jobberVisitId! },
          data: {
            status: JobberVisitImportStatus.IGNORED,
            inspectionId: null,
            failureCode: UNSCHEDULED_IN_CONSOLE,
            failureMessage: 'Unscheduled in the console: the visit went to Jobber’s Unscheduled list on the same job.',
          },
        });
      }

      await tx.timeSegment.updateMany({ where: { organizationId, inspectionId: inspection.id }, data: { inspectionId: null } });
      for (const companion of inspection.jobberCompanions) {
        await tx.timeSegment.updateMany({ where: { organizationId, inspectionId: companion.id }, data: { inspectionId: null } });
        await eraseInspectionRows(tx, companion.id);
      }
      const erased = await eraseInspectionRows(tx, inspection.id);

      await tx.tbpQuarterPlanStop.update({
        where: { id: stop.id },
        data:
          how === 'UNPUBLISH'
            ? plannedAgain(stop)
            : {
                ...OFF_ITS_DAY,
                // In Jobber with no day; or never sent there, so simply not booked.
                status: inJobber ? TbpStopStatus.UNSCHEDULED : TbpStopStatus.PLANNED,
                // The visit with no day is written here when Jobber has made it.
                jobberVisitId: null,
                jobberJobId: inJobber ? jobberJobId : null,
              },
      });

      const scheduledOn = inspection.scheduledAt.toISOString().slice(0, 10);
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'INSPECTION_DELETED',
          entityType: 'Inspection',
          entityId: inspection.id,
          metadata: {
            source: 'CONSOLE',
            reason: how === 'UNPUBLISH' ? 'TBP_VISIT_UNPUBLISHED' : 'TBP_VISIT_UNSCHEDULED',
            planId,
            stopId: stop.id,
            scheduledOn,
            technicianId: inspection.assignments[0]?.technicianId ?? null,
            jobberVisitId,
            companions: inspection.jobberCompanions.length,
            ...erased,
          },
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          entityType: 'TbpQuarterPlanStop',
          entityId: stop.id,
          ...(how === 'UNPUBLISH'
            ? {
                action: 'TBP_VISIT_UNPUBLISHED',
                metadata: { planId, inspectionId: inspection.id, scheduledOn, jobberVisitId, jobberJobId },
              }
            : {
                action: 'TBP_VISIT_UNSCHEDULED',
                metadata: { planId, inspectionId: inspection.id, scheduledOn, toJobberUnscheduled: inJobber },
              }),
        },
      });
      return { inJobber: how === 'UNPUBLISH' ? removed > 0 : inJobber };
    });
    if (undone === 'AT_JOBBER') return 'AT_JOBBER';
    if (!undone) return 'IN_USE';

    const technicianId = inspection.assignments[0]?.technicianId;
    const soon = inspection.scheduledAt.toISOString().slice(0, 10) <= nextDay(businessDate());
    return {
      inJobber: undone.inJobber,
      tell:
        technicianId && soon
          ? { technicianId, inspectionId: inspection.id, detail: jobInWords(stop.tenant?.addressLine1, inspection.scheduledAt) }
          : null,
    };
  }

  /**
   * One visit published with no day taken out of Jobber's Unscheduled list, or
   * out of the queue to it. It has no inspection, so only the stop and what
   * Jobber holds are put right.
   */
  private async unpublishWaiting(user: AuthenticatedUser, planId: string, stop: Candidate): Promise<'AT_JOBBER' | Undone> {
    const organizationId = user.organizationId;
    const undone = await this.whole(async (tx) => {
      const tasks = await this.lockTasks(tx, { organizationId, tbpStopId: stop.id, kind: { in: STOP_TASK_KINDS } });
      const { count } = await tx.tbpQuarterPlanStop.updateMany({
        where: { id: stop.id, organizationId, inspectionId: null, status: { not: TbpStopStatus.EXCLUDED } },
        data: { updatedAt: new Date() },
      });
      // Given a day in Jobber since the list was read, so it has an inspection now.
      if (!count) throw new AtJobberError();

      const held = await tx.tbpQuarterPlanStop.findUnique({
        where: { id: stop.id },
        select: { jobberVisitId: true, jobberJobId: true },
      });
      const jobberVisitId = held?.jobberVisitId ?? null;
      const jobberJobId = held?.jobberJobId ?? null;
      const removed = await this.takeOutOfJobber(tx, user, tasks, { jobberVisitId, jobberJobId });

      await tx.tbpQuarterPlanStop.update({ where: { id: stop.id }, data: plannedAgain(stop) });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'TBP_VISIT_UNPUBLISHED',
          entityType: 'TbpQuarterPlanStop',
          entityId: stop.id,
          metadata: { planId, inspectionId: null, jobberVisitId, jobberJobId },
        },
      });
      return { inJobber: removed > 0 };
    });
    return undone === 'AT_JOBBER' ? undone : { inJobber: undone.inJobber, tell: null };
  }

  /** One visit's transaction, undone whole and said so when Jobber is in the middle of making it. */
  private async whole<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | 'AT_JOBBER'> {
    try {
      return await this.prisma.$transaction(work);
    } catch (error) {
      if (error instanceof AtJobberError) return 'AT_JOBBER';
      throw error;
    }
  }

  /** The tasks that put a visit in Jobber, locked first, so what is read is what the worker last wrote. */
  private async lockTasks(tx: Prisma.TransactionClient, where: Prisma.JobberOutboundTaskWhereInput) {
    await tx.jobberOutboundTask.updateMany({ where, data: { updatedAt: new Date() } });
    return tx.jobberOutboundTask.findMany({ where, select: TASK_SELECT });
  }

  /**
   * Everything Jobber holds of one visit queued for removal, and the tasks that
   * put it there taken back. Answers with how many removals that was.
   *
   * The worker writes down that it is asking Jobber before the request leaves
   * (`jobber-create-once.ts`), on the rows `lockTasks` holds. So a mark found
   * here means Jobber may be making it now, and the visit is left for a second
   * try; and with none, the row is gone before the worker can write one, which
   * stops it there. Without this, a quarter unpublished minutes after it was
   * published would leave jobs in Jobber that nothing here knows of.
   *
   * The tasks already sent go as well: publishing takes a stop with one for a
   * visit Jobber still has.
   */
  private async takeOutOfJobber(
    tx: Prisma.TransactionClient,
    user: AuthenticatedUser,
    tasks: StopTask[],
    held: { jobberVisitId: string | null; jobberJobId: string | null },
  ): Promise<number> {
    if (tasks.some((task) => unanswered(task, held.jobberVisitId))) throw new AtJobberError();
    if (tasks.length) await tx.jobberOutboundTask.deleteMany({ where: { id: { in: tasks.map((task) => task.id) } } });

    const unsent = tasks.filter((task) => task.status !== JobberOutboundStatus.SENT);
    const visits = new Map<string, string | null>();
    if (held.jobberVisitId) visits.set(held.jobberVisitId, held.jobberJobId);
    // One still on its old day, that Jobber was yet to be asked to unschedule.
    for (const task of unsent) if (task.jobberVisitId) visits.set(task.jobberVisitId, task.jobberJobId);
    // A job made for it whose visit never was.
    const withVisits = new Set(visits.values());
    const bareJobs = new Set(
      [held.jobberJobId, ...unsent.map((task) => task.jobberJobId)].filter((id): id is string => id !== null && !withVisits.has(id)),
    );

    for (const [jobberVisitId, jobberJobId] of visits) await this.removeFromJobber(tx, user, { jobberVisitId, jobberJobId });
    for (const jobberJobId of bareJobs) await this.removeFromJobber(tx, user, { jobberVisitId: null, jobberJobId });
    return visits.size + bareJobs.size;
  }

  /**
   * Jobber owes this visit's removal: the visit deleted and its job closed, or
   * only the visit when the job holds other work, as for a cancelled inspection.
   *
   * On no stop, as a deleted inspection's is on no inspection. A task on the stop
   * would go with it when a rebuild drops a property that left the package, and
   * Jobber would keep the visit; and a stop published and unpublished again
   * would overwrite the first removal with the second.
   */
  private async removeFromJobber(
    tx: Prisma.TransactionClient,
    user: AuthenticatedUser,
    held: { jobberVisitId: string | null; jobberJobId: string | null },
  ) {
    await tx.jobberOutboundTask.create({
      data: { organizationId: user.organizationId, kind: JobberOutboundKind.VISIT_CANCEL, createdById: user.id, ...held },
    });
    if (held.jobberVisitId)
      await tx.jobberVisitImport.updateMany({
        where: { organizationId: user.organizationId, jobberVisitId: held.jobberVisitId },
        data: {
          status: JobberVisitImportStatus.IGNORED,
          inspectionId: null,
          failureCode: UNPUBLISHED_IN_CONSOLE,
          failureMessage: 'Unpublished in the console: the visit is being removed from Jobber.',
        },
      });
  }

  /**
   * The days visits left, counted again from what is still on them.
   *
   * Not measured again: a published day's drive is Google's or Mapbox's, and
   * re-measuring a few hundred days costs a call each. Its drive stays as it
   * was until the next build or "Optimize route" -- what changes is how many
   * visits it holds, and a day left with none is gone.
   */
  private async recountDays(organizationId: string, planId: string, days: { date: Date; technicianId: string }[]) {
    for (const day of days) {
      const left = await this.prisma.tbpQuarterPlanStop.findMany({
        where: {
          planId,
          organizationId,
          scheduledOn: day.date,
          assignedTechnicianId: day.technicianId,
          status: { in: [TbpStopStatus.PLANNED, TbpStopStatus.PUBLISHED] },
          OR: [{ inspectionId: null }, { inspection: { status: { not: InspectionStatus.CANCELLED } } }],
        },
        select: { onSiteMinutes: true, inspectionType: true },
      });
      const where = { planId, organizationId, date: day.date, technicianId: day.technicianId };
      if (!left.length) {
        await this.prisma.tbpQuarterPlanDay.deleteMany({ where });
        continue;
      }
      await this.prisma.tbpQuarterPlanDay.updateMany({
        where,
        data: {
          stopCount: left.length,
          onSiteMinutes: left.reduce((sum, stop) => sum + (stop.onSiteMinutes ?? 0), 0),
          hvacStopCount: left.filter((stop) => stop.inspectionType === InspectionType.HVAC).length,
        },
      });
    }
  }
}

/** Published with no day: in Jobber's Unscheduled list, or queued for it (`HELD_BY_JOBBER`). */
const waitsInJobber = (stop: Candidate) =>
  stop.status === TbpStopStatus.UNSCHEDULED || Boolean(stop.jobberVisitId ?? stop.jobberJobId);

/** Jobber has something of it to remove. One only queued has nothing there yet. */
const inJobberNow = (stop: Candidate) =>
  Boolean(stop.inspection ? stop.inspection.jobberVisitId : (stop.jobberVisitId ?? stop.jobberJobId));

/** Its planned day is still to come. */
const keepsItsDay = (stop: Candidate) =>
  Boolean(stop.scheduledOn && stop.scheduledOn.toISOString().slice(0, 10) >= businessDate());

/** The stop as the plan had it before Publish, without a day that has gone by. */
const plannedAgain = (stop: Candidate) =>
  ({
    ...(keepsItsDay(stop) ? {} : OFF_ITS_DAY),
    status: TbpStopStatus.PLANNED,
    inspectionId: null,
    jobberVisitId: null,
    jobberJobId: null,
    blockedCode: null,
    blockedMessage: null,
  }) satisfies Prisma.TbpQuarterPlanStopUncheckedUpdateInput;

/** Jobber hears of it only when both a visit may be booked and one deleted. */
function jobberCanBeTold() {
  const config = getJobberConfig();
  return config.tbpBookingEnabled && config.pushEditsEnabled;
}

function dayOf(stop: Candidate): string | null {
  const day = stop.inspection?.scheduledAt ?? stop.scheduledOn;
  return day ? day.toISOString().slice(0, 10) : null;
}

function keptRow(stop: Candidate, reason: KeptReason): UnschedulePreview['kept'][number] {
  return { stopId: stop.id, address: stop.tenant?.addressLine1 ?? null, date: dayOf(stop), reason };
}

/** The `YYYY-MM-DD` after this one. */
function nextDay(date: string) {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
