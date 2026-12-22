import {
  InspectionSource,
  InspectionStatus,
  InspectionType,
  JobberOutboundKind,
  JobberOutboundStatus,
  LeaseInspectionOutcome,
  type Prisma,
} from '@prisma/client';
import { titleForInspectionType } from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';
import { isDoneInspectionStatus } from '../common/inspection-done';
import { DUPLICATE_BOOKING_SELECT, duplicateBooking, resolveLifecycleBaseline, sameDayRuleHolds } from './inspection-creation';

/**
 * A move-in made a move-out, or a move-out made a move-in, by the office (the
 * office, 2026-12-16: "if rename it like from move in inspection to move out
 * inspection, it should also become a move out inspection not just a mere
 * title but the whole job is").
 *
 * The user's decisions, 2026-12-16:
 * - Only these two, into each other. They walk every room and ask the same
 *   room checklist, so the rooms, recordings, photos, answers and findings
 *   already recorded mean the same under either. An occupied or AC visit asks
 *   other questions, and its answers would sit under the wrong ones.
 * - The type here only. The type sticks: the sync reads a type from the
 *   visit's title only when it first imports the visit, and never writes one
 *   on an inspection it has.
 * - The titles follow it, here and in Jobber (the user, 2026-12-17, "Also
 *   rename in Jobber", after the office's "all should renamed too including
 *   all the titles that points out to it"). Only the kind's words change:
 *   "Zone 2 - Move in inspection" becomes "Zone 2 - Move out inspection"
 *   (`retitleForType`, `titleForInspectionType`).
 * - What was recorded stays as it was. Reports, the comparison and the
 *   baseline follow the new type when next read; the AI's findings stay as it
 *   wrote them until someone presses Re-run AI on a room (billed per room).
 * - At any stage but cancelled, finished and finalized included: nothing
 *   reopens and Jobber stays complete.
 */
export const RETYPABLE_INSPECTION_TYPES: readonly InspectionType[] = [InspectionType.MOVE_IN, InspectionType.MOVE_OUT];

export interface RetypableInspection {
  id: string;
  organizationId: string;
  inspectionType: InspectionType;
  status: InspectionStatus;
  source: InspectionSource;
  jobId: string | null;
  propertywareBuildingId: string | null;
  propertywareUnitId: string | null;
  propertywareLeaseId: string | null;
  scheduledAt: Date;
  baselineInspectionId: string | null;
  /** The Jobber visit's title as the sync last read it, or as the console booked it. */
  jobberVisitTitle: string | null;
}

/** A title the change of type rewrote, as it was and as it is. */
export interface TitleChange {
  before: string;
  after: string;
}

/** What a change of type did besides the type, for the history. */
export interface RetypeSummary {
  baseline: { before: string | null; after: string | null };
  /** Comparisons drawn with this inspection on the side it is no longer on. Redrawn when next read. */
  comparisonsDropped: Array<{ id: string; moveOutInspectionId: string; moveInInspectionId: string; reviewedAt: string | null }>;
  /** Inspections that took this move-in as theirs, now on the latest move-in before them. */
  baselinesMoved: Array<{ inspectionId: string; to: string | null }>;
  /** The lease's own booking of the old kind, which no longer counts as one. */
  leaseScheduleReleased: Array<{ id: string; leaseId: string; outcome: LeaseInspectionOutcome }>;
  /** The titles here that named the old kind, now naming the new one (`retitleForType`). */
  titles: RetitleSummary;
}

export interface RetitleSummary {
  /** The Jobber visit's title on the inspection; sent to Jobber by the caller. */
  visit: TitleChange | null;
  /** The job this console booked it in (`Job.title`). */
  job: TitleChange | null;
  /** A booking not sent to Jobber yet: the title its Jobber job will be made with. */
  bookings: Array<{ taskId: string } & TitleChange>;
}

/** Refuses a change of type the office may not make, before anything is read for it. */
export function assertRetypable(inspection: Pick<RetypableInspection, 'inspectionType' | 'status'>, to: InspectionType) {
  if (!RETYPABLE_INSPECTION_TYPES.includes(inspection.inspectionType) || !RETYPABLE_INSPECTION_TYPES.includes(to))
    throw new ApplicationError(
      422,
      'INSPECTION_TYPE_NOT_CHANGEABLE',
      'Only a move-in and a move-out can be changed into each other.',
    );
  if (inspection.status === InspectionStatus.CANCELLED)
    throw new ApplicationError(409, 'INSPECTION_CANCELLED', 'A cancelled inspection keeps its type.');
}

