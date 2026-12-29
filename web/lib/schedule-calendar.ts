import {
  isFinishedStatus,
  type JobberDayComparison,
  type JobberDayOtherWork,
  type JobberDayRow,
  type ScheduleDayItem,
} from '@texasrenters/shared';

import { BUSINESS_TIME_ZONE, shiftDay } from '@/lib/clock';

/**
 * The Schedule's calendar, laid out as Jobber's (components/schedule): a month,
 * a week from Sunday, or a day with a column per technician.
 *
 * Everything here is arithmetic on Texas days held as `YYYY-MM-DD` strings, and
 * on the day comparison the Schedule already reads (`GET …/jobber/day`), which
 * is built from what the Jobber sync stored and never calls Jobber.
 */

export type CalendarView = 'month' | 'week' | 'day' | 'list';

/** In Jobber's order. */
export const CALENDAR_VIEWS = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
  // Jobber's List (2026-12-22): the week's visits down the page.
  { value: 'list', label: 'List' },
] as const satisfies readonly { value: CalendarView; label: string }[];

export function parseCalendarView(value: string | undefined): CalendarView {
  return value === 'month' || value === 'day' || value === 'list' ? value : 'week';
}

/** A `YYYY-MM-DD` is a date, so it is read at noon UTC, which is that date everywhere. */
const noon = (date: string) => new Date(`${date}T12:00:00.000Z`);

/** Jobber's weeks start on Sunday ("Week of Sunday, November 1"), so these do. */
export function sundayOf(date: string): string {
  return shiftDay(date, -noon(date).getUTCDay());
}

export function weekOf(date: string): string[] {
  const sunday = sundayOf(date);
  return Array.from({ length: 7 }, (_, index) => shiftDay(sunday, index));
}

/** The month's own days, and the whole weeks that show them, Sunday to Saturday. */
export function monthOf(date: string): { days: string[]; grid: string[] } {
  const first = `${date.slice(0, 7)}-01`;
  const days: string[] = [];
  for (let day = first; day.slice(0, 7) === first.slice(0, 7); day = shiftDay(day, 1)) days.push(day);
  const start = sundayOf(first);
  const last = days.at(-1)!;
  const end = shiftDay(last, 6 - noon(last).getUTCDay());
  const grid: string[] = [];
  for (let day = start; day <= end; day = shiftDay(day, 1)) grid.push(day);
  return { days, grid };
}

/** The days whose visits the view shows: never the grey days of the months either side. */
export function daysToRead(view: CalendarView, anchor: string): string[] {
  if (view === 'day') return [anchor];
  // The List reads a week, as the Week view does: the same seven requests, and no more.
  if (view === 'week' || view === 'list') return weekOf(anchor);
  return monthOf(anchor).days;
}

/** The arrows: a day, a week, or a month at a time (the 31st becomes the 30th, not the 1st). */
export function stepAnchor(view: CalendarView, anchor: string, direction: -1 | 1): string {
  if (view === 'day') return shiftDay(anchor, direction);
  if (view === 'week' || view === 'list') return shiftDay(anchor, direction * 7);
  const [year, month, day] = anchor.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + direction, 1, 12));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

const MONTH_TITLE = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "November 2026": Jobber's title over every view. */
export const monthTitle = (date: string) => MONTH_TITLE.format(noon(date));

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
export const weekdayOf = (date: string) => WEEKDAY.format(noon(date));
export const dayOfMonth = (date: string) => Number(date.slice(8, 10));

/** When a visit starts: our time if we set one, else Jobber's. Null is Jobber's "Anytime". */
export function visitStart(row: JobberDayRow): string | null {
  return row.here?.startAt ?? row.jobber?.startAt ?? null;
}

const TEXAS_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIME_ZONE,
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

/** Minutes after midnight, in Texas, wherever the reader is (the office reads from Manila). */
export function texasMinutes(value: string | Date): number {
  const parts = TEXAS_CLOCK.formatToParts(typeof value === 'string' ? new Date(value) : value);
  const read = (type: 'hour' | 'minute') => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return (read('hour') % 24) * 60 + read('minute');
}

/**
 * The hours the time grid draws: the working day, widened to take in any visit
 * outside it. Null when nothing has a time, and the grid is left out rather
 * than drawn empty -- most of the office's visits are "Anytime", as they are in
 * Jobber.
 */
export function hourWindow(minutes: readonly number[]): { from: number; to: number } | null {
  if (!minutes.length) return null;
  const earliest = Math.min(...minutes);
  const latest = Math.max(...minutes);
  return {
    from: Math.max(0, Math.min(8, Math.floor(earliest / 60))),
    to: Math.min(24, Math.max(17, Math.floor(latest / 60) + 1)),
  };
}

