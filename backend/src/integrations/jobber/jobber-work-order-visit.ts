import { businessDate } from '../../common/business-day';
import { jobberVisitSchema, type JobberVisit } from './jobber.schemas';

/**
 * The Jobber visit a work order follows (2026-12-04).
 *
 * A work order reaches this app by two roads that never met. The maintenance
 * app hands it over (`work-order-intake.service.ts`), and it is filed on the
 * day it arrived with nobody on it. The office books the same job in Jobber
 * ("General Maintenance - #44816") and puts a technician on it there. The sync
 * stored that visit, with the job's id, and dropped it as not an inspection --
 * so the work order here never had Jobber's day, its technician or its
 * completion, and was on nobody's phone. On Dec 4, 40 work orders were open
 * here with no technician, 16 of them already done in Jobber.
 *
 * A Jobber job can hold several visits: a repair, then a return trip. The one
 * that matters is the next still to do, from today on, as the Work orders
 * list's "In Jobber" column shows it (`jobberScheduleOf`); with none ahead, the
 * last one left open. Once every visit is done, the job is. Pure, over the
 * visits the sync stored: nothing asks Jobber.
 */

/** A stored visit of the work order's Jobber job, as `JobberVisitImport` holds it. */
export interface StoredJobVisit {
  jobberVisitId: string;
  status: string;
  payload: unknown;
  lastAttemptAt: Date | null;
}

export type WorkOrderVisit =
  /** The visit still to do: the work order takes its day and technician. */
  | { kind: 'TO_DO'; visit: JobberVisit }
  /** Every visit with a day is done: the work order is too, as of the last one. */
  | { kind: 'DONE'; visit: JobberVisit }
  /** Nothing on a day in Jobber: the office has not booked it, or took it off. */
  | { kind: 'NONE' };

export interface WorkOrderVisitOptions {
  /** The Texas day today, `YYYY-MM-DD`: a visit left open on a past day does not outrank the one booked ahead. */
  today: string;
  /**
   * The window a full run of the sync just read, and when that run started.
   *
   * The sync only ever re-reads visits inside its window, so a stored copy is
   * the last word about a visit only while its day is inside it. One whose
   * stored day is inside and that the run did not return has gone from that
   * day in Jobber -- deleted, or moved to Unscheduled -- and is not followed.
   * Outside the window the stored copy is all there is, and it stands.
   */
  readThrough?: { startAfter: string; startBefore: string; since: Date };
}

const isDone = (visit: JobberVisit) => Boolean(visit.completedAt) || visit.visitStatus === 'COMPLETED';

export function workOrderVisit(stored: readonly StoredJobVisit[], options: WorkOrderVisitOptions): WorkOrderVisit {
  const read = options.readThrough;
  const inWindow = (startAt: string) =>
    Boolean(read) && Date.parse(startAt) >= Date.parse(read!.startAfter) && Date.parse(startAt) < Date.parse(read!.startBefore);

  const visits = stored
    // Deleted in Jobber, or ruled out by the office: not a visit of the job any more.
    .filter((row) => row.status !== 'IGNORED')
    .flatMap((row) => {
      const parsed = row.payload ? jobberVisitSchema.safeParse(row.payload) : null;
      if (!parsed?.success || !parsed.data.startAt) return [];
      const gone = inWindow(parsed.data.startAt) && (!row.lastAttemptAt || row.lastAttemptAt < read!.since);
      return gone ? [] : [parsed.data];
    });
  if (!visits.length) return { kind: 'NONE' };

  const toDo = visits
    .filter((visit) => !isDone(visit))
    .sort((left, right) => Date.parse(left.startAt!) - Date.parse(right.startAt!) || left.id.localeCompare(right.id));
  if (toDo.length) {
    const ahead = toDo.find((visit) => businessDate(new Date(visit.startAt!)) >= options.today);
    return { kind: 'TO_DO', visit: ahead ?? toDo[toDo.length - 1]! };
  }

  const doneAt = (visit: JobberVisit) => Date.parse(visit.completedAt ?? visit.startAt!);
  const last = [...visits].sort((left, right) => doneAt(right) - doneAt(left) || left.id.localeCompare(right.id))[0]!;
  return { kind: 'DONE', visit: last };
}
