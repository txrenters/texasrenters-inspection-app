/**
 * Quarter arithmetic, and the rule that decides who gets inspected first.
 *
 * Pure and dependency-free on purpose. The ordering below is the single thing
 * a tenant actually experiences about this feature — it decides whether their
 * visit lands in October or December — and it needs to be testable without a
 * database, a clock, or a Propertyware report.
 *
 * Everything here works in UTC. `Inspection.scheduledAt` is a `DATE` column and
 * a quarter boundary is a calendar fact, so a local-time reading would move
 * both by a day for anyone east of Greenwich — and the office is often in
 * Manila, thirteen hours ahead.
 */

export type QuarterNumber = 1 | 2 | 3 | 4;

export interface Quarter {
  year: number;
  quarter: QuarterNumber;
}

/** How far ahead of a quarter the plan is built. */
export const DEFAULT_PLANNING_LEAD_DAYS = 14;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function quarterOf(date: Date): Quarter {
  return {
    year: date.getUTCFullYear(),
    quarter: ((Math.floor(date.getUTCMonth() / 3) + 1) as QuarterNumber),
  };
}

/** Midnight UTC on the quarter's first day. */
export function quarterStart({ year, quarter }: Quarter): Date {
  return new Date(Date.UTC(year, (quarter - 1) * 3, 1));
}

/**
 * The first instant of the following quarter.
 *
 * Exclusive, so the last day of the quarter is included whole rather than cut
 * off at midnight — the same convention `jobber-backfill-window.mjs` uses.
 */
export function quarterEnd(quarter: Quarter): Date {
  return quarterStart(nextQuarter(quarter));
}

export function nextQuarter({ year, quarter }: Quarter): Quarter {
  return quarter === 4 ? { year: year + 1, quarter: 1 } : { year, quarter: (quarter + 1) as QuarterNumber };
}

export function previousQuarter({ year, quarter }: Quarter): Quarter {
  return quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: (quarter - 1) as QuarterNumber };
}

/** `Q4 2026`. The form the office already writes in Jobber visit titles. */
export function quarterLabel({ year, quarter }: Quarter): string {
  return `Q${quarter} ${year}`;
}

export function sameQuarter(a: Quarter, b: Quarter): boolean {
  return a.year === b.year && a.quarter === b.quarter;
}

/** The day planning for a quarter should begin. */
export function planningOpensOn(quarter: Quarter, leadDays = DEFAULT_PLANNING_LEAD_DAYS): Date {
  return new Date(quarterStart(quarter).getTime() - leadDays * MS_PER_DAY);
}

/**
 * The quarter a plan should exist for today, or null.
 *
 * A window, not a single date, and that is the whole point. A cron that fired
 * only on the exact day fourteen days out would skip the quarter entirely if
 * the container happened to be restarting that morning, and nothing would
 * report it — the next anybody would hear is that no inspections were booked.
 *
 * Because generation upserts on `(organization, year, quarter)` and the
 * ordering is deterministic, running every day inside the window is harmless
 * and self-healing: the first run creates the draft and later ones re-derive
 * the same one, leaving any coordinator's edits alone.
 */
export function quarterDueForPlanning(
  today: Date,
  leadDays = DEFAULT_PLANNING_LEAD_DAYS,
): Quarter | null {
  const upcoming = nextQuarter(quarterOf(today));
  return today >= planningOpensOn(upcoming, leadDays) && today < quarterStart(upcoming)
    ? upcoming
    : null;
}

const MONDAY = 1;
const THURSDAY = 4;

const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

/** A fixed-date holiday as it is observed: a Saturday one on the Friday before, a Sunday one on the Monday after. */
function observed(time: number): number {
  const weekday = new Date(time).getUTCDay();
  return weekday === 6 ? time - MS_PER_DAY : weekday === 0 ? time + MS_PER_DAY : time;
}

/** The `nth` `weekday` of a month (`month` counted from 0), where -1 is the last. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): number {
  if (nth === -1) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    return last.getTime() - ((last.getUTCDay() - weekday + 7) % 7) * MS_PER_DAY;
  }
  const first = new Date(Date.UTC(year, month, 1));
  return first.getTime() + (((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7) * MS_PER_DAY;
}

/**
 * The US federal holidays as they are observed, `YYYY-MM-DD`, for the days that
 * fall in `year`.
 *
 * The office's calendar, as it stated it on 2026-09-16: the office and its
 * technicians work weekdays, and not weekends or US holidays. Each holiday is
 * moved as the federal calendar moves it -- so New Year's Day 2028, a Saturday,
 * is observed on Friday 31 December 2027, and is listed under 2027.
 */
