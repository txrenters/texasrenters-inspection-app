import { haversineMeters } from '@texasrenters/shared';

import { NEARBY_MILES } from './technician-matching';
import { isFinishedServiceStatus } from './work-order-finished';

/**
 * Which day a work order should be done on, by the office's rules
 * (2026-12-01):
 *
 *   Emergency      the same day the work order is created.
 *   Not emergency  scheduled once it is 24 hours old, done within 4 business
 *                  days of being created, and put with the technician's other
 *                  work nearby ("prioritize based on clusters").
 *
 * Pure arithmetic on days and distances the app already holds: no AI is asked
 * and no map provider is called. It suggests; a person decides.
 *
 * Days are Texas days as `YYYY-MM-DD`. A business day is Monday to Friday;
 * public holidays are not known here and count as business days.
 */

const METERS_PER_MILE = 1609.344;
/** How long a job that is not an emergency has, in business days from the day it was created. */
export const SERVICE_BUSINESS_DAYS = 4;

export interface DayStop {
  buildingId: string;
  property: string;
  latitude: number;
  longitude: number;
}

export interface DaySuggestion {
  /** The day to do it. */
  date: string;
  /** The last day the rule allows: the day it was created for an emergency, 4 business days on otherwise. */
  dueBy: string;
  /** Today is already past `dueBy`. */
  overdue: boolean;
  /**
   * Why that day:
   *   EMERGENCY  the same day it was created (or today, once that has passed);
   *   CLUSTER    the technician already has work nearby that day;
   *   EARLIEST   the first day the rules allow, with nothing nearby to put it beside.
   */
  rule: 'EMERGENCY' | 'CLUSTER' | 'EARLIEST';
  /** The technician's stop it would go beside, and how far that is. */
  near: { buildingId: string; property: string; miles: number } | null;
}

const noon = (day: string) => new Date(`${day}T12:00:00.000Z`);
export const shiftDay = (day: string, days: number) => {
  const moved = noon(day);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
};
export const isBusinessDay = (day: string) => {
  const weekday = noon(day).getUTCDay();
  return weekday !== 0 && weekday !== 6;
};
/** The day itself when it is a business day, else the next one. */
export const businessDayOnOrAfter = (day: string) => {
  let moved = day;
  while (!isBusinessDay(moved)) moved = shiftDay(moved, 1);
  return moved;
};
/** `count` business days after `day`, not counting `day` itself. */
export function addBusinessDays(day: string, count: number): string {
  let moved = day;
  for (let left = count; left > 0; ) {
    moved = shiftDay(moved, 1);
    if (isBusinessDay(moved)) left -= 1;
  }
  return moved;
}

/** The technician's stop closest to a place on one day, in miles; null with no stops. */
function nearestOn(stops: readonly DayStop[] | undefined, place: { latitude: number; longitude: number }) {
  let best: { stop: DayStop; miles: number } | null = null;
  for (const stop of stops ?? []) {
    const miles = haversineMeters(stop, place) / METERS_PER_MILE;
    if (!best || miles < best.miles) best = { stop, miles };
  }
  return best;
}

export function suggestDay(input: {
  /** Today in Texas. */
  today: string;
  /** The Texas day the work order was created. */
  created: string;
  emergency: boolean;
  /** Where the work is; null when the property has no place, so nothing can be clustered. */
  place: { latitude: number; longitude: number } | null;
  /** The suggested technician's stops with a place, by day. Empty when nobody is suggested. */
  stopsByDay: ReadonlyMap<string, readonly DayStop[]>;
}): DaySuggestion {
  const { today, created, emergency, place, stopsByDay } = input;
  const beside = (date: string) => {
    const nearest = place ? nearestOn(stopsByDay.get(date), place) : null;
    return nearest && nearest.miles <= NEARBY_MILES
      ? { buildingId: nearest.stop.buildingId, property: nearest.stop.property, miles: Math.round(nearest.miles * 10) / 10 }
      : null;
  };

  if (emergency) {
    // The same day it was created, weekend or not; once that day has gone, today.
    const date = created > today ? created : today;
    return { date, dueBy: created, overdue: today > created, rule: 'EMERGENCY', near: beside(date) };
  }

  const dueBy = addBusinessDays(created, SERVICE_BUSINESS_DAYS);
  // Scheduled once it is 24 hours old: not before the day after it was created, and not in the past.
  const earliest = businessDayOnOrAfter(shiftDay(created, 1) > today ? shiftDay(created, 1) : today);
  if (earliest > dueBy) return { date: earliest, dueBy, overdue: true, rule: 'EARLIEST', near: beside(earliest) };

  // Of the days the rules allow, the one the technician is nearest on; the earlier of two as near.
  let best: { date: string; near: NonNullable<DaySuggestion['near']> } | null = null;
  for (let date = earliest; date <= dueBy; date = addBusinessDays(date, 1)) {
    const near = beside(date);
    if (near && (!best || near.miles < best.near.miles)) best = { date, near };
  }
  return best
    ? { date: best.date, dueBy, overdue: false, rule: 'CLUSTER', near: best.near }
    : { date: earliest, dueBy, overdue: false, rule: 'EARLIEST', near: null };
}

/**
 * Whether the visit is already done: the maintenance app says so, or Jobber's
 * job has nothing left to do.
 *
 * The maintenance app says so in either of two ways, and the status alone is
 * enough (the office, 2026-12-21, with work order 44808, "COMPLETED - VERIFIED
 * - WAITING ON BILL" there and still under AI suggestions here as an emergency
 * needing a person: "still on ai suggestions?"). Only the completed date was
 * read, and a work order verified and waiting on its bill has none. The status
 * is read by the rule the Work orders page already goes by
 * (`isFinishedServiceStatus`).
 */
export function alreadyDone(handoff: unknown, jobberCompleted: boolean): boolean {
  const order = (handoff as { work_order?: { completed_date?: unknown; service_status?: unknown } } | null)?.work_order;
  const completedOnRecord = typeof order?.completed_date === 'string' && order.completed_date.trim().length > 0;
  const finishedByStatus = typeof order?.service_status === 'string' && isFinishedServiceStatus(order.service_status);
  return completedOnRecord || finishedByStatus || jobberCompleted;
}
