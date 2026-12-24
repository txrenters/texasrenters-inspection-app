/**
 * Laying a quarter's stops out over technician-days.
 *
 * Pure and dependency-free, like the rotation beside it, so the decisions here
 * can be argued with in a test rather than inferred from a plan somebody has
 * already published.
 *
 * ## The office's rules (2026-09-19)
 *
 * - **Days of nine, grouped for the least driving** (`minStopsPerDay`): "group
 *   the properties into 9 and make sure those grouping is the least drive time,
 *   that way we can still add more properties to the schedule". The visits are
 *   cut into groups of nine, each as tight as the properties allow (`groupsOf`),
 *   and a day is one group.
 * - **A tenth where the properties are on top of each other**
 *   (`maxStopsPerDay`, the office, 2026-09-20): "minimum of 9 vists maximum of
 *   10". Past its nine a day takes a tenth visit only while it is within five
 *   minutes' drive of the day (`closeMinutes`) -- so a day in one neighbourhood
 *   is ten and a day across a spread-out zone stays at nine. The office asked
 *   for twelve and fifteen earlier the same day and settled on ten, so the
 *   maximum is a plan's own setting and not a constant here.
 * - **No day starved while the day beside it is full** (`evenOut`,
 *   2026-09-20): "some are just 6, some are just 1 some 4, 2 etc. this clearly
 *   is not optimized". A group short of nine takes visits from fuller groups
 *   near it while they keep more than it does, so a neighbourhood of
 *   twenty-seven visits is three days of nine rather than ten, ten and seven.
 *   A day holds fewer than nine only where there is nothing within the longest
 *   drive allowed to fill it with.
 * - **Never more than twenty minutes between two properties**
 *   (`maxLegMinutes`): "I don't want to see a grouping that from one property to
 *   other property that will get more than 20mins of drive time". A property
 *   further than that from every visit left is not added to make up a nine, so
 *   a day holds fewer only where the properties are that far apart. The drive
 *   from the office is not a leg between properties and is not held to it.
 * - **The whole crew, every planned day, from the first** (2026-09-18), until
 *   every visit has a day: "all 3 should have schedules per day, it doesn't
 *   matter if they can finish all the TBP in a month". So the visits are done
 *   in the plan's first weeks, a group a day each.
 * - **The zones go round daily, from the outside in** (2026-10-03): "zone 1
 *   today, tomorrow should be zone 2 then zone 3 then zone 4 then back to zone
 *   1, and we schedule them from the furthest to the closest marking Houston
 *   the closest". Each crew member starts on their zone of the first day
 *   (`zoneTechnicians`) and moves one zone round the circle each planned day,
 *   past a zone with nothing left for them; within the zone, the group whose
 *   middle is furthest from downtown Houston (`DOWNTOWN_HOUSTON`) goes first.
 *   This replaced a zone of the week and last quarter's order.
 * - **A property within five minutes of a group joins it**, whatever zone it is
 *   in (`NEIGHBOUR_MINUTES`): "we will still follow the zoning but if there's a
 *   property that is near ... like 5 mins away then let's add it to the group
 *   also."
 * - **A zone too far for a day's drive is a trip** (`tripZones`): its groups go
 *   on back-to-back days of the crew member living nearest it, driven down once.
 * - **The quarter is finished as early as the crew can** (2026-09-20): "if a
 *   technician can finish the visits as early as possible that's good, if they
 *   can finish it in a month then that's good, we don't realy need to fill out
 *   all the month on each quarter". Every visit is laid out over every planned
 *   day at once, days are filled from the plan's first, and the quarter ends
 *   when the visits do. The month a property was visited in last quarter
 *   (`month`) no longer holds it back; with its place in last quarter's order,
 *   it now only settles a tie between two groups as far out. This replaced a
 *   month-by-month layout (2026-09-18) that left the end of each month a
 *   handful of visits, and days of one and two with it.
 * - **A visit with nowhere left to go joins the day that adds least driving**
 *   (`squeezeIn`, 2026-09-20): sooner a fuller day than a tenancy nobody
 *   visits. Only after everything else, and still never more than the
 *   longest drive allowed between two properties, or past the day's visits and
 *   its six hours.
 * - **Move-outs and move-ins are anchors** (`DayAnchor`): on a day a crew member
 *   has one, the day's visits are the ones nearest it, from any zone, and it is
 *   routed with them (2026-09-17: "we should be doing TBPs around those"). Each
 *   counts an hour on site and **takes the place of three visits**
 *   (`ANCHOR_VISITS`, 2026-09-18): six besides one, three besides two.
 */

import type { Quarter } from './quarter-plan.js';
import { haversineMeters, OFFICE } from './route-plan.js';
import { byZoneNumber } from './zone-rotation.js';

/** A stop that can be placed: it has a rotation position, a location and a length. */
export interface PlannableStop {
  stopId: string;
  /** 1-based rotation position, from `carryForwardOrder`. */
  sequence: number;
  latitude: number;
  longitude: number;
  /** How long the visit takes on site, in minutes. */
  onSiteMinutes: number;
  /** The kind of visit, which decides who is qualified to take it. */
  inspectionType: string;
  /** Who took this tenancy's visit last quarter. */
  previousTechnicianId?: string | null;
  /** The zone it is in, as a number. */
  zone?: string | null;
  /**
   * The month of the quarter its visit was in last quarter, 1 to 3. It orders
   * the visits -- last quarter's first month is taken up first -- and, since
   * 2026-09-20, no longer holds a visit back to that month of this quarter.
   * Absent: no visit last quarter, taken up with the second month's.
   */
  month?: number;
}

/** One working day, and who can be sent out on it. */
export interface PlannableDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Available that day -- expiry is evaluated per date. */
  technicianIds: string[];
  /**
   * Who is qualified for each kind of visit that day. A kind missing here is
   * open to everybody in `technicianIds`.
   */
  qualified?: Readonly<Record<string, readonly string[]>>;
  /**
   * Who has each zone that day, `zone -> technician`, by the calendar: the
   * plan's planned days counted round the circle. The first day a crew member
   * appears in a layout, it says which zone they start on; from then on they
   * move one zone a planned day themselves, past zones with nothing left (see
   * `layoutEveryDay`). Absent: days are not given out by zone.
   */
  zoneTechnicians?: Readonly<Record<string, string>>;
}

/**
 * Where "furthest" is measured from: downtown Houston, City Hall (the office,
 * 2026-10-03: "from the furthest to the closest marking Houston the closest").
 */
export const DOWNTOWN_HOUSTON: Readonly<{ latitude: number; longitude: number }> = {
  latitude: 29.7604,
  longitude: -95.3698,
};

/** How far a group's middle is from downtown Houston, in metres: further goes first. */
export function metresFromDowntown(path: readonly { latitude: number; longitude: number }[]): number {
  return path.length ? haversineMeters(middleOf(path), DOWNTOWN_HOUSTON) : 0;
}

export interface DayLimits {
  /** Time spent inspecting in one technician-day. */
  maxOnSiteMinutes: number;
  /**
   * The visits the planner puts on a day: nine (the office, 2026-09-19). Fewer
   * only where the properties are further apart than `maxLegMinutes`.
   */
  minStopsPerDay: number;
  /**
   * The most visits a day may hold: ten (the office, 2026-09-20, "minimum of 9
   * vists maximum of 10"). Past its nine a day only takes a visit within
   * `closeMinutes` of it.
   */
  maxStopsPerDay: number;
  /**
   * How near a visit has to be for a day to take its tenth, in minutes of
   * estimated drive: five (the office, 2026-09-20, "2-5 mins away").
   * Absent: `NEIGHBOUR_MINUTES`.
   */
  closeMinutes?: number;
  /**
   * The longest drive, by the estimate, between two of a day's properties:
   * twenty minutes (the office, 2026-09-19). Absent: `MAX_LEG_MINUTES`.
   */
  maxLegMinutes?: number;
}

/** The longest drive the office allows between two of a day's properties, in minutes (2026-09-19). */
export const MAX_LEG_MINUTES = 20;

/**
 * How near, by the estimated drive, a property has to be to a group's visits to
 * join them from another zone (the office, 2026-09-18), or to be the tenth on a
 * day of nine (2026-09-20): five minutes.
 */
export const NEIGHBOUR_MINUTES = 5;

export const DEFAULT_DAY_LIMITS: DayLimits = {
  maxOnSiteMinutes: 6 * 60,
  minStopsPerDay: 9,
  maxStopsPerDay: 10,
  maxLegMinutes: MAX_LEG_MINUTES,
  closeMinutes: NEIGHBOUR_MINUTES,
};

/**
 * The most stops one day can hold, whatever the office's own maximum says.
 *
 * Google's limit rather than the office's: a day is routed with one matrix of
 * every stop and the office against every other, and a matrix over 625 elements
 * is refused.
 */
export const MAX_STOPS_PER_DAY = 24;

export interface PlacedStop {
  stopId: string;
  date: string;
  technicianId: string;
  /** 1-based position within that technician's day. */
  position: number;
}

/** A day of a trip to a zone too far for a day's drive. */
export interface TripDay {
  zone: string;
  /** Which day of the trip: 1 is the day driven down. */
  day: number;
  /** How many days the trip is. */
  days: number;
}

export interface AssignedCrew {
  date: string;
  technicianId: string;
  /** In driving order. */
  stops: PlannableStop[];
  onSiteMinutes: number;
  /** Between the stops, first to last, estimated. */
  driveMinutes: number;
  /** The appointments the day is built around, when it is. `onSiteMinutes` includes theirs. */
  anchors?: DayAnchor[];
  /** Set on the days of a trip to a far zone. */
  trip?: TripDay;
  /** Which of the office's groups the day is (`presetGroups`), by its index there; absent for a day the planner grouped. */
  preset?: number;
  /** A Monday kept for rescheduled visits, holding what move-out days gave up (`rescheduleMondays`). */
  rescheduleMonday?: true;
}

/**
 * A fixed appointment a technician-day is built around: a move-out or move-in already booked.
 *
 * Not a stop to place -- it has its day and its technician already -- but a place
 * the day's visits gather round, and time on site. Routed with the visits
 * (`anchorAsStop`), and never placed or published: it is its own inspection.
 */
