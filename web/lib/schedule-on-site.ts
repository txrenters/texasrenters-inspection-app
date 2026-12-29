import type { JobberDayRow } from '@texasrenters/shared';

import { businessTimeOfDay } from './clock';
import { formatDuration } from './format';
import { peopleOf } from './schedule-calendar';
import type { Timesheet, TimesheetVisit } from './timesheet-queries';

/**
 * When a technician was at a visit's property, for the Schedule (the office,
 * 2026-12-29: "bring it on calendar schedule also the location timer logic,
 * when technician visit the property").
 *
 * Nothing is worked out here. The location timer already reads each
 * technician's day into the timesheet, a row a property; this finds the row
 * behind a card -- the same technician, the same property, the same day -- and
 * puts it in words. A stay is the property's, so two visits there on one day
 * say the same stay, as the timesheet and a job's Labor do.
 */

/** A technician's stay at a property on the day, by `stayKey`. */
export type OnSiteIndex = ReadonlyMap<string, TimesheetVisit>;

const stayKey = (technicianId: string, buildingId: string) => `${technicianId}|${buildingId}`;

/** A day's timesheet, by who was where. Empty for a day not read, or an answer that is not a timesheet. */
export function onSiteIndex(timesheet: Pick<Timesheet, 'visits'> | null | undefined): OnSiteIndex {
  const index = new Map<string, TimesheetVisit>();
  const visits = timesheet?.visits;
  if (!Array.isArray(visits)) return index;
  for (const visit of visits) if (visit.buildingId) index.set(stayKey(visit.technicianId, visit.buildingId), visit);
  return index;
}

/** The stays behind a card: one for each person on the visit who was at its property, in the visit's order. */
export function onSiteOf(row: Pick<JobberDayRow, 'buildingId' | 'technicianId' | 'technicianIds'>, index: OnSiteIndex): TimesheetVisit[] {
  if (!row.buildingId || !index.size) return [];
  const stays: TimesheetVisit[] = [];
  for (const technicianId of peopleOf(row as JobberDayRow)) {
    const stay = technicianId ? index.get(stayKey(technicianId, row.buildingId)) : undefined;
    if (stay && !stays.includes(stay)) stays.push(stay);
  }
  return stays;
}

/**
 * How long after the last minute the timesheet has somebody inside they are
 * still called there. The timer reads today every five minutes and the page
 * asks every minute, so a stay that is still going ends a few minutes ago.
 */
export const STILL_THERE_WITHIN_MS = 10 * 60_000;

/** Whether the stay is still going: only ever today. */
export function stillThere(stay: Pick<TimesheetVisit, 'leftAt'>, today: boolean, now = Date.now()): boolean {
  const left = Date.parse(stay.leftAt);
  return today && Number.isFinite(left) && now - left <= STILL_THERE_WITHIN_MS;
}

/** "On site 9:14 AM – 10:02 AM", or "On site since 9:14 AM" while they are there. */
export function onSiteSpan(stay: Pick<TimesheetVisit, 'arrivedAt' | 'leftAt'>, today: boolean, now = Date.now()): string {
  const arrived = businessTimeOfDay(stay.arrivedAt) ?? '';
  if (stillThere(stay, today, now)) return `On site since ${arrived}`;
  return `On site ${arrived} – ${businessTimeOfDay(stay.leftAt) ?? ''}`;
}

/** The same with the time inside the circle: "On site 9:14 AM – 10:02 AM · 48 min". */
export function onSiteWords(stay: Pick<TimesheetVisit, 'arrivedAt' | 'leftAt' | 'onsiteSeconds'>, today: boolean, now = Date.now()): string {
  return `${onSiteSpan(stay, today, now)} · ${formatDuration(stay.onsiteSeconds)}`;
}