export function usFederalHolidays(year: number): string[] {
  return federalHolidays(year).map((holiday) => holiday.date);
}

/** A day off and what it is. */
export interface Holiday {
  /** `YYYY-MM-DD`. */
  date: string;
  name: string;
}

/** The federal holidays of a year with their names, in date order. */
function federalHolidays(year: number): Holiday[] {
  const days: [number, string][] = [
    [observed(Date.UTC(year, 0, 1)), 'New Year’s Day'],
    [nthWeekday(year, 0, MONDAY, 3), 'Martin Luther King Jr. Day'],
    [nthWeekday(year, 1, MONDAY, 3), 'Presidents’ Day'],
    [nthWeekday(year, 4, MONDAY, -1), 'Memorial Day'],
    [observed(Date.UTC(year, 5, 19)), 'Juneteenth'],
    [observed(Date.UTC(year, 6, 4)), 'Independence Day'],
    [nthWeekday(year, 8, MONDAY, 1), 'Labor Day'],
    [nthWeekday(year, 9, MONDAY, 2), 'Columbus Day'],
    [observed(Date.UTC(year, 10, 11)), 'Veterans Day'],
    [nthWeekday(year, 10, THURSDAY, 4), 'Thanksgiving Day'],
    [observed(Date.UTC(year, 11, 25)), 'Christmas Day'],
    // The next year's, when a Saturday puts it on 31 December.
    [observed(Date.UTC(year + 1, 0, 1)), 'New Year’s Day'],
  ];
  return days
    .map(([time, name]) => ({ date: isoDate(time), name }))
    .filter(({ date }) => date.startsWith(`${year}-`))
    .sort((one, other) => one.date.localeCompare(other.date));
}

/**
 * The days off a benefit-package plan keeps in a year: the federal holidays,
 * and New Year's Eve (the office, 2026-12-24: "schedule still book the 31th").
 *
 * New Year's Eve is not a federal holiday, so it is the plan's own day off and
 * not in `usFederalHolidays`: that list also says when phones share their
 * location and which days a move-in or move-out can be booked, and the office
 * asked for neither to change.
 */
export function planHolidays(year: number): Holiday[] {
  const federal = federalHolidays(year);
  const eve = `${year}-12-31`;
  return federal.some((holiday) => holiday.date === eve) ? federal : [...federal, { date: eve, name: 'New Year’s Eve' }];
}

/** What a day off is ("New Year’s Eve"), or null for a day a plan works. */
export function holidayName(date: string): string | null {
  return planHolidays(Number(date.slice(0, 4))).find((holiday) => holiday.date === date)?.name ?? null;
}

/** The quarter's first day, `YYYY-MM-DD`. */
export const quarterFirstDay = (quarter: Quarter) => isoDate(quarterStart(quarter).getTime());

/** Which month of its quarter a day is in: 1 for January, April, July and October, and so on. */
export const monthOfQuarter = (date: string) => ((Number(date.slice(5, 7)) - 1) % 3) + 1;

/**
 * Which month of a quarter a day of its plan is in: by the calendar inside the
 * quarter, the first for a day before it -- a plan may start early
 * (`planStartRange`) -- and the last for one after it. Without the quarter, by
 * the calendar alone.
 */
export function monthOfPlan(date: string, quarter?: Quarter): number {
  if (quarter) {
    if (date < quarterFirstDay(quarter)) return 1;
    if (date >= isoDate(quarterEnd(quarter).getTime())) return 3;
  }
  return monthOfQuarter(date);
}

/**
 * The early and late starts the build dialog offers at a click: fifteen days
 * either side of the quarter's first (the office, 2026-09-19: "there's a +-15
 * days rule ... for the q4 we can start as early as september"). A shortcut and
 * not a limit since 2026-12-19 -- see `planStartRange`.
 */
export const PLAN_START_LEEWAY_DAYS = 15;

/**
 * The days a quarter's plan may start on, `YYYY-MM-DD`: any from the first of
 * the quarter before it to its own last (the office, 2026-12-19: "we should
 * have a full control to the date ... we wanted to move the date start, it
 * should have no problem").
 *
 * It was fifteen days either side of the quarter's first. What is left is what
 * keeps a typed year or month from building a quarter nobody meant: a plan that
 * starts before the quarter before it, or after its own has ended, has no days
 * of its own to be on.
 */