export interface DayAnchor {
  /** The anchoring inspection. */
  id: string;
  /** `YYYY-MM-DD`. */
  date: string;
  technicianId: string;
  latitude: number;
  longitude: number;
  onSiteMinutes: number;
  /** What it is: a move-out unless it says. */
  kind?: 'MOVE_OUT' | 'MOVE_IN';
}

/** Why no day was built around an anchor. */
export type AnchorSkipReason = 'NOT_A_PLANNED_DAY' | 'TECHNICIAN_NOT_WORKING' | 'DAY_TAKEN';

/**
 * How many benefit-package visits each move-out or move-in takes the place of
 * on its day: the hour it counts, in visits planned at twenty minutes (the
 * office, 2026-09-18).
 */
export const ANCHOR_VISITS = 3;

/**
 * The visits a day holds beside its move-outs and move-ins: `min` is the nine
 * the planner puts on it, and `max` the ten it may reach where the properties
 * are within five minutes of each other -- three fewer at each end for each
 * one, and never fewer than none.
 */
export function dayVisitRange(limits: DayLimits, anchors: number): { min: number; max: number } {
  const fewer = ANCHOR_VISITS * Math.max(0, anchors);
  return {
    min: Math.max(0, limits.minStopsPerDay - fewer),
    max: Math.max(0, Math.min(limits.maxStopsPerDay, MAX_STOPS_PER_DAY) - fewer),
  };
}

const ANCHOR_STOP_PREFIX = 'anchor:';

/** An anchor as a stop in its day's route, measured and ordered with the visits. */
export function anchorAsStop(anchor: DayAnchor): PlannableStop {
  return {
    stopId: `${ANCHOR_STOP_PREFIX}${anchor.id}`,
    sequence: 0,
    latitude: anchor.latitude,
    longitude: anchor.longitude,
    onSiteMinutes: anchor.onSiteMinutes,
    inspectionType: anchor.kind ?? 'MOVE_OUT',
    zone: null,
  };
}

/** The anchor's id when a route stop is one (`anchorAsStop`), and null for a visit. */
export function anchorIdOf(stop: Pick<PlannableStop, 'stopId'>): string | null {
  return stop.stopId.startsWith(ANCHOR_STOP_PREFIX) ? stop.stopId.slice(ANCHOR_STOP_PREFIX.length) : null;
}

export type UnplacedReason =
  | 'NO_WORKING_DAYS'
  | 'NO_QUALIFIED_TECHNICIAN'
  | 'NO_CAPACITY'
  | 'LONGER_THAN_A_DAY'
  /** A far zone's trip found no run of days in a row to go on. */
  | 'NO_TRIP_DAYS';

export interface QuarterAssignment {
  placed: PlacedStop[];
  crews: AssignedCrew[];
  unplaced: { stopId: string; reason: UnplacedReason }[];
  /** Anchors no day could be built around, and why. */
  skippedAnchors: { anchorId: string; reason: AnchorSkipReason }[];
  /** Demand against what the quarter could hold, for the capacity warning. */
  capacity: { stops: number; onSiteMinutes: number; availableMinutes: number };
}

interface Point {
  latitude: number;
  longitude: number;
}

/** Minutes between two places. */
export type DriveEstimate = (from: Point, to: Point) => number;

/** `date|technicianId`, the identity of a technician-day. */
export const crewKey = (date: string, technicianId: string) => `${date}|${technicianId}`;

/**
 * A drive guessed from the straight line.
 *
 * Three minutes to get going plus a minute and a half per straight-line
 * kilometre. The three minutes are parking, walking and pulling out again,
 * which is why a neighbour two streets away is not free.
 *
 * **This is now the answer, not only the ranking.** It used to lay the quarter
 * out and every day was then measured again on Google's traffic-aware roads.
 * The office asked for an average from the distance instead of live traffic,
 * and the measurement says they are right to: against Google's own legs on the
 * Q4 2026 plan this read 7.5 minutes a leg where Google read 7.8, and 49 hours
 * over the quarter where Google read 44. Within a few per cent, for no key, no
 * billing account and no per-element charge — and a quarter that can be
 * rebuilt when somebody's card has expired, which is the state the office was
 * in when this changed.
 *
 * Where it is least accurate is below a kilometre and past twenty, and both
 * read long. Neither matters much here: a day's legs average three kilometres,
 * and a leg past twenty is one the office has asked never to plan.
 */
export function estimatedDriveMinutes(from: Point, to: Point): number {
  const kilometres = haversineMeters(from, to) / 1000;
  // Two tenancies in one building are no drive at all.
  return kilometres < 0.05 ? 0 : 3 + kilometres * 1.5;
}

export interface LayoutOptions {
  limits?: DayLimits;
  driveMinutes?: DriveEstimate;
  /** Each stop's place in last quarter's order. Without it, the stops given are the order. */
  rotation?: { position: ReadonlyMap<string, number> };
  /** Technician-days already taken, as `date|technicianId`: a coordinator's own days. */
  taken?: ReadonlySet<string>;
  /**
   * Appointments days are built around. On each one's date its technician's day
   * takes the visits nearest it, from any zone.
   */
  anchors?: readonly DayAnchor[];
  /** Zones too far for a day's drive from the office, laid out as trips. */
  tripZones?: readonly string[];
  /**
   * The Mondays kept for rescheduled visits, as days -- who works them and on
   * what. From a template, a move-out day keeps its group less the visits
   * furthest from the move-out, and those go to the first of these after it,
   * with the same person, up to a day's worth (the office, 2026-10-01): the
   * groups stay as drawn, and Monday is already where moved visits go. Absent,
   * or with no Monday left in the quarter, they join the nearest group instead.
   */
  rescheduleMondays?: readonly PlannableDay[];
  /** How near a property in another zone has to be to join a group, by the estimated drive. */
  neighbourMinutes?: number;
  /** The plan's quarter, for whoever needs to name it. */
  quarter?: Quarter;
  /**
   * The office's own groups, from a group template (2026-09-30): each one a
   * day's visits, by stop id, in the template's order. Absent: the planner
   * groups the visits itself, as it always has.
   *
   * A group is kept whole, as the office drew it, a move-out's day included.
   * Only what a day cannot hold comes off its end -- more than six hours on
   * site, more than a matrix can route (`presetAroundAnchors`). Visits in no
   * group -- a building new since the template was saved -- join the group
   * they add least driving to, or make days of their own only where there are a
   * day's worth together; never a day of one (`looseIntoGroups`).
   * They are handed out in this order too, from the first day on -- the group
   * numbered 1, then 2 (the office, 2026-12-24: "the first day should start
   * from group 1") -- where the planner's own go round the zones, furthest out
   * first. The rest is the same: the crew, the calendar, trips, and the visits
   * nothing could take (`squeezeIn`).
   */
  presetGroups?: readonly (readonly string[])[];
  /**
   * How many visits each of the office's groups was drawn to hold, by its index
   * in `presetGroups`: its target in the Group maker. A visit in no group joins
   * one only while it is under this, rather than up to the plan's most a day.
   */
  presetTargets?: readonly number[];
  /**
   * The date the office chose for a group, `YYYY-MM-DD`, by its index in
   * `presetGroups` (2026-12-24: "a calendar on the rebuild where we can
   * manually click the dates for the groups"). The group goes on that date and
   * on no other, and the rest go round it in number order.
   *
   * A Monday kept for rescheduled visits (`rescheduleMondays`) may be chosen:
   * it then takes the groups chosen for it and nothing else. A group its date
   * cannot take -- nobody left that day, or no day of the plan -- goes by its
   * number like the rest; the caller sees it on another date and can say so.
   */
  presetDates?: ReadonlyMap<number, string>;
  /**
   * From a template, how far a move-out or move-in may be from the nearest
   * visit its day could take, in minutes by the estimate. Past it the day is
   * the appointment alone and the groups go on the day after (the office,
   * 2026-12-24, of one 157 km from the nearest visit: "Give it its own day").
   * A group the office chose for the date goes with it all the same. Absent:
   * no limit. The planner's own grouping needs none: it takes no visit further
   * than `maxLegMinutes` from the day.
   */
  anchorReachMinutes?: number;
}

const DAY_MS = 86_400_000;

/** A saving smaller than this, in estimated minutes, is noise rather than a shorter day. */
const SAVING_MINUTES = 0.5;

/** Where a visit with no last quarter goes in the order: with the second month's. */
const NEW_VISIT_MONTH = 2;

/**
 * How many times the groups are evened out (`evenOut`).
 *
 * Each round leaves the sizes closer together than the one before, so a few are
 * enough: the first lifts the short groups, and the rest settle what filling
 * them left short in turn.
 */
const EVENING_ROUNDS = 3;

/** Changes made across one set of groups. Each only ever shortens the driving; this bounds a pathological case. */
const MAX_IMPROVEMENT_ROUNDS = 2000;

/** Candidates tried against the groups, best estimate first, before a round gives up. */
const CONFIRMED_PER_ROUND = 25;

/**
 * How many visits next to each other move between groups at once, beside one at
 * a time: a pair or a run of three left on the wrong day is a detour no single
 * move undoes, because moving any one of them alone makes its group's drive
 * longer before it makes it shorter.
 */
const RUNS_MOVED = [2, 3];

/**
 * How many groupings are grown before the one that drives least is kept: the two
 * ways of starting, then randomised tries of each.
 *
 * Growing a group nearest-first is a good guess, not the best answer, and which
 * guess wins differs from one part of town to the next. The office's priority is
 * the least driving (2026-09-19), so several are tried and measured.
 */
const GROUPINGS_TRIED = 6;

/** How many of the cheapest visits a randomised grouping picks between. */
const NEXT_VISIT_CHOICES = 3;

/**
 * The draw a randomised grouping uses, from a fixed start.
 *
 * Fixed, so the same quarter always comes out the same: a plan that changed
 * every time it was rebuilt could not be checked against the last one.
 */