const SPOKEN: Partial<Record<InspectionType, string>> = {
  [InspectionType.MOVE_IN]: 'move-in',
  [InspectionType.MOVE_OUT]: 'move-out',
};

/**
 * Changes the type and puts right what hangs off it, inside the caller's
 * transaction. The caller has run `assertRetypable` and writes the history.
 */
export async function retypeInspection(
  tx: Prisma.TransactionClient,
  inspection: RetypableInspection,
  to: InspectionType,
  today: string,
): Promise<RetypeSummary> {
  const from = inspection.inspectionType;
  const organizationId = inspection.organizationId;

  /**
   * A second live booking of the new kind on the same day is the duplicate the
   * booking rule refuses, and the database's booking index refuses it too
   * while this one is still scheduled. A visit already walked is a record, not
   * a booking (`inspection-clash-rule`), so it is not held to it.
   */
  if (!isDoneInspectionStatus(inspection.status) && sameDayRuleHolds(to)) {
    const duplicate = await tx.inspection.findFirst({
      where: {
        id: { not: inspection.id },
        organizationId,
        propertywareBuildingId: inspection.propertywareBuildingId,
        propertywareUnitId: inspection.propertywareUnitId,
        inspectionType: to,
        scheduledAt: inspection.scheduledAt,
        status: { notIn: [InspectionStatus.COMPLETED, InspectionStatus.CANCELLED] },
      },
      select: DUPLICATE_BOOKING_SELECT,
    });
    if (duplicate) throw duplicateBooking(duplicate);
  }

  // A job holds one of each kind (`Inspection_one_kind_a_job`): said in words before the index says it.
  if (inspection.jobId) {
    const sibling = await tx.inspection.findFirst({
      where: {
        id: { not: inspection.id },
        organizationId,
        jobId: inspection.jobId,
        inspectionType: to,
        status: { not: InspectionStatus.CANCELLED },
        source: { not: InspectionSource.WORK_ORDER },
      },
      select: { id: true },
    });
    if (sibling)
      throw new ApplicationError(
        409,
        'JOB_ALREADY_HAS_KIND',
        `This job already has a ${SPOKEN[to]} inspection.`,
        [{ inspectionId: sibling.id }],
      );
  }

  // A move-out is compared with the latest move-in before it, linked as a
  // creation would link it; a move-in has no baseline of its own.
  const baselineAfter =
    to === InspectionType.MOVE_OUT && inspection.propertywareBuildingId
      ? await resolveLifecycleBaseline(tx, {
          organizationId,
          propertyId: inspection.propertywareBuildingId,
          unitId: inspection.propertywareUnitId,
          leaseId: inspection.propertywareLeaseId,
          inspectionType: to,
          scheduledAt: inspection.scheduledAt,
        })
      : null;
  await tx.inspection.update({
    where: { id: inspection.id },
    data: { inspectionType: to, baselineInspectionId: baselineAfter },
  });
  const titles = await retitleForType(tx, inspection, to);

  /**
   * A comparison is drawn for a move-out against a move-in. One that has this
   * inspection on the side it has just left is not one any more. Its move-out
   * draws again against the latest move-in the next time it is read, as one
   * drawn under older rules does; nothing is charged from a comparison.
   */
  const comparisons = await tx.inspectionComparison.findMany({
    where: {
      organizationId,
      ...(from === InspectionType.MOVE_IN ? { moveInInspectionId: inspection.id } : { moveOutInspectionId: inspection.id }),
    },
    select: { id: true, moveOutInspectionId: true, moveInInspectionId: true, reviewedAt: true },
  });
  if (comparisons.length)
    await tx.inspectionComparison.deleteMany({ where: { id: { in: comparisons.map((comparison) => comparison.id) } } });

  /**
   * Inspections that took this one as their move-in (a move-out, an occupied
   * or a back-to-market visit, at their creation). Each is given the latest
   * move-in before it, as its creation would have; this one is no longer a
   * move-in, so it cannot be chosen again.
   */
  const baselinesMoved: RetypeSummary['baselinesMoved'] = [];
  if (from === InspectionType.MOVE_IN) {
    const dependants = await tx.inspection.findMany({
      where: { organizationId, baselineInspectionId: inspection.id },
      select: {
        id: true,
        inspectionType: true,
        propertywareBuildingId: true,
        propertywareUnitId: true,
        propertywareLeaseId: true,
        scheduledAt: true,
      },
    });
    for (const dependant of dependants) {
      const next = dependant.propertywareBuildingId
        ? await resolveLifecycleBaseline(tx, {
            organizationId,
            propertyId: dependant.propertywareBuildingId,
            unitId: dependant.propertywareUnitId,
            leaseId: dependant.propertywareLeaseId,
            inspectionType: dependant.inspectionType,
            scheduledAt: dependant.scheduledAt,
          })
        : null;
      await tx.inspection.update({ where: { id: dependant.id }, data: { baselineInspectionId: next } });
      baselinesMoved.push({ inspectionId: dependant.id, to: next });
    }
  }

  /**
   * The lease's own booking of the old kind (`LeaseScheduledInspection`). Left
   * pointing here, the lease's dates would move or call off this inspection
   * as its move-in. Released as the office's cancellation is: not booked again
   * unless the lease's dates move, so changing the type books nothing.
   */
  const leaseRows = await tx.leaseScheduledInspection.findMany({
    where: { organizationId, inspectionId: inspection.id, inspectionType: from },
    select: { id: true, leaseId: true, outcome: true },
  });
  if (leaseRows.length)
    await tx.leaseScheduledInspection.updateMany({
      where: { id: { in: leaseRows.map((row) => row.id) } },
      data: {
        outcome: LeaseInspectionOutcome.CANCELLED,
        inspectionId: null,
        detail: `Made a ${SPOKEN[to]} in the console on ${today}, so it is not this lease's ${SPOKEN[from]}. Booked again only if the lease's dates move.`,
      },
    });

  return {
    baseline: { before: inspection.baselineInspectionId, after: baselineAfter },
    comparisonsDropped: comparisons.map((comparison) => ({
      id: comparison.id,
      moveOutInspectionId: comparison.moveOutInspectionId,
      moveInInspectionId: comparison.moveInInspectionId,
      reviewedAt: comparison.reviewedAt?.toISOString() ?? null,
    })),
    baselinesMoved,
    leaseScheduleReleased: leaseRows,
    titles,
  };
}

