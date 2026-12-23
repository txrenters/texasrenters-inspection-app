import type { JobberDayComparison, JobberPerson, JobberVisitSchedule } from '@texasrenters/shared';

import { shiftDay } from './clock';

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

/**
 * A person's Anytime cards after one is dragged to a new place among them (2026-12-23): the ids of this
 * app's own visits and tasks, top to bottom. `at` is how many of the list's other cards the dragged one
 * is under. Null when the card has no id of this app's to be placed by, or is let go where it was.
 */
export function handOrder(list: readonly { key: string; id: string | null }[], movedKey: string, at: number): string[] | null {
  const moved = list.find((entry) => entry.key === movedKey);
  if (!moved?.id) return null;
  const others = list.filter((entry) => entry.key !== movedKey);
  const next = [...others.slice(0, at), moved, ...others.slice(at)];
  if (next.every((entry, index) => entry.key === list[index]?.key)) return null;
  return next.flatMap((entry) => (entry.id ? [entry.id] : []));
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
export function movedSchedule(given: JobberVisitSchedule, start: string | null): JobberVisitSchedule | null {
  const schedule = onADay(given);
  // One that was on no day is on one now, whatever its time: that is a change.
  if (schedule !== given && (start === null ? schedule.startTime === null : schedule.startTime === start)) return schedule;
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

/** Whole days from one `yyyy-MM-dd` to another: calendar arithmetic, with no zone in it. */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000);

/**
 * A card dropped on a day of the Week view or the Month view (the office,
 * 2026-12-08: "drag to date or technician to reasign or reschedule", as
 * Jobber's week and month let a visit be moved). The visit starts on the day
 * it is let go on and lasts as many days as it did. Its clock time follows
 * where on that day it landed, as on the Day view: none on the Anytime row
 * (`start` null), that hour on the hours. Where a day has neither -- a day of
 * the Month view -- `start` is left out and the clock time stays as it was.
 * Null when nothing changes.
 */
export function movedToDay(given: JobberVisitSchedule, day: string, start?: string | null): JobberVisitSchedule | null {
  const schedule = onADay(given);
  const length = Math.max(daysBetween(schedule.startDate, schedule.endDate), 0);
  const onDay = schedule.startDate === day ? schedule : { ...schedule, startDate: day, endDate: shiftDay(day, length) };
  const next = (start === undefined ? null : movedSchedule(onDay, start)) ?? onDay;
  return next === given ? null : next;
}

/**
 * A visit dropped on a day or an hour is on a day: "Schedule later"
 * (2026-12-21) does not ride along with the days it was beside. The same
 * schedule back when it was not ticked.
 */
function onADay(schedule: JobberVisitSchedule): JobberVisitSchedule {
  if (!schedule.later) return schedule;
  const dated = { ...schedule };
  delete dated.later;
  return dated;
}

/**
 * A card dragged up or down a person's Anytime list (the office, 2026-12-04:
 * "when dragging the cards in calendar for route optimiziation, the map should
 * also change ... it follow the order of the card"). The list is the order the
 * day is driven in, and the map's arrows are drawn from it, so a new order is
 * a new route on the map.
 */

/** A card in a person's Anytime list, as far as its place goes. */
export interface AnytimeCard {
  key: string;
  /** Null for a card that has no place to give: a task, an event, a visit only here. */
  jobberVisitId: string | null;
  /** Its place now -- Jobber's, or where the office last dragged it; null when it has none. */
  order: number | null;
}

/**
 * The places that change when the card `movedKey` is let go with `at` of the
 * list's other cards above it. `cards` is the list as shown, top first.
 *
 * Only the visits whose place changes are named: the places the list already
 * holds are handed out again in the new order, so a card dragged past k others
 * changes k + 1 visits and the rest of the day is left alone. Each one named is
 * a write here and, live, one request to Jobber. A list with a visit that has
 * no place yet, or two with the same one, is numbered afresh from 1.
 * Empty when nothing would change.
 */
export function reorderedVisits(
  cards: readonly AnytimeCard[],
  movedKey: string,
  at: number,
): { jobberVisitId: string; order: number }[] {
  const moved = cards.find((card) => card.key === movedKey);
  if (!moved?.jobberVisitId) return [];
  const others = cards.filter((card) => card.key !== movedKey);
  const spot = Math.min(Math.max(Math.trunc(at), 0), others.length);
  // Only visits Jobber has take a place, and each one once.
  const placed = (list: readonly AnytimeCard[]) => {
    const seen = new Set<string>();
    return list.filter((card): card is AnytimeCard & { jobberVisitId: string } => {
      if (!card.jobberVisitId || seen.has(card.jobberVisitId)) return false;
      seen.add(card.jobberVisitId);
      return true;
    });
  };
  const was = placed(cards);
  const next = placed([...others.slice(0, spot), moved, ...others.slice(spot)]);
  if (next.every((card, index) => card.jobberVisitId === was[index]?.jobberVisitId)) return [];
  const held = was.flatMap((card) => (card.order === null ? [] : [card.order]));
  const reusable = held.length === was.length && new Set(held).size === held.length;
  const places = reusable ? [...held].sort((a, b) => a - b) : next.map((_, index) => index + 1);
  return next
    .map((card, index) => ({ jobberVisitId: card.jobberVisitId, order: places[index]!, had: card.order }))
    .filter((entry) => entry.order !== entry.had)
    .map(({ jobberVisitId, order }) => ({ jobberVisitId, order }));
}

/**
 * A day as it reads once those places are saved: what the calendar and the map
 * show from the moment the card is let go, before the server has answered.
 * The day itself is not changed.
 */
export function dayWithOrders<Day extends Pick<JobberDayComparison, 'rows' | 'otherWork'>>(
  day: Day,
  visits: readonly { jobberVisitId: string; order: number }[],
): Day {
  const places = new Map(visits.map((visit) => [visit.jobberVisitId, visit.order]));
  const placeOf = (jobberVisitId: string | null | undefined) => (jobberVisitId ? places.get(jobberVisitId) : undefined);
  return {
    ...day,
    rows: day.rows.map((row) => {
      const order = placeOf(row.jobberVisitId);
      return order === undefined || !row.jobber ? row : { ...row, jobber: { ...row.jobber, order } };
    }),
    otherWork: (day.otherWork ?? []).map((work) => {
      const order = placeOf(work.jobberVisitId);
      return order === undefined ? work : { ...work, order };
    }),
  };
}