function draws(): () => number {
  let seed = 1;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/**
 * The most visits left over of an area that join days already holding their
 * nine, up to the office's twelve, rather than make a day of their own.
 */
const LEFTOVER_VISITS = 2;

/**
 * What a leg longer than the office allows adds to what a day costs: more than
 * any day of legs within the limit could ever drive, so no choice here makes one
 * while another way exists (`pricedLegs`).
 */
const OVER_LEG = 10_000;

/** The estimate, with every leg longer than the office allows priced out (`OVER_LEG`). */
function pricedLegs(drive: DriveEstimate, maxLegMinutes: number): DriveEstimate {
  return (from, to) => {
    const minutes = drive(from, to);
    return minutes > maxLegMinutes ? minutes + OVER_LEG : minutes;
  };
}

/** Whether a cost, or what a change adds to one, includes a leg longer than the office allows. */
const overLong = (cost: number) => cost >= OVER_LEG / 2;

/** Stops in driving order, and what driving them costs by the estimate used. */
interface Path {
  path: PlannableStop[];
  cost: number;
}

const pathMinutes = (path: readonly Point[], drive: DriveEstimate) => {
  let total = 0;
  for (let index = 1; index < path.length; index += 1) total += drive(path[index - 1]!, path[index]!);
  return total;
};

/** The shortest order found through a path whose two ends are both free (2-opt). */
function polished(path: readonly PlannableStop[], cost: DriveEstimate): Path {
  let best = [...path];
  let total = pathMinutes(best, cost);
  for (let improved = true; improved; ) {
    improved = false;
    for (let from = 0; from < best.length - 1; from += 1)
      for (let to = from + 1; to < best.length; to += 1) {
        const next = [...best.slice(0, from), ...best.slice(from, to + 1).reverse(), ...best.slice(to + 1)];
        const nextTotal = pathMinutes(next, cost);
        if (nextTotal + 1e-9 < total) {
          best = next;
          total = nextTotal;
          improved = true;
        }
      }
  }
  return { path: best, cost: total };
}

/** Where a stop adds least to an open path -- the ends count, since nobody drives back -- and how much. */
function cheapestInsertion(path: readonly PlannableStop[], stop: PlannableStop, cost: DriveEstimate) {
  if (path.length === 0) return { at: 0, added: 0 };
  let at = 0;
  let added = cost(stop, path[0]!);
  const atEnd = cost(path[path.length - 1]!, stop);
  if (atEnd < added) {
    added = atEnd;
    at = path.length;
  }
  for (let index = 1; index < path.length; index += 1) {
    const between = cost(path[index - 1]!, stop) + cost(stop, path[index]!) - cost(path[index - 1]!, path[index]!);
    if (between < added) {
      added = between;
      at = index;
    }
  }
  return { at, added };
}

/** What taking a stop out of an open path saves, the rest kept in order. */
function removalSaving(path: readonly PlannableStop[], stop: PlannableStop, cost: DriveEstimate) {
  const at = path.indexOf(stop);
  if (at === -1 || path.length <= 1) return 0;
  if (at === 0) return cost(path[0]!, path[1]!);
  if (at === path.length - 1) return cost(path[at - 1]!, path[at]!);
  return cost(path[at - 1]!, stop) + cost(stop, path[at + 1]!) - cost(path[at - 1]!, path[at + 1]!);
}

/** What taking a run of stops out of an open path saves, the rest kept in order. */
function runRemovalSaving(path: readonly PlannableStop[], at: number, length: number, cost: DriveEstimate) {
  const before = at > 0 ? path[at - 1]! : null;
  const after = at + length < path.length ? path[at + length]! : null;
  // The legs inside the run travel with it, so only the two ends change.
  let saved = 0;
  if (before) saved += cost(before, path[at]!);
  if (after) saved += cost(path[at + length - 1]!, after);
  if (before && after) saved -= cost(before, after);
  return saved;
}

/** Where a run of stops adds least to an open path, either way round, and how much. */
function cheapestRunInsertion(path: readonly PlannableStop[], run: readonly PlannableStop[], cost: DriveEstimate) {
  if (path.length === 0) return { added: 0 };
  let added = Number.POSITIVE_INFINITY;
  for (const [head, tail] of [
    [run[0]!, run[run.length - 1]!],
    [run[run.length - 1]!, run[0]!],
  ]) {
    added = Math.min(added, cost(tail, path[0]!), cost(path[path.length - 1]!, head));
    for (let index = 1; index < path.length; index += 1)
      added = Math.min(added, cost(path[index - 1]!, head) + cost(tail, path[index]!) - cost(path[index - 1]!, path[index]!));
  }
  return { added };
}

/**
 * A day built around its anchors: the visits nearest them, nearest first, as
 * many as the day takes beside them -- nine, three fewer for each
 * (`dayVisitRange`, the office, 2026-09-18) -- and its tenth while that one is
 * within five minutes of the day (2026-09-20). None that would
 * make a drive between two of the day's stops longer than the office allows.
 */
function fillAroundAnchors(
  anchors: readonly DayAnchor[],
  candidates: readonly PlannableStop[],
  limits: DayLimits,
  cost: DriveEstimate,
  drive: DriveEstimate,
): { visits: PlannableStop[]; drive: number; onSite: number } {
  const range = dayVisitRange(limits, anchors.length);
  const close = limits.closeMinutes ?? NEIGHBOUR_MINUTES;
  let path = polished(anchors.map(anchorAsStop), cost).path;
  let onSite = anchors.reduce((total, anchor) => total + anchor.onSiteMinutes, 0);
  const visits: PlannableStop[] = [];
  const left = new Set(candidates);
  while (visits.length < range.max) {
    let best: { stop: PlannableStop; at: number; added: number } | null = null;
    for (const stop of left) {
      if (onSite + stop.onSiteMinutes > limits.maxOnSiteMinutes) continue;
      const { at, added } = cheapestInsertion(path, stop, cost);
      if (!overLong(added) && (!best || added < best.added)) best = { stop, at, added };
    }
    // Past the visits the day holds beside its move-outs, only one on its doorstep.
    if (!best || (visits.length >= range.min && best.added > close)) break;
    path = [...path.slice(0, best.at), best.stop, ...path.slice(best.at)];
    onSite += best.stop.onSiteMinutes;
    visits.push(best.stop);
    left.delete(best.stop);
  }
  const ordered = polished(path, cost).path;
  return { visits: ordered.filter((stop) => anchorIdOf(stop) === null), drive: pathMinutes(ordered, drive), onSite };
}

const dayTime = (date: string) => Date.parse(`${date}T00:00:00Z`);

const zoneOf = (stop: PlannableStop) => stop.zone ?? '';

/**
 * The same estimate, worked out once per pair of places.
 *
 * Grouping a quarter's visits asks for the same drives many thousands of times,
 * and each is a great-circle distance. Keyed by the objects themselves, which
 * stay the same for a whole layout.
 */
function remembered(drive: DriveEstimate): DriveEstimate {
  const cache = new Map<Point, Map<Point, number>>();
  return (from, to) => {
    let row = cache.get(from);
    if (!row) cache.set(from, (row = new Map()));
    let minutes = row.get(to);
    if (minutes === undefined) row.set(to, (minutes = drive(from, to)));
    return minutes;
  };
}

/** Whether a technician may take a stop on a day: working it, and qualified for its kind. */
function qualified(day: PlannableDay, technicianId: string, stop: PlannableStop) {
  const list = day.qualified?.[stop.inspectionType];
  return day.technicianIds.includes(technicianId) && (!list || list.includes(technicianId));
}

/** The middle of some places, by latitude and longitude: near enough across one city. */
function middleOf(points: readonly Point[]): Point {
  return {
    latitude: points.reduce((total, point) => total + point.latitude, 0) / points.length,
    longitude: points.reduce((total, point) => total + point.longitude, 0) / points.length,
  };
}

/** Visits being made into a day: in driving order, what driving them costs, and the time on site. */
interface Group {
  /** The zone it was started in; null when days are not given out by zone. */
  zone: string | null;
  path: PlannableStop[];
  /** The estimate between its stops, first to last, with a leg longer than allowed priced out. */
  cost: number;
  onSite: number;
  /** One of the office's own groups (`presetGroups`), by its index there. */
  preset?: number;
}

/** How the visits are grouped into days. */
interface GroupRules {
  /** The visits a group holds before it asks how near the next one is: the office's nine. */
  size: number;
  /** The most a group holds at all, where the properties are close together: the office's ten. */
  most: number;
  /** How near a visit must be, in minutes, for a group past its nine to take it. */
  close: number;
  limits: DayLimits;
  /** The estimate, a leg longer than the office allows priced out (`pricedLegs`). */
  cost: DriveEstimate;
  /** The estimate itself: who is a neighbour. */
  drive: DriveEstimate;
  neighbourMinutes: number;
  /** Whether a group keeps to the zone it started in, neighbours apart. */
  zoned: boolean;
  /** The most each of the office's groups takes, by its index (`presetTargets`); `most` where absent. */
  presetRoom?: readonly number[];
}

/**
 * Whether a group has room for a visit that adds `added` minutes of driving: up
 * to its nine, anything the other rules allow; past that, only a visit within
 * five minutes of the day (the office, 2026-09-20). `however` takes a visit
 * that would otherwise be a day of its own, near or not.
 */
function hasRoom(members: readonly PlannableStop[], added: number, rules: GroupRules, however = false) {
  if (members.length >= rules.most) return false;
  return members.length < rules.size || however || added <= rules.close;
}

/** Whether a group has room for a run of visits moved together, by the same rule. */
function hasRoomForRun(members: readonly PlannableStop[], run: number, added: number, rules: GroupRules) {
  if (members.length + run > rules.most) return false;
  return members.length + run <= rules.size || added <= rules.close * run;
}

/** Whether a visit may be in a group: one of its zone, or within the neighbour drive of another of its visits. */
function belongs(stop: PlannableStop, zone: string | null, path: readonly PlannableStop[], rules: GroupRules) {
  return (
    !rules.zoned ||
    zone === null ||
    zoneOf(stop) === zone ||
    path.some((other) => other !== stop && rules.drive(stop, other) <= rules.neighbourMinutes)
  );
}

/**
 * Where each group starts: the visit furthest out of what is left (`edge`), or
 * the one with fewest others left within the longest drive allowed, and of
 * those the furthest out (`loneliest`).
 */
type GroupStart = 'edge' | 'loneliest';

/**
 * The visits cut into groups, each grown nearest first from the visit furthest
 * out of what is left.
 *
 * From the edge inward, on purpose. A group started in the middle of town takes
 * the visits around it and leaves the outlying ones to make up a day from
 * whatever is left near them -- which is how a day ends up with three visits on
 * one side of town and six on the other. Started at the edge, each group takes
 * the outlying visits first, and what is left at the end is in the middle,
 * where everything is near. A group takes whichever visit adds least driving,
 * of its zone or a neighbour, until it has its nine or every visit left would
 * need a drive longer than the office allows.
 */
function grownGroups(pool: readonly PlannableStop[], rules: GroupRules, start: GroupStart, draw: (() => number) | null): Group[] {
  const left = new Set(pool);
  const middle = middleOf(pool);
  const groups: Group[] = [];
  while (left.size) {
    let seed: PlannableStop | null = null;
    let seedScore = Number.NEGATIVE_INFINITY;
    for (const stop of left) {
      // Furthest out first; from the loneliest first, the visits with fewest others in reach -- up to a group's worth.
      let score = haversineMeters(middle, stop);
      if (start === 'loneliest') {
        let reach = 0;
        for (const other of left) if (other !== stop && !overLong(rules.cost(stop, other))) reach += 1;
        score -= Math.min(reach, rules.size) * 1e9;
      }
      if (score > seedScore) {
        seed = stop;
        seedScore = score;
      }
    }
    left.delete(seed!);
    const group: Group = { zone: rules.zoned ? zoneOf(seed!) : null, path: [seed!], cost: 0, onSite: seed!.onSiteMinutes };
    while (group.path.length < rules.most) {
      const candidates: { stop: PlannableStop; at: number; added: number }[] = [];
      for (const stop of left) {
        if (group.onSite + stop.onSiteMinutes > rules.limits.maxOnSiteMinutes || !belongs(stop, group.zone, group.path, rules))
          continue;
        const { at, added } = cheapestInsertion(group.path, stop, rules.cost);
        if (!overLong(added) && hasRoom(group.path, added, rules)) candidates.push({ stop, at, added });
      }
      if (candidates.length === 0) break;
      candidates.sort((left, right) => left.added - right.added || left.stop.stopId.localeCompare(right.stop.stopId));
      // The cheapest visit, or one of the cheapest few when this grouping is a randomised try.
      const taken = candidates[draw ? Math.floor(draw() * Math.min(NEXT_VISIT_CHOICES, candidates.length)) : 0]!;
      group.path.splice(taken.at, 0, taken.stop);
      group.cost += taken.added;
      group.onSite += taken.stop.onSiteMinutes;
      left.delete(taken.stop);
    }
    groups.push(group);
  }
  return groups;
}

/**
 * Shorten the driving across the groups, and have fewer of them where the visits allow.
 *
 * 1. A visit moves to another group, or two visits trade groups, whenever that
 *    shortens the two groups' driving together -- into a group it may be in,
 *    with room, and never making a drive between two stops longer than allowed.
 * 2. A group short of nine goes, smallest first, when every one of its visits
 *    fits in another group: a day fewer.
 * 3. The moves and swaps again, around what that changed.
 */
function improveGroups(groups: Group[], rules: GroupRules): Group[] {
  const { size, limits, cost } = rules;
  const shortest = new Map<string, Path>();
  // The best order found from any first stop, 2-opt from each, remembered by the set of stops.
  const best = (stops: readonly PlannableStop[]): Path => {
    const key = stops.map((stop) => stop.stopId).sort().join('|');
    let found = shortest.get(key);
    if (!found) {
      found = { path: [...stops], cost: pathMinutes(stops, cost) };
      for (const first of stops) {
        const order = [first];
        const left = new Set(stops.filter((stop) => stop !== first));
        while (left.size) {
          const last = order[order.length - 1]!;
          let next: PlannableStop | null = null;
          for (const stop of left) if (!next || cost(last, stop) < cost(last, next)) next = stop;
          order.push(next!);
          left.delete(next!);
        }
        const tried = polished(order, cost);
        if (tried.cost + 1e-9 < found.cost) found = tried;
      }
      shortest.set(key, found);
    }
    return found;
  };
  const set = (group: Group, stops: readonly PlannableStop[]) => {
    const found = best(stops);
    group.path = found.path;
    group.cost = found.cost;
    group.onSite = stops.reduce((total, stop) => total + stop.onSiteMinutes, 0);
  };
  const roomFor = (group: Group, stop: PlannableStop, added: number, however = false) =>
    hasRoom(group.path, added, rules, however) && group.onSite + stop.onSiteMinutes <= limits.maxOnSiteMinutes;
  const allows = (stop: PlannableStop, group: Group) => belongs(stop, group.zone, group.path, rules);

  for (const group of groups) set(group, group.path);

  /**
   * The best change first, each round: the move or swap whose estimate saves most
   * that the groups, ordered again, confirm. Taking the first that saved anything
   * could strand a visit: a three-minute move filling a group would block the
   * thirty-minute one that took a visit back across town.
   */
  const search = () => {
    for (let round = 0; round < MAX_IMPROVEMENT_ROUNDS; round += 1) {
      const changes: { estimate: number; apply: () => boolean }[] = [];

      for (const from of groups) {
        if (from.path.length <= 1) continue;
        for (const stop of from.path) {
          const saved = removalSaving(from.path, stop, cost);
          for (const to of groups) {
            if (to === from || to.path.length === 0 || !allows(stop, to)) continue;
            const added = cheapestInsertion(to.path, stop, cost).added;
            if (!roomFor(to, stop, added)) continue;
            const estimate = added - saved;
            if (estimate >= -SAVING_MINUTES) continue;
            changes.push({
              estimate,
              apply: () => {
                const rest = from.path.filter((other) => other !== stop);
                if (best(rest).cost + best([...to.path, stop]).cost + SAVING_MINUTES >= from.cost + to.cost) return false;
                set(to, [...to.path, stop]);
                set(from, rest);
                return true;
              },
            });
          }
        }
      }

      // Runs of two or three visits next to each other, moved together.
      for (const from of groups) {
        for (const length of RUNS_MOVED) {
          if (from.path.length <= length) continue;
          for (let at = 0; at + length <= from.path.length; at += 1) {
            const run = from.path.slice(at, at + length);
            const saved = runRemovalSaving(from.path, at, length, cost);
            const runOnSite = run.reduce((total, stop) => total + stop.onSiteMinutes, 0);
            for (const to of groups) {
              if (
                to === from ||
                to.path.length === 0 ||
                to.onSite + runOnSite > limits.maxOnSiteMinutes ||
                !run.every((stop) => allows(stop, to))
              )
                continue;
              const added = cheapestRunInsertion(to.path, run, cost).added;
              if (!hasRoomForRun(to.path, length, added, rules)) continue;
              const estimate = added - saved;
              if (estimate >= -SAVING_MINUTES) continue;
              changes.push({
                estimate,
                apply: () => {
                  const rest = from.path.filter((stop) => !run.includes(stop));
                  if (best(rest).cost + best([...to.path, ...run]).cost + SAVING_MINUTES >= from.cost + to.cost) return false;
                  set(to, [...to.path, ...run]);
                  set(from, rest);
                  return true;
                },
              });
            }
          }
        }
      }

      for (const [index, left] of groups.entries())
        for (const right of groups.slice(index + 1)) {
          if (left.path.length === 0 || right.path.length === 0) continue;
          for (const one of left.path) {
            if (!allows(one, right)) continue;
            const outOfLeft = removalSaving(left.path, one, cost);
            const intoRight = cheapestInsertion(right.path, one, cost).added;
            for (const other of right.path) {
              if (
                !allows(other, left) ||
                left.onSite - one.onSiteMinutes + other.onSiteMinutes > limits.maxOnSiteMinutes ||
                right.onSite - other.onSiteMinutes + one.onSiteMinutes > limits.maxOnSiteMinutes
              )
                continue;
              // Inserted beside the stop leaving, a visit is counted a little long; the confirmation is exact.
              const estimate =
                intoRight - outOfLeft + cheapestInsertion(left.path, other, cost).added - removalSaving(right.path, other, cost);
              if (estimate >= -SAVING_MINUTES) continue;
              changes.push({
                estimate,
                apply: () => {
                  const nextLeft = [...left.path.filter((stop) => stop !== one), other];
                  const nextRight = [...right.path.filter((stop) => stop !== other), one];
                  if (best(nextLeft).cost + best(nextRight).cost + SAVING_MINUTES >= left.cost + right.cost) return false;
                  set(left, nextLeft);
                  set(right, nextRight);
                  return true;
                },
              });
            }
          }
        }

      changes.sort((left, right) => left.estimate - right.estimate);
      if (!changes.slice(0, CONFIRMED_PER_ROUND).some((change) => change.apply())) break;
    }
  };
  search();

  /**
   * A short group's visits shared out among the groups holding fewer than
   * `room`, each where it adds least driving and makes no drive longer than
   * allowed -- or null when one of them fits nowhere. `anyZone` lets a visit
   * join another zone's group.
   */
  const sharedOut = (short: Group, anyZone: boolean, however: boolean) => {
    const joined = new Map<Group, PlannableStop[]>();
    for (const stop of short.path) {
      let target: { group: Group; members: PlannableStop[]; added: number } | null = null;
      for (const group of groups) {
        if (group === short || group.path.length === 0) continue;
        const members = joined.get(group) ?? group.path;
        const onSite = members.reduce((total, member) => total + member.onSiteMinutes, 0);
        if (onSite + stop.onSiteMinutes > limits.maxOnSiteMinutes) continue;
        if (!anyZone && !belongs(stop, group.zone, members, rules)) continue;
        // Nothing within the longest drive allowed of the group, nothing to try.
        if (!members.some((member) => !overLong(cost(stop, member)))) continue;
        const added = best([...members, stop]).cost - best(members).cost;
        if (!hasRoom(members, added, rules, however)) continue;
        if (!overLong(added) && (!target || added < target.added)) target = { group, members: [...members, stop], added };
      }
      if (!target) return null;
      joined.set(target.group, target.members);
    }
    return joined;
  };

  /**
   * A day fewer wherever a short group's visits all fit in other groups, the
   * smallest first. A group short of nine is what is left over of an area, and
   * the office's zoning holds for it as for any day -- only one or two visits
   * left over may cross into a neighbouring zone's day, because a technician
   * sent out for one visit is a day nobody would plan.
   */
  const dissolve = (largest: number, anyZone: boolean, however: boolean) => {
    for (const short of groups.filter((group) => group.path.length <= largest).sort((left, right) => left.path.length - right.path.length)) {
      if (short.path.length === 0 || short.path.length > largest) continue;
      const joined = sharedOut(short, anyZone, however);
      if (!joined) continue;
      for (const [group, members] of joined) set(group, members);
      set(short, []);
    }
  };
  // A group short of nine is shared out even where the visits are not within
  // five minutes of the group taking them (`however`): the office would rather
  // drive a little further than send a technician out for six (2026-09-20).
  /**
   * A group short of nine fills from the fuller groups around it.
   *
   * The office (2026-09-20), on a quarter of days of six, four, two and one:
   * "this clearly is not optimized". They were not short of properties -- each
   * had dozens within the twenty minutes allowed, on days that were already
   * full. A group gives up a visit only while it keeps its own nine and more
   * than the group taking it, so twenty-seven visits are three days of nine
   * rather than ten, ten and seven, and a day of nine is never broken up to
   * make two of six. The visit moved is the one that costs least to move; zones
   * and the longest drive allowed hold, so a day alone in its corner of the map
   * stays as it is.
   *
   * It runs after the driving has been shortened, not before: a day of nine is
   * what the office asked for, and a few minutes more driving is what it costs.
   */
  const evenOut = () => {
    const fill = (into: Group) => {
      let taken: { from: Group; stop: PlannableStop; estimate: number } | null = null;
      for (const from of groups) {
        // Only from a group that keeps its nine, and keeps more than this one:
        // ten, ten and seven are three days of nine, and nine and three are not
        // two days of six.
        if (from === into || from.path.length <= size || from.path.length <= into.path.length + 1) continue;
        for (const stop of from.path) {
          if (!allows(stop, into) || into.onSite + stop.onSiteMinutes > limits.maxOnSiteMinutes) continue;
          const added = cheapestInsertion(into.path, stop, cost).added;
          if (overLong(added)) continue;
          const estimate = added - removalSaving(from.path, stop, cost);
          if (!taken || estimate < taken.estimate) taken = { from, stop, estimate };
        }
      }
      if (!taken) return false;
      const { from, stop } = taken;
      set(into, [...into.path, stop]);
      set(from, from.path.filter((other) => other !== stop));
      return true;
    };
    for (let round = 0; round < EVENING_ROUNDS; round += 1) {
      const short = groups
        .filter((group) => group.path.length > 0 && group.path.length < size)
        .sort((left, right) => left.path.length - right.path.length);
      if (!short.length) return;
      let moved = false;
      for (const group of short) while (group.path.length < size && fill(group)) moved = true;
      if (!moved) return;
    }
  };

  dissolve(size - 1, false, true);
  dissolve(LEFTOVER_VISITS, true, true);
  search();
  evenOut();

  return groups.filter((group) => group.path.length > 0);
}

/**
 * What is left of the visits, as the planner's days: grouped from the edge
 * inward, then improved together.
 *
 * Several groupings are grown -- both kinds of start, then randomised tries --
 * and each improved. The one kept is the one that drives least of those that
 * take the fewest days. Driving is the office's priority (2026-09-19), and days
 * come first only because a technician's whole day is not worth trading for a
 * few minutes of it: the office's nine a day settles how many days there are,
 * and the choice between groupings is then the driving alone.
 */
function groupsOf(pool: readonly PlannableStop[], rules: GroupRules): Group[] {
  if (pool.length === 0) return [];
  const draw = draws();
  let chosen: { groups: Group[]; cost: number } | null = null;
  for (let attempt = 0; attempt < GROUPINGS_TRIED; attempt += 1) {
    const start: GroupStart = attempt % 2 === 0 ? 'edge' : 'loneliest';
    const groups = improveGroups(grownGroups(pool, rules, start, attempt < 2 ? null : draw), rules);
    const cost = groups.reduce((total, group) => total + group.cost, 0);
    const better =
      !chosen ||
      groups.length < chosen.groups.length ||
      (groups.length === chosen.groups.length && cost < chosen.cost - 1e-9);
    if (better) chosen = { groups, cost };
  }
  return chosen!.groups;
}

/**
 * Visits grouped into days as a quarter build groups them, with no calendar:
 * a template's groups for the Group maker to start from (the office,
 * 2026-10-15: regroup a quarter's unscheduled visits "using the tbp group maker
 * ... so we can have a more compact grouping").
 *
 * The same rules as a build -- nine, a tenth where it is close, six hours on
 * site, never a drive longer than allowed between two properties -- and the
 * same search for the fewest days, then the least driving. Zones are not kept
 * apart: a template's group crossing a zone line counts as its main zone.
 * Each group in driving order; the groups furthest from downtown first, as a
 * build takes them.
 */
export function compactGroups(
  stops: readonly PlannableStop[],
  options: { limits?: DayLimits; driveMinutes?: DriveEstimate } = {},
): PlannableStop[][] {
  const limits = options.limits ?? DEFAULT_DAY_LIMITS;
  const drive = remembered(options.driveMinutes ?? estimatedDriveMinutes);
  const range = dayVisitRange(limits, 0);
  const rules: GroupRules = {
    size: range.min,
    most: range.max,
    close: limits.closeMinutes ?? NEIGHBOUR_MINUTES,
    limits,
    cost: pricedLegs(drive, limits.maxLegMinutes ?? MAX_LEG_MINUTES),
    drive,
    neighbourMinutes: NEIGHBOUR_MINUTES,
    zoned: false,
  };
  // A visit longer than a day is a day of its own, as a build makes it.
  const [fits, alone] = [
    stops.filter((stop) => stop.onSiteMinutes <= limits.maxOnSiteMinutes),
    stops.filter((stop) => stop.onSiteMinutes > limits.maxOnSiteMinutes),
  ];
  return [...groupsOf(fits, rules).map((group) => group.path), ...alone.map((stop) => [stop])].sort(
    (left, right) => metresFromDowntown(right) - metresFromDowntown(left),
  );
}

/**
 * The zone a crew member's day is in: the first round the circle from `start`
 * that still has a group they can take, one nobody else has today before one
 * somebody does. A zone with nothing left is passed, so once zone 3 runs out
 * the days go 1, 2, 4, 1, 2, 4 rather than doubling up on zone 4.
 */
function zoneRoundTheCircle(
  circle: readonly string[],
  start: number,
  available: ReadonlySet<string>,
  takenToday: ReadonlySet<string>,
): string {
  const around = circle.map((_, step) => circle[(((start + step) % circle.length) + circle.length) % circle.length]!);
  return (
    around.find((zone) => available.has(zone) && !takenToday.has(zone)) ??
    around.find((zone) => available.has(zone)) ??
    // Only groups in a zone off the circle are left: the lowest of those.
    [...available].sort(byZoneNumber)[0]!
  );
}

/** The first run of `count` planned days in a row -- no weekend or closed day between -- that `usable` accepts. */
function firstRun(days: readonly PlannableDay[], count: number, usable: (day: PlannableDay) => boolean) {
  for (let start = 0; start + count <= days.length; start += 1) {
    const run = days.slice(start, start + count);
    const inARow = run.every((day, index) => index === 0 || dayTime(day.date) - dayTime(run[index - 1]!.date) === DAY_MS);
    if (inARow && run.every(usable)) return run;
  }
  return null;
}

/** Groups in the order a trip drives them: the one nearest `start` first, then each the nearest to the one before. */
function chainedGroups(groups: readonly Group[], start: Point | undefined, drive: DriveEstimate) {
  const left = new Set(groups);
  let from: Point | undefined = start;
  const chain: Group[] = [];
  while (left.size) {
    let next: Group | null = null;
    let nearest = Number.POSITIVE_INFINITY;
    for (const group of left) {
      const minutes = from ? Math.min(...group.path.map((stop) => drive(from!, stop))) : 0;
      if (!next || minutes < nearest) {
        next = group;
        nearest = minutes;
      }
    }
    chain.push(next!);
    left.delete(next!);
    from = middleOf(next!.path);
  }
  return chain;
}

/**
 * A far zone's visits as a trip: back-to-back days of one crew member.
 *
 * The visits are grouped as any are, a day a group. The crew goes in its own
 * order, the first on the first run of days in a row they are free and
 * qualified for all of it: everybody sets out from the office (2026-10-22), so
 * nobody lives nearer it. The group nearest the office is the day driven down,
 * and each day after takes the group nearest the one before.
 */
function planTrip(
  zone: string,
  members: readonly PlannableStop[],
  days: readonly PlannableDay[],
  crew: readonly string[],
  context: {
    rules: GroupRules;
    unavailable: (key: string) => boolean;
    /** The trip's days, grouped already: the office's own groups (`presetGroups`). */
    groups?: Group[];
  },
): AssignedCrew[] | null {
  const { rules } = context;
  const groups = context.groups ?? groupsOf(members, rules);
  for (const technicianId of crew) {
    const run = firstRun(
      days,
      groups.length,
      (day) =>
        !context.unavailable(crewKey(day.date, technicianId)) &&
        members.every((stop) => qualified(day, technicianId, stop)),
    );
    if (!run) continue;
    const trip = chainedGroups(groups, OFFICE, rules.drive);
    return trip.map((group, index) => ({
      date: run[index]!.date,
      technicianId,
      stops: group.path,
      onSiteMinutes: group.onSite,
      driveMinutes: pathMinutes(group.path, rules.drive),
      trip: { zone, day: index + 1, days: trip.length },
      ...(group.preset === undefined ? {} : { preset: group.preset }),
    }));
  }
  return null;
}

/**
 * The visits nothing could group, squeezed into the days that have room.
 *
 * The last thing tried. A visit no group could take -- the crew's days in its
 * month are all full, or it sits between two areas -- joins whichever day adds
 * least driving, move-outs and all. The office would rather a day ran to its
 * tenth than leave a tenancy unvisited (2026-09-20), so the five minutes and
 * the zoning do not apply here; the longest drive allowed between two
 * properties, the day's visits and its six hours still do.
 */
function squeezeIn(
  crews: AssignedCrew[],
  left: Set<PlannableStop>,
  dayOn: ReadonlyMap<string, PlannableDay>,
  limits: DayLimits,
  cost: DriveEstimate,
  drive: DriveEstimate,
) {
  for (const stop of [...left]) {
    let best: { crew: AssignedCrew; path: PlannableStop[]; added: number } | null = null;
    for (const crew of crews) {
      const day = dayOn.get(crew.date);
      if (!day || !qualified(day, crew.technicianId, stop)) continue;
      if (crew.stops.length >= dayVisitRange(limits, crew.anchors?.length ?? 0).max) continue;
      if (crew.onSiteMinutes + stop.onSiteMinutes > limits.maxOnSiteMinutes) continue;
      const path = [...(crew.anchors ?? []).map(anchorAsStop), ...crew.stops];
      const { at, added } = cheapestInsertion(path, stop, cost);
      if (overLong(added) || (best && added >= best.added)) continue;
      best = { crew, path: [...path.slice(0, at), stop, ...path.slice(at)], added };
    }
    if (!best) continue;
    const ordered = polished(best.path, cost).path;
    best.crew.stops = ordered.filter((one) => anchorIdOf(one) === null);
    best.crew.onSiteMinutes += stop.onSiteMinutes;
    best.crew.driveMinutes = pathMinutes(ordered, drive);
    left.delete(stop);
  }
}

/** The zone most of a group's visits are in, which it counts as for the zone of the day; the earliest visit's settles a tie. */
function mainZone(path: readonly PlannableStop[]): string {
  const counts = new Map<string, number>();
  for (const stop of path) counts.set(zoneOf(stop), (counts.get(zoneOf(stop)) ?? 0) + 1);
  let main = '';
  let most = 0;
  for (const [zone, count] of counts)
    if (count > most) {
      main = zone;
      most = count;
    }
  return main;
}

/** Visits kept in the order given, as a group the planner can hand out. */
function asGroup(path: PlannableStop[], rules: GroupRules, preset?: number): Group {
  return {
    zone: rules.zoned ? mainZone(path) : null,
    path,
    cost: pathMinutes(path, rules.cost),
    onSite: path.reduce((total, stop) => total + stop.onSiteMinutes, 0),
    ...(preset === undefined ? {} : { preset }),
  };
}

/** The office's groups, while a quarter is laid out from them: those still to hand out, and the visits in none. */
interface Presets {
  groups: Group[];
  loose: PlannableStop[];
}

/**
 * The office's own groups as the planner's: each one's visits still to be
 * placed, in its order.
 *
 * A group of 21 or 25 is a day nobody can drive or route, so a day's limits
 * still hold: once a visit would take a group past six hours on site or past a
 * day's matrix (`MAX_STOPS_PER_DAY`), it and the rest of that group's visits
 * are placed like visits in no group. A group crossing a zone line counts as
 * the zone most of it is in (the office chose this, 2026-09-30). A visit two
 * groups name stays in the first.
 */
function presetGroupsOf(presets: readonly (readonly string[])[], left: ReadonlySet<PlannableStop>, rules: GroupRules): Presets {
  const byId = new Map([...left].map((stop) => [stop.stopId, stop]));
  const used = new Set<PlannableStop>();
  const groups: Group[] = [];
  const loose: PlannableStop[] = [];
  presets.forEach((ids, index) => {
    const path: PlannableStop[] = [];
    let onSite = 0;
    let full = false;
    for (const id of ids) {
      const stop = byId.get(id);
      if (!stop || used.has(stop)) continue;
      used.add(stop);
      full ||= path.length >= MAX_STOPS_PER_DAY || onSite + stop.onSiteMinutes > rules.limits.maxOnSiteMinutes;
      if (full) {
        loose.push(stop);
        continue;
      }
      path.push(stop);
      onSite += stop.onSiteMinutes;
    }
    if (path.length) groups.push(asGroup(path, rules, index));
  });
  // In last quarter's order, as `left` is.
  for (const stop of left) if (!used.has(stop)) loose.push(stop);
  return { groups, loose };
}

/**
 * A visit into the group it adds least driving to, of those with room for it; false where none has.
 *
 * One of the office's groups has room up to its own target -- the size it was
 * drawn to be in the Group maker -- rather than the plan's most a day, so a
 * group of nine drawn to hold nine stays nine (the office, 2026-10-01).
 */
function joinNearest(stop: PlannableStop, groups: readonly Group[], rules: GroupRules): boolean {
  let best: { group: Group; at: number; added: number } | null = null;
  for (const group of groups) {
    const room = group.preset === undefined ? rules.most : (rules.presetRoom?.[group.preset] ?? rules.most);
    if (group.path.length >= room || group.onSite + stop.onSiteMinutes > rules.limits.maxOnSiteMinutes) continue;
    const { at, added } = cheapestInsertion(group.path, stop, rules.cost);
    if (!overLong(added) && (!best || added < best.added)) best = { group, at, added };
  }
  if (!best) return false;
  best.group.path.splice(best.at, 0, stop);
  best.group.cost += best.added;
  best.group.onSite += stop.onSiteMinutes;
  return true;
}

/**
 * Visits none of the office's groups hold -- a building new since the template
 * was saved, or what a day could not take -- among the groups.
 *
 * Where there is a day's worth of them together they are days of their own,
 * grouped as the planner groups any (`groupsOf`). The rest join the group they
 * add least driving to: one with room first -- under its target, inside six
 * hours, no drive longer than allowed -- and failing that, whichever group they
 * add least driving to that still has the time (`joinAnyway`). "Should respect
 * the group template we create not make an own rule ... some group became 1
 * property only and we dont want that" (the office, 2026-10-15): a visit no
 * group had room for used to be a day of its own, and days of one visit is what
 * that made. Now only a visit no group has six hours left for is.
 */
function looseIntoGroups(loose: readonly PlannableStop[], groups: readonly Group[], rules: GroupRules): Group[] {
  if (loose.length === 0) return [...groups];
  const own = groupsOf(loose, rules);
  const pool = [...groups, ...own.filter((group) => group.path.length >= rules.size)];
  const stranded = own
    .filter((group) => group.path.length < rules.size)
    .flatMap((group) => group.path)
    .filter((stop) => !joinNearest(stop, pool, rules));
  // Only what no group has six hours left for -- a group drawn past a day's
  // time -- is a day of its own: six hours on site is a day's limit, not a rule.
  const overTime = stranded.filter((stop) => !joinAnyway(stop, pool, rules));
  return [...pool, ...groupsOf(overTime, rules)];
}

/**
 * A visit into the group it adds least driving to, whatever its target or the
 * drive between properties, of those it still fits in six hours; false where
 * none does. Only ever after `joinNearest` found no group with room -- the
 * office would rather a group took one more than a day went out for one visit.
 */
function joinAnyway(stop: PlannableStop, groups: readonly Group[], rules: GroupRules): boolean {
  let best: { group: Group; at: number; added: number } | null = null;
  for (const group of groups) {
    if (group.onSite + stop.onSiteMinutes > rules.limits.maxOnSiteMinutes) continue;
    // The drive itself, not the priced one: a long leg is what this accepts.
    const { at, added } = cheapestInsertion(group.path, stop, rules.drive);
    if (!best || added < best.added) best = { group, at, added };
  }
  if (!best) return false;
  best.group.path.splice(best.at, 0, stop);
  best.group.cost = pathMinutes(best.group.path, rules.cost);
  best.group.onSite += stop.onSiteMinutes;
  return true;
}

/**
 * Whether one of a day's appointments is further than `reach` from every visit
 * its day could take. One is enough: the day is driven out to it whatever else
 * is booked nearer.
 */
function beyondReach(
  anchors: readonly DayAnchor[],
  groups: readonly Group[],
  reach: number | undefined,
  drive: DriveEstimate,
): boolean {
  if (reach === undefined) return false;
  return anchors.some((anchor) => groups.every((group) => group.path.every((stop) => drive(anchor, stop) > reach)));
}

/**
 * A day with a move-out or move-in, laid out from the office's groups: the
 * group nearest the appointments, whole, with them -- less only what its six
 * hours cannot hold, the visits furthest from them first. Null when no group is
 * left to take.
 *
 * Whole since 2026-10-15 ("should respect the group template we create not make
 * an own rule"). It used to give up three visits for each appointment
 * (`ANCHOR_VISITS`, 2026-09-30), and those went to a Monday as days of three.
 */
function presetAroundAnchors(
  anchors: readonly DayAnchor[],
  groups: readonly Group[],
  limits: DayLimits,
  cost: DriveEstimate,
  drive: DriveEstimate,
): { group: Group; visits: PlannableStop[]; dropped: PlannableStop[]; drive: number; onSite: number } | null {
  if (groups.length === 0) return null;
  const nearness = (stop: PlannableStop) => Math.min(...anchors.map((anchor) => drive(anchor, stop)));
  let group = groups[0]!;
  let nearest = Number.POSITIVE_INFINITY;
  for (const candidate of groups) {
    const minutes = Math.min(...candidate.path.map(nearness));
    if (minutes < nearest) {
      group = candidate;
      nearest = minutes;
    }
  }
  let onSite = anchors.reduce((total, anchor) => total + anchor.onSiteMinutes, 0);
  const kept = new Set<PlannableStop>();
  for (const stop of [...group.path].sort((left, right) => nearness(left) - nearness(right))) {
    if (onSite + stop.onSiteMinutes > limits.maxOnSiteMinutes) break;
    kept.add(stop);
    onSite += stop.onSiteMinutes;
  }
  const ordered = polished([...anchors.map(anchorAsStop), ...group.path.filter((stop) => kept.has(stop))], cost).path;
  return {
    group,
    visits: ordered.filter((stop) => anchorIdOf(stop) === null),
    dropped: group.path.filter((stop) => !kept.has(stop)),
    drive: pathMinutes(ordered, drive),
    onSite,
  };
}

/**
 * Give every stop a day and a technician: the whole crew every planned day, a
 * group of nine each, from the first day until every visit has one -- and the
 * days after that empty, because the office would rather the quarter were
 * finished early than spread over it (2026-09-20).
 *
 * 0. A far zone's visits are a trip, on back-to-back days fixed first
 *    (`planTrip`).
 * 1. Then day by day. First each crew member with a move-out or move-in that
 *    day, whose day takes the visits nearest it from any zone, three fewer for
 *    each (`fillAroundAnchors`). Then everyone else takes a group of what is
 *    left (`groupsOf`): of the zone after the one they last worked -- their
 *    zone of the day on the first -- passing a zone with nothing left for them
 *    and one somebody else has that day while another has work
 *    (`zoneRoundTheCircle`), and in the zone the group furthest from downtown
 *    Houston (`metresFromDowntown`).
 *
 * The groups are made once from everything left, and made again only after a
 * move-out's day took visits out of them. From a group template
 * (`presetGroups`) they are the office's, and never made again: a move-out's
 * day takes the group nearest it, less what the day cannot hold -- or none,
 * where every group is too far (`anchorReachMinutes`) -- and everyone
 * else the next by number, whatever its zone -- but for a group with a date the
 * office chose (`presetDates`), which goes on that date.
 */
export function layoutEveryDay(
  stops: readonly PlannableStop[],
  days: readonly PlannableDay[],
  options: LayoutOptions = {},
): QuarterAssignment {
  const limits = options.limits ?? DEFAULT_DAY_LIMITS;
  const drive = remembered(options.driveMinutes ?? estimatedDriveMinutes);
  const cost = pricedLegs(drive, limits.maxLegMinutes ?? MAX_LEG_MINUTES);
  const neighbourMinutes = options.neighbourMinutes ?? NEIGHBOUR_MINUTES;
  const capacity = {
    stops: stops.length,
    onSiteMinutes: stops.reduce((total, stop) => total + stop.onSiteMinutes, 0),
    availableMinutes: days.reduce((total, day) => total + day.technicianIds.length * limits.maxOnSiteMinutes, 0),
  };
  const unplaced: QuarterAssignment['unplaced'] = [];
  const skippedAnchors: QuarterAssignment['skippedAnchors'] = [];
  if (days.length === 0) {
    for (const stop of stops) unplaced.push({ stopId: stop.stopId, reason: 'NO_WORKING_DAYS' });
    for (const anchor of options.anchors ?? []) skippedAnchors.push({ anchorId: anchor.id, reason: 'NOT_A_PLANNED_DAY' });
    return { placed: [], crews: [], unplaced, skippedAnchors, capacity };
  }

  // Last quarter's order: the month of the quarter they were visited in before
  // the place within it. A visit with no month -- new this quarter -- goes with
  // the second month's, so it is neither always first nor always last
  // (2026-09-20). Groups are grown in it; it only breaks a tie in which is taken.
  const before = new Map(stops.map((stop, index) => [stop.stopId, options.rotation?.position.get(stop.stopId) ?? index]));
  const ordered = [...stops].sort(
    (left, right) =>
      (left.month ?? NEW_VISIT_MONTH) - (right.month ?? NEW_VISIT_MONTH) ||
      before.get(left.stopId)! - before.get(right.stopId)! ||
      left.sequence - right.sequence,
  );
  // Where each visit comes in that order: between two groups as far out, which a day takes first (`rank`).
  const place = new Map(ordered.map((stop, index) => [stop.stopId, index]));
  const left = new Set<PlannableStop>();
  for (const stop of ordered) {
    if (stop.onSiteMinutes > limits.maxOnSiteMinutes) unplaced.push({ stopId: stop.stopId, reason: 'LONGER_THAN_A_DAY' });
    else if (!days.some((day) => day.technicianIds.some((technicianId) => qualified(day, technicianId, stop))))
      unplaced.push({ stopId: stop.stopId, reason: 'NO_QUALIFIED_TECHNICIAN' });
    else left.add(stop);
  }

  /**
   * The dates the office chose for its groups, by each group's index: those on
   * a day of the plan, or on a Monday kept for rescheduled visits, which is then
   * opened for them (`opened`). One its day cannot take is let go here.
   */
  const opened = (options.rescheduleMondays ?? []).filter((monday) =>
    [...(options.presetDates?.values() ?? [])].includes(monday.date),
  );
  const planned = opened.length
    ? [...days, ...opened].sort((one, other) => one.date.localeCompare(other.date))
    : days;
  const chosenDates = new Map(
    [...(options.presetDates ?? [])].filter(([, date]) => planned.some((day) => day.date === date)),
  );
  const chosenDate = (group: Group) => (group.preset === undefined ? undefined : chosenDates.get(group.preset));

  // The move-outs a day can be built around; the rest say why not.
  const dayOn = new Map(planned.map((day) => [day.date, day]));
  const byDay = new Map<string, DayAnchor[]>();
  for (const anchor of options.anchors ?? []) {
    const key = crewKey(anchor.date, anchor.technicianId);
    byDay.set(key, [...(byDay.get(key) ?? []), anchor]);
  }
  const anchored = new Map<string, DayAnchor[]>();
  for (const [key, dayAnchors] of [...byDay].sort(([one], [other]) => one.localeCompare(other))) {
    const { date, technicianId } = dayAnchors[0]!;
    const day = dayOn.get(date);
    // A weekend, a holiday or a Monday kept for rescheduled visits has no planned day to build.
    const reason: AnchorSkipReason | null = !day
      ? 'NOT_A_PLANNED_DAY'
      : !day.technicianIds.includes(technicianId)
        ? 'TECHNICIAN_NOT_WORKING'
        : options.taken?.has(key)
          ? 'DAY_TAKEN'
          : null;
    if (reason) for (const anchor of dayAnchors) skippedAnchors.push({ anchorId: anchor.id, reason });
    else anchored.set(key, dayAnchors);
  }

  const crews: AssignedCrew[] = [];
  const zoned = days.some((day) => day.zoneTechnicians);
  const dayRange = dayVisitRange(limits, 0);
  const rules: GroupRules = {
    size: dayRange.min,
    most: dayRange.max,
    close: limits.closeMinutes ?? NEIGHBOUR_MINUTES,
    limits,
    cost,
    drive,
    neighbourMinutes,
    zoned,
    ...(options.presetTargets ? { presetRoom: options.presetTargets } : {}),
  };

  // The office's own groups, when the quarter is built from a template (2026-09-30).
  const presets = options.presetGroups ? presetGroupsOf(options.presetGroups, left, rules) : null;

  /**
   * A move-out day's trimmed visits, on the Monday after it (`rescheduleMondays`).
   * The first one kept for rescheduled visits after the day, with the same
   * person, while it has room for a day's worth -- the office's nine and its
   * six hours. A Monday somebody placed visits on by hand is theirs; what no
   * Monday takes is handed back, to be placed like a visit in no group.
   */
  // Less one the office gave a group: that day is the group's.
  const mondays = (options.rescheduleMondays ?? [])
    .filter((monday) => !opened.includes(monday))
    .sort((one, other) => one.date.localeCompare(other.date));
  const mondayDays = new Map<string, { date: string; technicianId: string; stops: PlannableStop[]; onSite: number }>();
  const toMonday = (date: string, technicianId: string, trimmed: readonly PlannableStop[]): PlannableStop[] => {
    const monday = mondays.find((candidate) => candidate.date > date);
    if (!monday || !monday.technicianIds.includes(technicianId)) return [...trimmed];
    const key = crewKey(monday.date, technicianId);
    if (options.taken?.has(key)) return [...trimmed];
    const day = mondayDays.get(key) ?? { date: monday.date, technicianId, stops: [], onSite: 0 };
    const rest: PlannableStop[] = [];
    for (const stop of trimmed) {
      const fits =
        day.stops.length < rules.size &&
        day.onSite + stop.onSiteMinutes <= limits.maxOnSiteMinutes &&
        qualified(monday, technicianId, stop);
      if (!fits) {
        rest.push(stop);
        continue;
      }
      day.stops.push(stop);
      day.onSite += stop.onSiteMinutes;
    }
    if (day.stops.length) mondayDays.set(key, day);
    return rest;
  };

  // 0. Trips, on days fixed before anything else is laid out.
  const crew = [...new Set(days.flatMap((day) => day.technicianIds))];
  const onTrip = new Set<string>();
  for (const zone of [...new Set(options.tripZones ?? [])].sort()) {
    // From a template, a far zone's days are the groups mostly in it, whole, and its visits in no group.
    // But for one with a date the office chose, which goes on it and not on the trip.
    const tripGroups = presets
      ? presets.groups.filter((group) => mainZone(group.path) === zone && chosenDate(group) === undefined)
      : [];
    const looseHere = presets ? presets.loose.filter((stop) => zoneOf(stop) === zone) : [];
    const members = presets
      ? [...tripGroups.flatMap((group) => group.path), ...looseHere]
      : [...left].filter((stop) => zoneOf(stop) === zone);
    if (members.length === 0) continue;
    for (const stop of members) left.delete(stop);
    if (presets) {
      presets.groups = presets.groups.filter((group) => !tripGroups.includes(group));
      presets.loose = presets.loose.filter((stop) => !looseHere.includes(stop));
    }
    const trip = planTrip(zone, members, days, crew, {
      rules: { ...rules, zoned: false },
      unavailable: (key) =>
        Boolean(options.taken?.has(key)) ||
        anchored.has(key) ||
        onTrip.has(key) ||
        // A date the office chose for a group is kept for it.
        [...chosenDates.values()].some((date) => key.startsWith(`${date}|`)),
      ...(presets ? { groups: [...tripGroups, ...groupsOf(looseHere, { ...rules, zoned: false })] } : {}),
    });
    if (!trip) {
      for (const stop of members) unplaced.push({ stopId: stop.stopId, reason: 'NO_TRIP_DAYS' });
      continue;
    }
    for (const day of trip) onTrip.add(crewKey(day.date, day.technicianId));
    crews.push(...trip);
  }

  // 1. Every crew member, every planned day, until nothing is left: the day's
  // move-outs first, then a group each, a zone a day round the circle.
  //
  // Within a zone, the group furthest from downtown Houston first, working
  // inwards (the office, 2026-10-03). Last quarter's order only breaks a tie.
  const rank = (group: Group) =>
    -metresFromDowntown(group.path) + Math.min(...group.path.map((stop) => place.get(stop.stopId)!)) * 1e-6;
  // The zones round the circle, by number -- with trips' zones already taken out.
  const circle = [...new Set([...left].map(zoneOf))].sort(byZoneNumber);
  // Where on the circle each crew member's last group was, so their next day is
  // the zone after it. A move-out's day takes the group nearest the move-out,
  // whatever its zone, and does not move them on.
  const turnOf = new Map<string, number>();
  const startOf = (technicianId: string, day: PlannableDay) => {
    const known = turnOf.get(technicianId);
    if (known !== undefined) return known + 1;
    // The first day they appear: the calendar's zone for them that day, or
    // their place in the crew.
    const owners = day.zoneTechnicians ?? {};
    const own = Object.keys(owners).find((zone) => owners[zone] === technicianId);
    return own !== undefined && circle.includes(own) ? circle.indexOf(own) : Math.max(0, crew.indexOf(technicianId));
  };
  // What is left, grouped: kept while days take whole groups of it, made again when a move-out's day breaks one.
  // From a template, the office's groups -- made once, and never made again.
  let groups: Group[] | null = presets ? looseIntoGroups(presets.loose, presets.groups, rules) : null;
  // The office's by number, then any day made from visits in none of its groups.
  const byNumber = (one: Group, other: Group) =>
    (one.preset ?? Number.MAX_SAFE_INTEGER) - (other.preset ?? Number.MAX_SAFE_INTEGER) || rank(one) - rank(other);
  for (const day of planned) {
    const free = day.technicianIds.filter((technicianId) => {
      const key = crewKey(day.date, technicianId);
      return !options.taken?.has(key) && !onTrip.has(key);
    });
    // Who takes each group the office chose this date for: somebody with no
    // move-out first, so the move-out's day keeps the group nearest it.
    const chosen = new Map<string, Group>();
    for (const group of (groups ?? []).filter((one) => chosenDate(one) === day.date).sort(byNumber)) {
      const technicianId = [
        ...free.filter((one) => !anchored.has(crewKey(day.date, one))),
        ...free.filter((one) => anchored.has(crewKey(day.date, one))),
      ].find((one) => !chosen.has(one) && group.path.every((stop) => qualified(day, one, stop)));
      if (technicianId === undefined) chosenDates.delete(group.preset!);
      else chosen.set(technicianId, group);
    }
    const isOpened = opened.includes(day);
    for (const technicianId of free) {
      const dayAnchors = anchored.get(crewKey(day.date, technicianId));
      if (!dayAnchors) continue;
      if (isOpened && !chosen.has(technicianId)) {
        // Still a Monday kept free for everybody with no group chosen for it.
        for (const anchor of dayAnchors) skippedAnchors.push({ anchorId: anchor.id, reason: 'NOT_A_PLANNED_DAY' });
        continue;
      }
      if (presets && groups) {
        const theirs = chosen.get(technicianId);
        const open = theirs
          ? [theirs]
          : groups.filter(
              (group) => chosenDate(group) === undefined && group.path.every((stop) => qualified(day, technicianId, stop)),
            );
        const fromGroup =
          !theirs && beyondReach(dayAnchors, open, options.anchorReachMinutes, drive)
            ? null
            : presetAroundAnchors(dayAnchors, open, limits, cost, drive);
        // With no group left to take, or none near enough, the day is its move-outs, and whatever is squeezed in at the end.
        const filled = fromGroup ?? fillAroundAnchors(dayAnchors, [], limits, cost, drive);
        if (fromGroup) {
          groups.splice(groups.indexOf(fromGroup.group), 1);
          for (const visit of fromGroup.visits) left.delete(visit);
          // What the day could not hold goes to the Monday after it, and what
          // no Monday takes is placed like a visit in no group.
          const rest = toMonday(day.date, technicianId, fromGroup.dropped);
          for (const visit of fromGroup.dropped) if (!rest.includes(visit)) left.delete(visit);
          groups = looseIntoGroups(rest, groups, rules);
        }
        crews.push({
          date: day.date,
          technicianId,
          stops: filled.visits,
          onSiteMinutes: filled.onSite,
          driveMinutes: filled.drive,
          anchors: dayAnchors,
          ...(fromGroup?.group.preset === undefined ? {} : { preset: fromGroup.group.preset }),
        });
        continue;
      }
      const filled = fillAroundAnchors(
        dayAnchors,
        [...left].filter((stop) => qualified(day, technicianId, stop)),
        limits,
        cost,
        drive,
      );
      if (filled.visits.length) groups = null;
      for (const visit of filled.visits) left.delete(visit);
      crews.push({
        date: day.date,
        technicianId,
        stops: filled.visits,
        onSiteMinutes: filled.onSite,
        driveMinutes: filled.drive,
        anchors: dayAnchors,
      });
    }

    const others = free.filter((technicianId) => !anchored.has(crewKey(day.date, technicianId)));
    if (others.length === 0 || left.size === 0) continue;
    const today: Group[] = (groups ??= groupsOf([...left], rules));
    const give = (technicianId: string, group: Group) => {
      today.splice(today.indexOf(group), 1);
      for (const visit of group.path) left.delete(visit);
      crews.push({
        date: day.date,
        technicianId,
        stops: group.path,
        onSiteMinutes: group.onSite,
        driveMinutes: pathMinutes(group.path, drive),
        ...(group.preset === undefined ? {} : { preset: group.preset }),
      });
    };
    if (presets) {
      // From a template, in number order: the next group each, in the crew's
      // order, but for the ones the office chose a date for.
      for (const technicianId of others) {
        const group =
          chosen.get(technicianId) ??
          (isOpened
            ? undefined
            : today
                .filter((one) => chosenDate(one) === undefined && one.path.every((stop) => qualified(day, technicianId, stop)))
                .sort(byNumber)[0]);
        if (group) give(technicianId, group);
      }
      continue;
    }
    const canTake = (technicianId: string, group: Group) => group.path.every((stop) => qualified(day, technicianId, stop));
    // Zones somebody has already been given today, so two people are not in one while another has work.
    const takenToday = new Set<string>();
    // Whose own turn's zone still has a group for them goes first, so nobody
    // moving on past an empty zone takes the group of the person whose turn it is.
    const turnZone = (technicianId: string) =>
      circle.length ? circle[((startOf(technicianId, day) % circle.length) + circle.length) % circle.length] : undefined;
    const hasOwnTurn = (technicianId: string) =>
      today.some((group) => (group.zone ?? '') === turnZone(technicianId) && canTake(technicianId, group));
    for (const technicianId of [...others.filter(hasOwnTurn), ...others.filter((technicianId) => !hasOwnTurn(technicianId))]) {
      const theirs = today.filter((group) => canTake(technicianId, group));
      if (theirs.length === 0) continue;
      const zone = circle.length
        ? zoneRoundTheCircle(circle, startOf(technicianId, day), new Set(theirs.map((one) => one.zone ?? '')), takenToday)
        : (theirs[0]!.zone ?? '');
      takenToday.add(zone);
      if (circle.includes(zone)) turnOf.set(technicianId, circle.indexOf(zone));
      const group = theirs
        .filter((one) => (one.zone ?? '') === zone)
        .sort((one, other) => rank(one) - rank(other))[0]!;
      give(technicianId, group);
    }
  }
  // Sooner a fuller day than a tenancy nobody visits (the office, 2026-09-20).
  // But never on a Monday opened for a group: it is kept free of anything else.
  if (left.size) squeezeIn(crews, left, new Map(days.map((day) => [day.date, day])), limits, cost, drive);
  for (const stop of left) unplaced.push({ stopId: stop.stopId, reason: 'NO_CAPACITY' });

  // The Mondays that took a move-out day's visits, each in the order that drives least.
  // After the squeeze, so nothing else is put on a day kept for rescheduled visits.
  for (const monday of mondayDays.values()) {
    const ordered = polished(monday.stops, cost).path;
    crews.push({
      date: monday.date,
      technicianId: monday.technicianId,
      stops: ordered,
      onSiteMinutes: monday.onSite,
      driveMinutes: pathMinutes(ordered, drive),
      rescheduleMonday: true,
    });
  }

  crews.sort((one, other) => one.date.localeCompare(other.date) || one.technicianId.localeCompare(other.technicianId));
  const placed = crews.flatMap((crewDay) =>
    crewDay.stops.map((stop, index) => ({
      stopId: stop.stopId,
      date: crewDay.date,
      technicianId: crewDay.technicianId,
      position: index + 1,
    })),
  );
  return { placed, crews, unplaced, skippedAnchors, capacity };
}

/**
 * A straight-line ordering, used when no road matrix is available.
 *
 * Deliberately the fallback rather than the answer: `shortestOpenPathOrder`
 * with a real duration matrix is what the planner uses when routing is
 * configured. This exists so a plan is still produced -- and still ordered
 * sensibly -- when it is not, rather than presenting the rotation order as if
 * it were a route.
 */
export function nearestNeighbourOrder<T extends Point>(dayStops: readonly T[]): T[] {
  if (dayStops.length <= 2) return [...dayStops];
  const remaining = [...dayStops];
  const ordered = [remaining.shift()!];
  while (remaining.length > 0) {
    const last = ordered[ordered.length - 1]!;
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [index, candidate] of remaining.entries()) {
      const distance = haversineMeters(last, candidate);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    ordered.push(...remaining.splice(bestIndex, 1));
  }
  return ordered;
}