/**
 * The titles here that name the inspection's old kind, made to name its new
 * one, inside the caller's transaction (2026-12-17).
 *
 * - The Jobber visit's title on the inspection: what the Schedule, the phone,
 *   the visit card, search and the stock slips print. The caller sends it to
 *   Jobber's visit; until Jobber has it, the sync keeps this copy
 *   (`heldConsoleEdits`), and after, it reads it back the same.
 * - The title of the job this console booked it in, which the job's page, its
 *   email to the technician and search print.
 * - A console booking not sent to Jobber yet, which makes Jobber's job under
 *   the title it was queued with.
 *
 * A title naming both kinds, or neither, is left as it is
 * (`titleForInspectionType`). Jobber's own job title is read and changed by
 * the worker when it sends (`JOB_TITLE_EDIT`), as Jobber has it then.
 */
export async function retitleForType(
  tx: Prisma.TransactionClient,
  inspection: Pick<RetypableInspection, 'id' | 'organizationId' | 'jobId' | 'jobberVisitTitle'>,
  to: InspectionType,
): Promise<RetitleSummary> {
  const organizationId = inspection.organizationId;
  const changed = (before: string | null): TitleChange | null => {
    const after = titleForInspectionType(before, to);
    return before && after && after !== before ? { before, after } : null;
  };

  const visit = changed(inspection.jobberVisitTitle);
  if (visit) await tx.inspection.update({ where: { id: inspection.id }, data: { jobberVisitTitle: visit.after } });

  let job: TitleChange | null = null;
  if (inspection.jobId) {
    const row = await tx.job.findFirst({
      where: { id: inspection.jobId, organizationId },
      select: { id: true, title: true },
    });
    job = row ? changed(row.title) : null;
    if (row && job) await tx.job.update({ where: { id: row.id }, data: { title: job.after } });
  }

  const bookings: RetitleSummary['bookings'] = [];
  const waiting = await tx.jobberOutboundTask.findMany({
    where: {
      organizationId,
      inspectionId: inspection.id,
      kind: JobberOutboundKind.VISIT_CREATE,
      status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
    },
    select: { id: true, jobTitle: true },
  });
  for (const task of waiting) {
    const title = changed(task.jobTitle);
    if (!title) continue;
    await tx.jobberOutboundTask.update({ where: { id: task.id }, data: { jobTitle: title.after } });
    bookings.push({ taskId: task.id, ...title });
  }

  return { visit, job, bookings };
}