/**
 * How much of the hours a timed card covers: its two lines of words are 36px,
 * which is 45 minutes of the grid. A card has no end on the calendar, so this
 * is what "at the same time" means when two are laid out.
 */
export const TIMED_CARD_MINUTES = 45;

/**
 * Timed visits in one column, side by side wherever they would cover each
 * other (2026-12-07). They were drawn full width, each 10px further in than
 * the one before, so of three at 9:00, 9:15 and 9:30 only the last could be
 * read or clicked.
 *
 * Given each visit's start in minutes, in any order, gives each its lane and
 * how many lanes its group has -- a group being a run of visits each covering
 * the next. A visit takes the first lane that is free again by the time it
 * starts, so a group is never wider than the most that overlap at once.
 */
export function timedLanes(
  starts: readonly number[],
  minutes: number = TIMED_CARD_MINUTES,
): { lane: number; lanes: number }[] {
  const placed: { lane: number; lanes: number }[] = starts.map(() => ({ lane: 0, lanes: 1 }));
  const byStart = starts.map((start, index) => ({ start, index })).sort((a, b) => a.start - b.start || a.index - b.index);
  let group: number[] = [];
  /** When each lane of the group is free again. */
  let free: number[] = [];
  let groupEnds = -Infinity;
  const close = () => {
    for (const index of group) placed[index]!.lanes = free.length;
    group = [];
    free = [];
  };
  for (const { start, index } of byStart) {
    if (start >= groupEnds) close();
    let lane = free.findIndex((at) => at <= start);
    if (lane < 0) lane = free.length;
    free[lane] = start + minutes;
    groupEnds = Math.max(groupEnds, start + minutes);
    placed[index]!.lane = lane;
    group.push(index);
  }
  close();
  return placed;
}

/**
 * Where a visit stands, as the Status filter offers it. "Only in Jobber" is a
 * visit named as an inspection in Jobber that has no inspection here.
 */
export type VisitStatusGroup = 'upcoming' | 'active' | 'done' | 'cancelled' | 'jobber' | 'work';

export const STATUS_GROUPS = [
  { value: 'upcoming', label: 'To do' },
  { value: 'active', label: 'In progress' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'jobber', label: 'Only in Jobber' },
  { value: 'work', label: 'Jobber work' },
] as const satisfies readonly { value: VisitStatusGroup; label: string }[];

export function statusGroup(row: JobberDayRow): VisitStatusGroup {
  // A task or an event of the office's own: to do until it is ticked.
  if (row.item) return row.item.completed ? 'done' : 'upcoming';
  if (row.jobberWork) return 'work';
  if (!row.inspectionId) return 'jobber';
  if (row.status === 'CANCELLED') return 'cancelled';
  if (row.status === 'IN_PROGRESS') return 'active';
  if (isFinishedStatus(row.status)) return 'done';
  return 'upcoming';
}

/** The filter key for "nobody is on it", which has no technician id. */
export const NOBODY = 'nobody';
export const technicianKey = (technicianId: string | null) => technicianId ?? NOBODY;
/** A visit with no known type, so the Type filter can still hide it. */
export const UNKNOWN_TYPE = 'UNKNOWN';
/** The office's own tasks and events, as one entry in the Type filter (2026-12-01). */
export const ITEM_TYPE = 'TASK_OR_EVENT';
/** What the Type filter files a row under. */
export const typeKeyOf = (row: JobberDayRow) => (row.item ? ITEM_TYPE : (row.inspectionType ?? UNKNOWN_TYPE));

/** What each filter hides, so a new technician or type shows until somebody unticks it. */
export interface CalendarFilters {
  types: ReadonlySet<string>;
  technicians: ReadonlySet<string>;
  statuses: ReadonlySet<string>;
}

export const NO_FILTERS: CalendarFilters = { types: new Set(), technicians: new Set(), statuses: new Set() };

/**
 * Everyone on a visit (2026-11-25): a visit Jobber has two people on is in
 * both their columns, as on Jobber's calendar. A day read before the list
 * existed, or a visit with nobody, falls back to the row's one person.
 */
export function peopleOf(row: JobberDayRow): (string | null)[] {
  return row.technicianIds?.length ? row.technicianIds : [row.technicianId];
}

export function isShown(row: JobberDayRow, hidden: CalendarFilters): boolean {
  return (
    !hidden.types.has(typeKeyOf(row)) &&
    // Shown while anyone on it is shown.
    peopleOf(row).some((id) => !hidden.technicians.has(technicianKey(id))) &&
    !hidden.statuses.has(statusGroup(row))
  );
}