export function planStartRange(quarter: Quarter): { earliest: string; latest: string } {
  return {
    earliest: quarterFirstDay(previousQuarter(quarter)),
    latest: isoDate(quarterEnd(quarter).getTime() - MS_PER_DAY),
  };
}

/**
 * The weekdays a plan loses, `YYYY-MM-DD` in order: its days off (`planHolidays`)
 * and any other day the office names as closed, from the plan's first day --
 * the quarter's, unless the plan starts on some other (`startsOn`) -- to the
 * quarter's last. A named day on a weekend or outside that loses nothing, so it
 * is not listed.
 */
export function closedDaysOfQuarter(
  quarter: Quarter,
  closedDays: readonly string[] = [],
  startsOn?: string | null,
): string[] {
  const start = startsOn ?? quarterFirstDay(quarter);
  const end = isoDate(quarterEnd(quarter).getTime());
  // A plan for January can start in December: that year's holidays count too.
  const years = [...new Set([Number(start.slice(0, 4)), quarter.year])];
  return [...new Set([...years.flatMap(planHolidays).map((holiday) => holiday.date), ...closedDays])]
    .filter((date) => {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      return date >= start && date < end && weekday !== 0 && weekday !== 6;
    })
    .sort();
}

/**
 * The days of a quarter somebody could actually be sent out on.
 *
 * Weekdays, less the US federal holidays and any other day the office names as
 * closed (`closedDaysOfQuarter`), from the plan's first day to the quarter's
 * last. Nobody has to type the holidays in.
 *
 * Returned as `YYYY-MM-DD` strings, which is what `Inspection.scheduledAt`
 * stores and what the console reads back — a `Date` here would invite a
 * timezone to creep into a calendar fact.
 */
export function workingDaysOfQuarter(
  quarter: Quarter,
  closedDays: readonly string[] = [],
  startsOn?: string | null,
): string[] {
  const closed = new Set(closedDaysOfQuarter(quarter, closedDays, startsOn));
  const days: string[] = [];
  const end = quarterEnd(quarter);

  for (
    let cursor = startsOn ? new Date(`${startsOn}T00:00:00.000Z`) : quarterStart(quarter);
    cursor < end;
    cursor = new Date(cursor.getTime() + MS_PER_DAY)
  ) {
    const weekday = cursor.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const date = cursor.toISOString().slice(0, 10);
    if (closed.has(date)) continue;
    days.push(date);
  }
  return days;
}

// ---------------------------------------------------------------- rotation

export interface RotationCandidate {
  /**
   * The tenancy's stable hash key, not its row id.
   *
   * `PropertywareTenant` rows are deactivated and recreated by the nightly
   * report sync, so a uuid does not survive between quarters. This does, and
   * matching on it is the only reason a rotation can carry forward at all.
   */
  tenantExternalId: string;
  zone: string | null;
  /** Normalised address. Used only to break a tie, never to rank. */
  addressKey: string | null;
}

/** One tenancy's position in an earlier quarter. */
export interface PriorRank {
  tenantExternalId: string;
  sequence: number;
  /**
   * Who took that visit, when known. Not part of the ordering -- the planner
   * prefers the same technician again when it lays the day out.
   */
  technicianId?: string | null;
  /**
   * The day of that visit, `YYYY-MM-DD`, when known. Not part of the ordering
   * either: this quarter's visit goes in the same month of its quarter.
   */
  visitedOn?: string | null;
  /**
   * The month of its own quarter that visit was in, 1 to 3, when known
   * (`monthOfPlan`). Kept beside the day because the day alone cannot say: a
   * plan may start before its quarter, so a visit on 25 September can be Q4's
   * first month as easily as Q3's last.
   */
  visitedMonth?: number | null;
}

export type OrderSource = 'PRIOR_QUARTER' | 'CARRIED_SKIP' | 'NEW_ENROLLMENT';

export interface RankedStop {
  tenantExternalId: string;
  /** 1-based and contiguous across the returned array. */
  sequence: number;
  /** The position carried forward, or null for a tenancy with no history. */
  previousSequence: number | null;
  /** The day of the visit that position came from, when known. */
  previousVisitOn: string | null;
  /** The month of its quarter that visit was in, 1 to 3, when known: this one's month. */
  previousVisitMonth: number | null;
  orderSource: OrderSource;
}

/**
 * How far back to look for a tenancy's last known position.
 *
 * Four quarters is a year. Beyond that the address has usually changed hands,
 * and carrying a stranger's slot forward is worse than treating the tenancy as
 * new.
 */
export const MAX_CARRY_BACK_QUARTERS = 4;

