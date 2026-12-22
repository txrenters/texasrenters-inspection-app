import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';

import { BUSINESS_TIME_ZONE } from './clock';
import { calendarRows, dayColumns, peopleOf, visitStart } from './schedule-calendar';

/**
 * Find a time (the office, 2026-12-22, of what the Schedule still lacks beside
 * Jobber: "we are putting jobber experience to inspection app"): for a day,
 * when each technician is free for a visit of a given length.
 *
 * From the day the calendar already reads -- this app's own copy of who is on
 * what, and when. A visit with a clock time takes its hours; an Anytime visit
 * takes none, as on the calendar, and is counted beside the name so the office
 * sees how full the day is. Nothing asks Jobber or a map: no drive time is
 * worked out, so a free hour is free on the clock and not on the road.
 */

/** The office's working day, in minutes after Texas midnight: 8 AM to 5 PM. */
export const DAY_FROM = 8 * 60;
export const DAY_TO = 17 * 60;

/** A timed visit that says no end is taken as this long, as the calendar draws one. */
const ASSUMED_MINUTES = 60;

/** The lengths offered, in minutes. */
export const DURATIONS = [30, 60, 90, 120, 180, 240] as const;

/** A stretch of the day, in minutes after Texas midnight; `to` is not included. */
export interface Stretch {
  from: number;
  to: number;
}

export interface PersonAvailability {
  technicianId: string;
  name: string;
  /** How many Anytime visits they have that day: on the day, at no hour. */
  anytime: number;
  /** How many visits with a clock time. */
  timed: number;
  /** When they are free for the length asked, earliest first. */
  free: Stretch[];
}

const TEXAS_HM = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Minutes after Texas midnight of an instant. */
export function texasMinute(instant: string): number {
  const [hour, minute] = TEXAS_HM.format(new Date(instant)).split(':').map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

/** "9:30 AM" for 570. */
export function clockLabel(minute: number): string {
  const hour = Math.floor(minute / 60);
  const rest = String(minute % 60).padStart(2, '0');
  return `${hour % 12 === 0 ? 12 : hour % 12}:${rest} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** "09:30" for 570, as a time field and the server take it. */
export const clockValue = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** 570 for "09:30"; null for anything that is not a time. */
export function minuteOfValue(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute < 24 * 60 && Number(match[2]) < 60 ? minute : null;
}

/** The gaps between what is taken, inside the working day, that hold a visit of `minutes`. */
export function freeStretches(taken: readonly Stretch[], minutes: number, from = DAY_FROM, to = DAY_TO): Stretch[] {
  const sorted = [...taken].filter((one) => one.to > from && one.from < to).sort((a, b) => a.from - b.from);
  const free: Stretch[] = [];
  let at = from;
  for (const one of sorted) {
    if (one.from - at >= minutes) free.push({ from: at, to: one.from });
    at = Math.max(at, one.to);
  }
  if (to - at >= minutes) free.push({ from: at, to });
  return free;
}

/** The hours a row takes on the clock; null for an Anytime visit. */
function stretchOf(row: JobberDayRow): Stretch | null {
  const start = visitStart(row);
  if (!start) return null;
  const from = texasMinute(start);
  const end = row.here?.endAt ? texasMinute(row.here.endAt) : null;
  return { from, to: end !== null && end > from ? end : from + ASSUMED_MINUTES };
}

/**
 * Everybody with a column that day and when each is free for a visit of
 * `minutes`. `exceptKey` is the visit being placed: its own hours do not stand
 * in its way. A cancelled visit takes nothing.
 */
export function availability(day: JobberDayComparison | undefined, minutes: number, exceptKey: string | null): PersonAvailability[] {
  const rows = calendarRows(day).filter((row) => row.key !== exceptKey && row.status !== 'CANCELLED');
  return dayColumns(day).flatMap((column) => {
    if (!column.technicianId) return [];
    const theirs = rows.filter((row) => peopleOf(row).includes(column.technicianId));
    const taken = theirs.flatMap((row) => {
      const stretch = stretchOf(row);
      return stretch ? [stretch] : [];
    });
    return [
      {
        technicianId: column.technicianId,
        name: column.name,
        anytime: theirs.length - taken.length,
        timed: taken.length,
        free: freeStretches(taken, minutes),
      },
    ];
  });
}