/** What "N visits" counts: the work still on the day, so not a cancelled visit. */
export const counts = (row: JobberDayRow) => row.status !== 'CANCELLED';

export interface DayColumn {
  technicianId: string | null;
  name: string;
}

/**
 * The Day view's columns, as Jobber's: "Unassigned" first, always, then every
 * technician by name -- with something on the day or not (2026-12-02), so a
 * person with an empty day can be seen and given work.
 */
export function dayColumns(day: JobberDayComparison | undefined): DayColumn[] {
  const people = new Map<string, string>();
  for (const person of day?.technicians ?? []) if (person.technicianId) people.set(person.technicianId, person.name);
  // Somebody with only Jobber work that day still gets their column (2026-11-25).
  for (const work of day?.otherWork ?? [])
    for (const id of work.technicianIds ?? (work.technicianId ? [work.technicianId] : []))
      if (!people.has(id)) people.set(id, work.technician ?? 'Technician');
  for (const person of day?.team ?? []) if (!people.has(person.technicianId)) people.set(person.technicianId, person.name);
  // And somebody whose only work that day is a task the office gave them (2026-12-01).
  for (const item of day?.items ?? [])
    for (const member of item.team) if (!people.has(member.technicianId)) people.set(member.technicianId, member.name);
  const columns = [...people].map(([technicianId, name]) => ({ technicianId, name }));
  return [{ technicianId: null, name: 'Unassigned' }, ...columns.sort((a, b) => a.name.localeCompare(b.name))];
}

/** Jobber work that is not an inspection, as a calendar card: read-only, Jobber's own words. */
function workRow(work: JobberDayOtherWork): JobberDayRow {
  return {
    key: `work:${work.jobberVisitId}`,
    inspectionId: null,
    jobberVisitId: work.jobberVisitId,
    property: work.property,
    buildingId: work.buildingId ?? null,
    inspectionType: null,
    status: null,
    technicianId: work.technicianId ?? null,
    technicianIds: work.technicianIds ?? [],
    here: null,
    jobber: {
      startAt: work.startAt,
      technician: work.technician,
      title: work.title,
      completed: Boolean(work.completed),
      jobNumber: work.jobNumber ?? null,
      jobId: work.jobId ?? null,
      clientId: work.clientId ?? null,
      details: work.details ?? null,
      address: work.address ?? null,
      order: work.order ?? null,
    },
    // Nothing to compare: it is Jobber's own work, with no inspection here to differ from.
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: work.reason,
    jobberWork: true,
    change: work.change ?? null,
  };
}

/**
 * Everything on a day's calendar (2026-11-25): its inspections, and every
 * other visit Jobber has that day -- work orders, key pickups -- so the
 * calendar holds what Jobber's does. Both come from what the sync stored; no
 * Jobber call is made to draw them.
 */
/**
 * A task or an event the office made on the Schedule, as a calendar card
 * (2026-12-01). A task is in the column of everyone it is for, Unassigned for
 * nobody; an event is for everyone, so it is in every person's column.
 */
function itemRow(item: ScheduleDayItem, everyone: readonly string[]): JobberDayRow {
  const people = item.kind === 'EVENT' ? [...everyone] : item.team.map((member) => member.technicianId);
  return {
    key: `item:${item.id}`,
    inspectionId: null,
    jobberVisitId: null,
    property: item.title,
    // Where a task is, when the office gave it an address that is a property here: it is a stop of the
    // day like any other (the office, 2026-12-23, with a task first in a column and the map's arrow
    // starting at the card under it). An event is everybody's and is nowhere.
    buildingId: item.kind === 'EVENT' ? null : (item.buildingId ?? null),
    inspectionType: null,
    status: null,
    technicianId: people[0] ?? null,
    technicianIds: people,
    // Its place among its person's Anytime cards, where the office dragged it to (2026-12-23).
    here: { startAt: item.startAt, technician: item.team.map((member) => member.name).join(', ') || null, order: item.routeOrder ?? null },
    jobber: null,
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: null,
    item,
  };
}

/**
 * What the Schedule's map is given of a day: every visit, and a task that has a place. A task or an event
 * with none is not one the map says is missing a place -- it was never going to have one.
 */
export const onTheMap = (row: JobberDayRow) => !row.item || Boolean(row.buildingId) || Boolean(taskPlaceOf(row));

