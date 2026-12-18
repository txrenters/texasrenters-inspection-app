import type { JobberDayComparison, JobberDayRow, JobberMismatch } from '@texasrenters/shared';

import { JOBBER_DAY_STATE_ORDER } from './jobber-day';

/**
 * The daily check's list (2026-12-04): every piece of work the Day view finds
 * out of step, over a run of days, once each.
 *
 * Built from the Day view's own comparison (`compareJobberDay`), so the check
 * and the day somebody opens can never disagree about what differs. Pure.
 */

/** One day as the Day view read it. */
export interface DayRead {
  date: string;
  comparison: Pick<JobberDayComparison, 'rows' | 'otherWork'>;
}

/** What the last check said about a piece of work, so a difference keeps the day it was first seen. */
export type PreviousMismatch = Pick<JobberMismatch, 'key' | 'state' | 'since'>;

function mismatchOf(row: JobberDayRow, date: string): Omit<JobberMismatch, 'since'> | null {
  // On its way to Jobber is not a difference between the two: nothing is asked of anybody.
  if (row.state === 'MATCHES' || row.state === 'SENDING_TO_JOBBER') return null;
  return {
    key: row.key,
    date,
    state: row.state,
    differences: row.differences,
    property: row.property,
    inspectionId: row.inspectionId,
    jobberVisitId: row.jobberVisitId,
    inspectionType: row.inspectionType,
    workOrder: Boolean(row.workOrder),
    here: row.here,
    jobber: row.jobber
      ? {
          startAt: row.jobber.startAt,
          technician: row.jobber.technician,
          title: row.jobber.title,
          completed: row.jobber.completed,
        }
      : null,
    waitingToSend: row.waitingToSend,
  };
}

export function mismatchesOf(
  days: readonly DayRead[],
  previous: readonly PreviousMismatch[],
  today: string,
): { mismatches: JobberMismatch[]; otherWork: number } {
  const found = new Map<string, Omit<JobberMismatch, 'since'>>();
  const otherWork = new Set<string>();
  for (const { date, comparison } of [...days].sort((left, right) => left.date.localeCompare(right.date))) {
    for (const row of comparison.rows) {
      const mismatch = mismatchOf(row, date);
      if (!mismatch) continue;
      const already = found.get(mismatch.key);
      // Work on different days in the two systems is read on both: once as it
      // is here ("Jobber has it on ..."), once on Jobber's day ("Here on ...").
      // It is one difference, kept as it is here, where the office acts on it.
      if (!already || (!already.here && mismatch.here)) found.set(mismatch.key, mismatch);
    }
    for (const work of comparison.otherWork) otherWork.add(work.jobberVisitId);
  }

  const before = new Map(previous.map((entry) => [entry.key, entry]));
  const rank = (state: JobberMismatch['state']) => JOBBER_DAY_STATE_ORDER.indexOf(state);
  const mismatches = [...found.values()]
    .map((mismatch) => {
      const last = before.get(mismatch.key);
      // Unbroken and unchanged: a difference that became another kind is new.
      return { ...mismatch, since: last && last.state === mismatch.state ? last.since : today };
    })
    .sort(
      (left, right) =>
        rank(left.state) - rank(right.state) ||
        left.date.localeCompare(right.date) ||
        left.property.localeCompare(right.property) ||
        left.key.localeCompare(right.key),
    );
  return { mismatches, otherWork: otherWork.size };
}

/** A Texas day `YYYY-MM-DD`, moved by whole days. */
export function shiftDay(day: string, days: number): string {
  const noon = new Date(`${day}T12:00:00.000Z`);
  noon.setUTCDate(noon.getUTCDate() + days);
  return noon.toISOString().slice(0, 10);
}