/**
 * Order this quarter's tenancies by the order they had last quarter.
 *
 * The office's rule, and it is a deliberate choice of *predictability* over
 * fairness: whoever was first in Q3 is first in Q4, so the gap between a
 * tenant's visits stays close to ninety days and the office can tell somebody
 * roughly when to expect the next one. The alternative — rotating, so the last
 * becomes first — spreads the "always inspected in October" burden around but
 * swings a given tenant's interval between roughly thirty and a hundred and
 * fifty days.
 *
 * @param candidates  this quarter's enrolled tenancies, in any order
 * @param priorQuarters  earlier quarters' orders, **newest first**
 */
export function carryForwardOrder(
  candidates: readonly RotationCandidate[],
  priorQuarters: readonly (readonly PriorRank[])[],
): RankedStop[] {
  const lookback = priorQuarters.slice(0, MAX_CARRY_BACK_QUARTERS);
  const ranks = lookback.map((quarter) => new Map(quarter.map((entry) => [entry.tenantExternalId, entry])));

  const placed = candidates.map((candidate) => {
    const depth = ranks.findIndex((quarter) => quarter.has(candidate.tenantExternalId));
    if (depth === -1)
      return {
        candidate,
        carried: null,
        visitedOn: null,
        visitedMonth: null,
        depth: Number.MAX_SAFE_INTEGER,
        source: 'NEW_ENROLLMENT' as const,
      };
    const prior = ranks[depth].get(candidate.tenantExternalId);
    return {
      candidate,
      carried: prior?.sequence ?? null,
      visitedOn: prior?.visitedOn ?? null,
      visitedMonth: prior?.visitedMonth ?? null,
      depth,
      // Depth 0 is last quarter. Anything deeper means the tenancy was skipped,
      // blocked or excluded in between, and it keeps its place rather than
      // being punished for what was usually a data problem.
      source: depth === 0 ? ('PRIOR_QUARTER' as const) : ('CARRIED_SKIP' as const),
    };
  });

  placed.sort((left, right) => {
    // Everyone with a history comes before everyone without one, so a new
    // enrolment joins the back of the queue rather than displacing a tenant
    // who has been waiting their turn since the programme started.
    const leftNew = left.carried === null;
    const rightNew = right.carried === null;
    if (leftNew !== rightNew) return leftNew ? 1 : -1;

    if (!leftNew && !rightNew && left.carried !== right.carried)
      return (left.carried ?? 0) - (right.carried ?? 0);

    // Same carried position, reached from different depths. The deeper one
    // goes first, and the reason is the tenant rather than the data: a rank
    // carried from two quarters back belongs to somebody who was *missed* last
    // quarter, so they have waited about a hundred and eighty days where the
    // other has waited ninety. Resolving the tie toward the longer wait is what
    // stops a tenancy that keeps getting blocked from drifting further back
    // every time somebody fixes it.
    //
    // Note the two numbers are not quite on the same scale: when a tenancy
    // drops out, everyone below it shifts up a place, so last quarter's "2" and
    // the previous quarter's "2" are not the same slot. Nothing here can
    // reconcile that exactly, and this is the direction to be wrong in.
    if (left.depth !== right.depth) return right.depth - left.depth;

    return compareTieBreak(left.candidate, right.candidate);
  });

  // Densified to 1..N. A gap left by a tenancy that un-enrolled is not
  // something a coordinator can act on, and it would make every later
  // sequence drift further from its position each quarter.
  return placed.map((entry, index) => ({
    tenantExternalId: entry.candidate.tenantExternalId,
    sequence: index + 1,
    previousSequence: entry.carried,
    previousVisitOn: entry.visitedOn,
    previousVisitMonth: entry.visitedMonth,
    orderSource: entry.source,
  }));
}

/**
 * The last word in the ordering, and it must be total.
 *
 * Two tenancies that compare equal all the way down would be left in whatever
 * order the database returned them, which is not stable between runs — and an
 * unstable order makes the fortnightly regeneration reshuffle stops nobody
 * asked to move. `tenantExternalId` is unique, so ending on it guarantees a
 * total order.
 */
function compareTieBreak(left: RotationCandidate, right: RotationCandidate): number {
  // Zone first: it is the office's own geographic grouping, and it is already
  // written into the Jobber visit titles they read.
  const zone = (left.zone ?? '￿').localeCompare(right.zone ?? '￿');
  if (zone !== 0) return zone;

  const address = (left.addressKey ?? '￿').localeCompare(right.addressKey ?? '￿');
  if (address !== 0) return address;

  return left.tenantExternalId.localeCompare(right.tenantExternalId);
}
