/**
 * "Today" means today in Texas, wherever the reader or the server happens to be.
 *
 * The work is in Texas. The office is frequently in Manila, thirteen or fourteen
 * hours ahead, and the server keeps UTC — so three clocks disagree about which
 * day it is, and only one of them is the day a technician is driving around in.
 *
 * This was computed from UTC midnight, which is 6 or 7 p.m. Texas the *previous*
 * evening. So between roughly 6 p.m. and midnight a technician's "today" already
 * held tomorrow's work, and anything genuinely scheduled for that evening was
 * filed under the following day.
 */

/** Texas, in the only form `Intl` will accept. Handles CST/CDT on its own. */
export const BUSINESS_TIME_ZONE = 'America/Chicago';

/**
 * The calendar date in Texas right now, as `YYYY-MM-DD`.
 *
 * `en-CA` because its short date format *is* ISO 8601, which avoids parsing a
 * localised string back into parts.
 */
export function businessDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** A `YYYY-MM-DD` day as people say it: "November 19". For a refusal that names today in Texas. */
export function dayWords(day: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' }).format(new Date(`${day}T12:00:00.000Z`));
}

/**
 * The instants a Texas calendar day starts and ends, for a `scheduledAt` range.
 *
 * Derived by asking what UTC offset Texas is on *at that moment* rather than
 * assuming one: the state is on CST for part of the year and CDT for the rest,
 * and a hard-coded −6 puts every summer query an hour out. The two March and
 * November days when the offset changes are the ones that would otherwise be
 * silently wrong.
 */
export function businessDayBounds(now: Date = new Date()): { start: Date; end: Date } {
  const date = businessDate(now);

  /**
   * Midnight in Texas, as a UTC instant.
   *
   * Found by formatting a candidate instant *back* into Texas time and reading
   * the difference. One pass is enough: the offset at the candidate and the
   * offset at the answer differ only inside the one-hour discontinuity of a
   * daylight-saving change, and midnight is never inside it in this zone.
   */
  const naiveMidnight = new Date(`${date}T00:00:00.000Z`);
  const offsetMs = naiveMidnight.getTime() - zonedTime(naiveMidnight).getTime();
  const start = new Date(naiveMidnight.getTime() + offsetMs);

  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

/**
 * The day a `?date=` query asks for, as an instant inside that Texas day.
 *
 * The console sends `YYYY-MM-DD`, a calendar date in Texas. `new Date()` does
 * not read it that way: a date-only string parses as **UTC midnight**, which is
 * 6 or 7 p.m. in Texas the evening before, so `businessDayBounds` of it bounds
 * the day *before* the one asked for. The timeline did exactly that -- opened
 * on the 14th, it showed the 13th -- and the route would have too, the moment
 * it moved onto Texas days.
 *
 * Noon UTC falls on the same calendar date in Texas all year round (6 or 7
 * a.m.), so that is the instant a bare date becomes. Anything else parseable is
 * the instant it names; absent or unparseable is now, as these endpoints have
 * always treated it.
 */
export function businessDayFromQuery(value?: string, now: Date = new Date()): Date {
  if (!value) return now;
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00.000Z` : value);
  return Number.isNaN(parsed.getTime()) ? now : parsed;
}

/** Sunday to Saturday of the week a `YYYY-MM-DD` day is in. Calendar days, so no clock change moves one. */
export function businessWeekOf(day: string): string[] {
  const noon = new Date(`${day}T12:00:00.000Z`);
  return Array.from({ length: 7 }, (_, index) =>
    new Date(noon.getTime() + (index - noon.getUTCDay()) * 86_400_000).toISOString().slice(0, 10),
  );
}

/** "14:30:00": the wall-clock time an instant shows in Texas. */
export function businessClockTime(instant: Date): string {
  return zonedTime(instant).toISOString().slice(11, 19);
}

/**
 * The instant a Texas wall-clock time names on a Texas date.
 *
 * The same one-pass offset reading as `businessDayBounds`. A time inside the
 * hour a daylight-saving change skips has no instant of its own and lands an
 * hour out; nobody books a visit at 2:30 in the morning.
 */
export function businessInstant(date: string, time: string): Date {
  const naive = new Date(`${date}T${time}.000Z`);
  const offsetMs = naive.getTime() - zonedTime(naive).getTime();
  return new Date(naive.getTime() + offsetMs);
}

/**
 * A Jobber visit's clock-time window, moved to a new day at the same Texas times.
 *
 * Whole-day visits have no window and get none. A visit moved without its
 * window is sent to Jobber on the day the window still names, the old one, and
 * the next sync brings the inspection back to it.
 */
export function movedWindow(
  existing: { scheduledStartAt: Date | null; scheduledEndAt: Date | null },
  day: string,
): { scheduledStartAt?: Date; scheduledEndAt?: Date } {
  if (!existing.scheduledStartAt || !existing.scheduledEndAt) return {};
  return {
    scheduledStartAt: businessInstant(day, businessClockTime(existing.scheduledStartAt)),
    scheduledEndAt: businessInstant(day, businessClockTime(existing.scheduledEndAt)),
  };
}

/** The same instant, re-read as though the clock on the wall were UTC. */
function zonedTime(instant: Date): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  const at = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '00';

  // `hour` comes back as `24` at midnight under `hour12: false`, which is a
  // valid ISO hour for the *previous* day and would otherwise land a day out.
  const hour = at('hour') === '24' ? '00' : at('hour');
  return new Date(
    `${at('year')}-${at('month')}-${at('day')}T${hour}:${at('minute')}:${at('second')}.000Z`,
  );
}
