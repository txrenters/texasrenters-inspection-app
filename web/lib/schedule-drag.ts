import type { JobberPerson, JobberVisitSchedule } from '@texasrenters/shared';

/**
 * A visit card dragged on the Schedule's Day view, as Jobber's are (the office,
 * 2026-12-03: "can we make the card likee draggable? the same as in jobber ...
 * when we drag the card it like switch you know just drag").
 *
 * Dropped in another person's column it goes to them; dropped on an hour it
 * starts then, and on the Anytime row it has no clock time. Nothing here sends
 * anything: these work out the whole new team and the whole new schedule, which
 * go the way a change made in the visit's own windows goes.
 */

/** Minutes a drop on the hours is rounded to, as Jobber's grid snaps. */
export const DROP_STEP_MINUTES = 30;
/** How long a visit lasts when a drop gives it its first clock time. */
export const DROPPED_VISIT_MINUTES = 60;
const LAST_MINUTE = 23 * 60 + 59;

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Where on the hours a drop landed, rounded down to the step and kept inside the day. */
export function droppedClock(minutes: number): string {
  const snapped = Math.floor(minutes / DROP_STEP_MINUTES) * DROP_STEP_MINUTES;
  return clock(Math.min(Math.max(snapped, 0), 24 * 60 - DROP_STEP_MINUTES));
}

/** The Jobber person a technician's column stands for; null when Jobber has never had them on a visit. */
export function jobberUserOf(people: readonly JobberPerson[], technicianId: string | null): string | null {
  if (!technicianId) return null;
  return people.find((person) => person.technicianId === technicianId)?.jobberUserId ?? null;
}

/**
 * Everyone on the visit after it is dragged from one person's column to
 * another's: the one it was dragged from comes off, the one it is dropped on
 * goes on, and anybody else on it stays. Null when that changes nothing.
 * `from` and `to` are Jobber's user ids; null is the Unassigned column.
 */
export function movedTeam(team: readonly string[], from: string | null, to: string | null): string[] | null {
  if (from === to) return null;
  const next = team.filter((id) => id !== from);
  if (to && !next.includes(to)) next.push(to);
  const same = next.length === team.length && next.every((id, index) => id === team[index]);
  return same ? null : next;
}

/**
 * The visit's schedule after a drop: on the Anytime row (`start` null) it has
 * no clock time; on an hour it starts then and lasts as long as it did, or an
 * hour if it had no time. Its days are not changed. Null when nothing changes.
 */
export function movedSchedule(schedule: JobberVisitSchedule, start: string | null): JobberVisitSchedule | null {
  if (start === null) return schedule.startTime === null ? null : { ...schedule, startTime: null, endTime: null };
  if (schedule.startTime === start) return null;
  const sameDay = schedule.startDate === schedule.endDate;
  const length =
    schedule.startTime && schedule.endTime && sameDay && minutesOf(schedule.endTime) > minutesOf(schedule.startTime)
      ? minutesOf(schedule.endTime) - minutesOf(schedule.startTime)
      : DROPPED_VISIT_MINUTES;
  // One that ends on a later day keeps its end; one day's visit cannot run past midnight.
  const endTime = !sameDay && schedule.endTime ? schedule.endTime : clock(Math.min(minutesOf(start) + length, LAST_MINUTE));
  return { ...schedule, startTime: start, endTime };
}
