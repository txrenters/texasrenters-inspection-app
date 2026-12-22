import { haversineMeters, inspectionIsWorkOrder } from '@texasrenters/shared';

import type { Inspection } from '@/src/domain/models';

/**
 * The location timer (the office, 2026-12-21, with Jobber's beside it: "jobber
 * got a location timer, and there is push notification saying 'you've
 * arrived' 'you've left' can we also have location timer?" -- "Automatic, like
 * Jobber").
 *
 * This is the reading of it: from the phone's fixes and where today's work
 * orders are, when the technician has arrived at one and when they have left.
 * What is then done about it -- start, pause, the notification -- is
 * `location/location-timer`.
 *
 * A fix is a guess with an error, and a road passes many houses, so neither
 * is taken at its word:
 *
 *   - arrived is within `ARRIVE_WITHIN_M` and still there `DWELL_MS` later: a
 *     drive past the house is not a visit;
 *   - left is beyond `LEFT_BEYOND_M`, twice as far, and still gone `DWELL_MS`
 *     later: a fix that wanders across the street does not pause the work;
 *   - a fix that does not know where it is to within `MAX_ACCURACY_M` says
 *     nothing either way.
 */

export const ARRIVE_WITHIN_M = 120;
export const LEFT_BEYOND_M = 250;
export const DWELL_MS = 60_000;
export const MAX_ACCURACY_M = 100;

/** A work order the timer watches: where it is, and the Texas day it is booked for. */
export interface TimerVisit {
  id: string;
  latitude: number;
  longitude: number;
  address: string;
  day: string;
}

export interface TimerFix {
  latitude: number;
  longitude: number;
  /** The phone's clock when the fix was taken, in milliseconds. */
  at: number;
  accuracyMeters?: number | null;
}

/**
 * Where the technician stands against one visit: `inside` once an arrival was
 * acted on, and `since` the first fix of a change still being waited out.
 */
export interface TimerPlace {
  inside: boolean;
  since: number | null;
}
export type TimerState = Record<string, TimerPlace>;

export interface TimerEvent {
  visitId: string;
  kind: 'ARRIVED' | 'LEFT';
}

/** The work orders among a technician's jobs that have a place on the map, as the timer keeps them. */
export function timerVisitsOf(visits: readonly Inspection[]): TimerVisit[] {
  return visits.flatMap((visit) => {
    const { latitude, longitude } = visit.property;
    if (!inspectionIsWorkOrder(visit.type) || typeof latitude !== 'number' || typeof longitude !== 'number') return [];
    return [{ id: visit.id, latitude, longitude, address: visit.property.address, day: visit.scheduledAt.slice(0, 10) }];
  });
}

/**
 * One fix read against the day's visits. Answers what has happened and the
 * state to keep. `inside` is not changed here: whoever acts on an event says
 * so with `settled`, so an arrival that could not be acted on -- no signal --
 * is told again on the next fix and not lost.
 */
export function locationTimerStep(
  state: TimerState,
  visits: readonly TimerVisit[],
  fix: TimerFix,
): { state: TimerState; events: TimerEvent[] } {
  const next: TimerState = {};
  const events: TimerEvent[] = [];
  const usable = !(typeof fix.accuracyMeters === 'number' && fix.accuracyMeters > MAX_ACCURACY_M);
  for (const visit of visits) {
    const was = state[visit.id] ?? { inside: false, since: null };
    if (!usable) {
      next[visit.id] = was;
      continue;
    }
    const meters = haversineMeters(fix, visit);
    const changing = was.inside ? meters >= LEFT_BEYOND_M : meters <= ARRIVE_WITHIN_M;
    // A fix from before the wait began (a late batch) starts it again rather than ending it at once.
    const since = changing ? (was.since !== null && was.since <= fix.at ? was.since : fix.at) : null;
    next[visit.id] = { inside: was.inside, since };
    if (since !== null && fix.at - since >= DWELL_MS) events.push({ visitId: visit.id, kind: was.inside ? 'LEFT' : 'ARRIVED' });
  }
  return { state: next, events };
}

/** The state once an event has been acted on, or is not to be told again. */
export function settled(state: TimerState, event: TimerEvent): TimerState {
  return { ...state, [event.visitId]: { inside: event.kind === 'ARRIVED', since: null } };
}

/**
 * Of the visits arrived at together, the one whose timer starts: two work
 * orders at one house are one arrival, and starting both would run two clocks
 * on one technician. The first as the technician's list has them.
 */
export function arrivalToStart(events: readonly TimerEvent[], visits: readonly TimerVisit[]): string | null {
  const arrived = new Set(events.filter((event) => event.kind === 'ARRIVED').map((event) => event.visitId));
  return visits.find((visit) => arrived.has(visit.id))?.id ?? null;
}