/**
 * Where a task is when its address is no property here (2026-12-29): one of Jobber's tasks at a supply
 * store, placed by the sync. Null for a visit, for a task at a property -- which is pinned as the property
 * -- and for one with no place.
 */
export function taskPlaceOf(row: JobberDayRow): { id: string; latitude: number; longitude: number } | null {
  const place = row.item && !row.buildingId ? row.item.place : null;
  return place ? { id: `task-place:${row.item!.id}`, latitude: place.latitude, longitude: place.longitude } : null;
}

export function calendarRows(day: JobberDayComparison | undefined): JobberDayRow[] {
  if (!day) return [];
  const items = day.items ?? [];
  // Everyone with a column that day, for an event: read only when there is one.
  const everyone = items.some((item) => item.kind === 'EVENT')
    ? dayColumns(day).flatMap((column) => (column.technicianId ? [column.technicianId] : []))
    : [];
  return [
    ...day.rows.filter(readyForCalendar),
    ...(day.otherWork ?? []).map(workRow),
    ...items.map((item) => itemRow(item, everyone)),
  ];
}

/**
 * A work order not approved yet stays off the calendar (the office,
 * 2026-11-26: "the calendar, that is where we pass the work orders that ...
 * ready to get automated"). It waits on the Work orders page, tagged, until
 * the approval comes; everything else is on the calendar as before.
 *
 * Unless somebody is on it (2026-12-16: a card is dragged onto the calendar
 * "doesnt matter if approve or not"): one a person put a technician on is in
 * that technician's column, still tagged "Not approved", or it would vanish
 * the moment it was dropped.
 */
export const readyForCalendar = (row: JobberDayRow) => !row.workOrder || row.workOrder.approved || Boolean(row.technicianId);

/**
 * What a visit is called on the calendar (2026-11-25: "the name of the
 * calendar ... the same exactly as in jobber"): Jobber's own title for the
 * visit, word for word; for a visit only this app has, the title the office
 * gave it in Edit visit (2026-12-22); the property when there is neither.
 */
export const visitName = (row: JobberDayRow) => row.jobber?.title ?? (row.here?.title?.trim() || row.property);

/**
 * A day's visits in reading order: timed ones by the clock, then Anytime in
 * the order the office dragged them into in Jobber (2026-11-25: Jobber's
 * calendar lists them by it, the order they are driven), then by name for
 * any Jobber gave no place. `groupOf` keeps a column's people together
 * (Week, Month), each person's visits in that order.
 */
export function sortVisits(
  rows: readonly JobberDayRow[],
  nameOf: (row: JobberDayRow) => string,
  groupOf?: (row: JobberDayRow) => string,
): JobberDayRow[] {
  return [...rows].sort((a, b) => {
    const at = visitStart(a);
    const bt = visitStart(b);
    if (at && bt && at !== bt) return at.localeCompare(bt);
    if (at && !bt) return -1;
    if (!at && bt) return 1;
    const group = groupOf ? groupOf(a).localeCompare(groupOf(b)) : 0;
    if (group) return group;
    // The order "Optimize route" saved comes first (2026-12-22): a visit in it is before one that is not,
    // and two in it are in its order. Then Jobber's dragged order, as before.
    const as = a.here?.order ?? null;
    const bs = b.here?.order ?? null;
    if (as !== null && bs !== null && as !== bs) return as - bs;
    if (as !== null && bs === null) return -1;
    if (as === null && bs !== null) return 1;
    const ao = a.jobber?.order ?? null;
    const bo = b.jobber?.order ?? null;
    if (ao !== null && bo !== null && ao !== bo) return ao - bo;
    if (ao !== null && bo === null) return -1;
    if (ao === null && bo !== null) return 1;
    return nameOf(a).localeCompare(nameOf(b)) || a.property.localeCompare(b.property);
  });
}

/**
 * One card a job (2026-11-20): a job's inspections on the same day and with
 * the same technician are one visit to the office, drawn once, by the job's
 * lead -- its first kind -- or else the first of them. Rows with no job, or
 * with one alone on the day, pass through as they are. The order is kept.
 */
export function oneCardPerJob(rows: readonly JobberDayRow[]): JobberDayRow[] {
  const chosen = new Map<string, JobberDayRow>();
  const keyOf = (row: JobberDayRow) => (row.job ? `${row.job.id}|${technicianKey(row.technicianId)}` : null);
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const held = chosen.get(key);
    if (!held || (held.inspectionType !== row.job!.kinds[0] && row.inspectionType === row.job!.kinds[0])) chosen.set(key, row);
  }
  return rows.filter((row) => {
    const key = keyOf(row);
    return !key || chosen.get(key) === row;
  });
}
