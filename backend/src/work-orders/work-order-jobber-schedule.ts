import type { WorkOrderJobberSchedule } from '@texasrenters/shared';

import { businessDate } from '../common/business-day';
import { jobberVisitSchema } from '../integrations/jobber/jobber.schemas';

/**
 * Whether a work order is already booked in Jobber, from the visits the sync
 * stored for its Jobber job (2026-11-26: "a checker whether the app is already
 * scheduled in jobber").
 *
 * The visit shown is the next one still to do, from today on; with none, the
 * latest. A job with no visit the sync holds is not scheduled -- the sync keeps
 * visits from 7 days back to 60 ahead, so "not scheduled" means none in that
 * window. Reads stored payloads only: no call to Jobber.
 */
/**
 * The same, from the sync's own rows: a visit deleted in Jobber, or ruled out by the office, is kept as
 * a row marked IGNORED and is not a visit of the job any more -- `workOrderVisit` leaves it out when a
 * work order follows its job, and this did not. Work order 45089 (2026-12-23) was booked for Dec 23 with
 * Emanuel Hall, the visit was taken off in Jobber the same evening, and the list went on saying
 * "Scheduled · Dec 23 · Emanuel Hall" beside "Unassigned", and the AI suggestions left it out as booked.
 */
export function jobberScheduleOfStored(
  rows: readonly { status: string; payload: unknown }[],
  today: string,
): WorkOrderJobberSchedule {
  return jobberScheduleOf(
    rows.filter((row) => row.status !== 'IGNORED').map((row) => row.payload),
    today,
  );
}

export function jobberScheduleOf(payloads: readonly unknown[], today: string): WorkOrderJobberSchedule {
  const visits = payloads
    .map((payload) => jobberVisitSchema.safeParse(payload))
    .flatMap((parsed) => (parsed.success && parsed.data.startAt ? [parsed.data] : []))
    .map((visit) => ({ visit, date: businessDate(new Date(visit.startAt!)) }))
    .sort((a, b) => a.visit.startAt!.localeCompare(b.visit.startAt!));
  if (!visits.length) return { scheduled: false, date: null, startAt: null, team: [], completed: false };

  const shown =
    visits.find(({ visit, date }) => !visit.completedAt && date >= today) ?? visits[visits.length - 1]!;
  return {
    scheduled: true,
    date: shown.date,
    startAt: shown.visit.allDay ? null : new Date(shown.visit.startAt!).toISOString(),
    team: (shown.visit.assignedUsers?.nodes ?? []).map((user) => user.name?.full?.trim() ?? '').filter(Boolean),
    completed: Boolean(shown.visit.completedAt),
  };
}
