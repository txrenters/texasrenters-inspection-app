import { describe, expect, it } from 'vitest';

import { needsReroute, routeProgress, type DrawnRoute } from '../src/contracts/live-route.js';
import {
  chooseRouteOrigin,
  newestWitness,
  type FinishedVisit,
  type StartedVisit,
} from '../src/contracts/route-plan.js';

/**
 * The last visit a technician finished is a place they were (2026-12-10).
 *
 * On production one technician whose phone gives no location finished a work
 * order 74 km away at 12:51, and the map still had them "here since 9:56" at a
 * visit they had started and never handed in, with the route and every arrival
 * measured from there. Another finished one at 1:26 and theirs ran from the
 * office. The newest of the day's three witnesses -- position, Start, finish --
 * now says where they are.
 */

const DAY_START = new Date('2026-12-10T06:00:00.000Z'); // midnight in Texas
const NOW = Date.parse('2026-12-10T19:37:00.000Z'); // 1:37 PM in Texas
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const fixAt = (recordedAt: string) => ({ latitude: 29.8, longitude: -95.4, recordedAt });
const started = (minutes: number, placeId = 'house-a'): StartedVisit => ({
  inspectionId: 'left-open',
  latitude: 29.71,
  longitude: -95.52,
  startedAt: minutesAgo(minutes),
  placeId,
});
const finished = (minutes: number, inspectionId = 'work-order', placeId = 'house-b'): FinishedVisit => ({
  inspectionId,
  latitude: 30.2,
  longitude: -95.6,
  finishedAt: minutesAgo(minutes),
  placeId,
});

describe('which witness to where somebody is spoke last', () => {
  it('is the newest of the three', () => {
    expect(newestWitness({ position: 1, started: 2, finished: 3 })).toBe('FINISHED');
    expect(newestWitness({ position: 1, started: 3, finished: 2 })).toBe('STARTED');
    expect(newestWitness({ position: 3, started: 1, finished: 2 })).toBe('POSITION');
  });

  it('gives a tie to the position, which is a measurement', () => {
    expect(newestWitness({ position: 2, started: 2, finished: 2 })).toBe('POSITION');
  });

  it('keeps the Start when the visit finished after it is at the same property', () => {
    // Two inspections at one house, one handed in: they are still there.
    expect(newestWitness({ position: Number.NaN, started: 1, finished: 2, finishedWhereStarted: true })).toBe(
      'STARTED',
    );
  });

  it('says nothing when nothing spoke today', () => {
    expect(newestWitness({ position: Number.NaN, started: Number.NaN, finished: Number.NaN })).toBeNull();
    expect(newestWitness({ position: Number.NaN, started: Number.NaN, finished: 5 })).toBe('FINISHED');
  });
});

describe('where the route starts, with a visit finished since', () => {
  it('starts from the last visit finished, not a Start left behind before it', () => {
    const origin = chooseRouteOrigin(null, DAY_START, NOW, started(221), finished(46));
    expect(origin.kind).toBe('FINISHED_VISIT');
    expect(origin.inspectionId).toBe('work-order');
    expect(origin.point).toEqual({ latitude: 30.2, longitude: -95.6, recordedAt: minutesAgo(46) });
  });

  it('starts from the last visit finished, not the office, on a day with nothing else', () => {
    expect(chooseRouteOrigin(null, DAY_START, NOW, null, finished(11)).kind).toBe('FINISHED_VISIT');
  });

  it('starts from the Start when it is newer than the finish: they went on to the next', () => {
    expect(chooseRouteOrigin(null, DAY_START, NOW, started(10), finished(46)).kind).toBe('STARTED_VISIT');
  });

  it('keeps the Start when the visit finished since is at the same property', () => {
    const origin = chooseRouteOrigin(null, DAY_START, NOW, started(60), finished(5, 'second', 'house-a'));
    expect(origin.kind).toBe('STARTED_VISIT');
  });

  it('prefers a position newer than the finish, and a live one always', () => {
    expect(chooseRouteOrigin(fixAt(minutesAgo(20)), DAY_START, NOW, null, finished(46)).kind).toBe('LAST_KNOWN');
    expect(chooseRouteOrigin(fixAt(minutesAgo(1)), DAY_START, NOW, null, finished(0)).kind).toBe('LIVE');
  });

  it('prefers the finish to an older position', () => {
    expect(chooseRouteOrigin(fixAt(minutesAgo(103)), DAY_START, NOW, null, finished(46)).kind).toBe(
      'FINISHED_VISIT',
    );
  });

  it('ignores a visit finished on another day, or stamped ahead of the clock', () => {
    const yesterday = { ...finished(0), finishedAt: '2026-12-09T20:00:00.000Z' };
    expect(chooseRouteOrigin(null, DAY_START, NOW, null, yesterday).kind).toBe('OFFICE');
    const ahead = { ...finished(0), finishedAt: new Date(NOW + 60_000).toISOString() };
    expect(chooseRouteOrigin(null, DAY_START, NOW, null, ahead).kind).toBe('OFFICE');
  });
});

describe('redrawing for a start at a finished visit', () => {
  const ROAD: [number, number][] = [
    [30.2, -95.6],
    [30.1, -95.5],
  ];
  const drawn = (over: Partial<DrawnRoute> = {}): DrawnRoute => ({
    originKind: 'FINISHED_VISIT',
    originId: 'work-order',
    stopIds: ['next'],
    geometry: ROAD,
    computedAt: NOW - 60_000,
    ...over,
  });
  const now = (over: Partial<Parameters<typeof needsReroute>[1]> = {}) => ({
    originKind: 'FINISHED_VISIT' as const,
    originId: 'work-order',
    stopIds: ['next'],
    position: null,
    ...over,
  });

  it('reuses the route until something else is finished, however often it is asked for', () => {
    for (let asked = 0; asked < 500; asked += 1)
      expect(needsReroute(drawn(), now(), NOW + asked * 15_000)).toEqual({ reroute: false, reason: null });
  });

  it('redraws once when they finish the next', () => {
    expect(needsReroute(drawn(), now({ originId: 'another' }), NOW).reason).toBe('ORIGIN_CHANGED');
  });

  it('redraws when the start moves from the Start left open, or the office, to the finish', () => {
    expect(needsReroute(drawn({ originKind: 'STARTED_VISIT', originId: 'left-open' }), now(), NOW).reason).toBe(
      'ORIGIN_CHANGED',
    );
    expect(needsReroute(drawn({ originKind: 'OFFICE', originId: null }), now(), NOW).reason).toBe(
      'ORIGIN_CHANGED',
    );
  });

  it('does not redraw for a live technician who finishes and goes quiet', () => {
    expect(needsReroute(drawn({ originKind: 'LIVE', originId: null }), now(), NOW)).toEqual({
      reroute: false,
      reason: null,
    });
  });

  it('has not started down a line drawn from the visit they last finished', () => {
    expect(
      routeProgress({ originKind: 'FINISHED_VISIT', origin: { latitude: 30.15, longitude: -95.55 }, geometry: ROAD }),
    ).toBe(0);
  });
});
