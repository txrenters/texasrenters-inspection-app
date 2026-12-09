import { describe, expect, it } from 'vitest';

import { needsReroute, routeProgress, type DrawnRoute } from '../src/contracts/live-route.js';
import { chooseRouteOrigin, OFFICE, type StartedVisit } from '../src/contracts/route-plan.js';
import {
  ASSUMED_VISIT_SECONDS,
  projectRemainder,
  type RemainingWork,
  segmentDay,
  type TimelinePlace,
} from '../src/contracts/technician-timeline.js';

/**
 * A visit started in the app is a place its technician is (2026-12-09).
 *
 * A phone that gives no location still says where its technician is each time
 * they press Start. Nothing read that: the map had no "here now" for them, and
 * the route ahead was drawn and timed from the office for somebody who had been
 * at their fifth property for twenty minutes.
 */

const DAY_START = new Date('2026-12-08T06:00:00.000Z'); // midnight in Texas
const NOW = Date.parse('2026-12-08T21:27:00.000Z'); // 3:27 PM in Texas
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const fixAt = (recordedAt: string) => ({ latitude: 29.8, longitude: -95.4, recordedAt });
const started = (minutes: number, inspectionId = 'visit-5'): StartedVisit => ({
  inspectionId,
  latitude: 29.71,
  longitude: -95.52,
  startedAt: minutesAgo(minutes),
});

describe('where the route starts, with a visit started in the app', () => {
  it('starts from the started visit when the phone has given no position today', () => {
    const origin = chooseRouteOrigin(null, DAY_START, NOW, started(24));
    expect(origin.kind).toBe('STARTED_VISIT');
    expect(origin.inspectionId).toBe('visit-5');
    expect(origin.point).toEqual({ latitude: 29.71, longitude: -95.52, recordedAt: minutesAgo(24) });
  });

  it('still follows a live position, which is where they are this minute', () => {
    const origin = chooseRouteOrigin(fixAt(minutesAgo(1)), DAY_START, NOW, started(24));
    expect(origin.kind).toBe('LIVE');
    expect(origin.inspectionId).toBeNull();
  });

  it('prefers the Start to an older position that has since gone quiet', () => {
    const origin = chooseRouteOrigin(fixAt(minutesAgo(50)), DAY_START, NOW, started(24));
    expect(origin.kind).toBe('STARTED_VISIT');
  });

  it('prefers a position newer than the Start: an inspection can sit open after they leave', () => {
    const origin = chooseRouteOrigin(fixAt(minutesAgo(10)), DAY_START, NOW, started(90));
    expect(origin.kind).toBe('LAST_KNOWN');
    expect(origin.point.latitude).toBe(29.8);
  });

  it('ignores a visit started on another day, or stamped ahead of the clock', () => {
    const yesterday = { ...started(0), startedAt: '2026-12-07T20:00:00.000Z' };
    expect(chooseRouteOrigin(null, DAY_START, NOW, yesterday).kind).toBe('OFFICE');
    const ahead = { ...started(0), startedAt: new Date(NOW + 60_000).toISOString() };
    expect(chooseRouteOrigin(null, DAY_START, NOW, ahead).point).toEqual({
      ...OFFICE,
      recordedAt: null,
    });
  });

  it('is unchanged for every caller that passes no started visit', () => {
    expect(chooseRouteOrigin(null, DAY_START, NOW).kind).toBe('OFFICE');
    expect(chooseRouteOrigin(fixAt(minutesAgo(40)), DAY_START, NOW).kind).toBe('LAST_KNOWN');
  });
});

describe('redrawing for a start at a started visit', () => {
  const ROAD: [number, number][] = [
    [29.9, -95.5],
    [29.905, -95.5],
    [29.91, -95.5],
  ];
  const drawn = (over: Partial<DrawnRoute> = {}): DrawnRoute => ({
    originKind: 'STARTED_VISIT',
    originId: 'visit-5',
    stopIds: ['visit-5', 'visit-6'],
    geometry: ROAD,
    computedAt: NOW - 60_000,
    ...over,
  });
  const now = (over: Partial<Parameters<typeof needsReroute>[1]> = {}) => ({
    originKind: 'STARTED_VISIT' as const,
    originId: 'visit-5',
    stopIds: ['visit-5', 'visit-6'],
    position: null,
    ...over,
  });

  it('reuses the route while they are at the same visit, however often it is asked for', () => {
    // The map, the day's timeline and the phone each ask every 15 to 30
    // seconds. None of those asks is a reason to draw.
    for (let asked = 0; asked < 500; asked += 1)
      expect(needsReroute(drawn(), now(), NOW + asked * 15_000)).toEqual({
        reroute: false,
        reason: null,
      });
  });

  it('redraws once when they press Start with nothing drawn from there yet', () => {
    expect(needsReroute(drawn({ originKind: 'OFFICE', originId: null }), now(), NOW).reason).toBe(
      'ORIGIN_CHANGED',
    );
    expect(
      needsReroute(drawn({ originKind: 'LAST_KNOWN', originId: null }), now(), NOW).reason,
    ).toBe('ORIGIN_CHANGED');
  });

  it('redraws when they start the next visit with the last still open', () => {
    expect(needsReroute(drawn(), now({ originId: 'visit-6' }), NOW).reason).toBe('ORIGIN_CHANGED');
  });

  it('does not redraw for a live technician who presses Start and goes quiet indoors', () => {
    // Live a minute ago at that same property: the line drawn from there
    // still stands, and a redraw would buy a start a few metres away.
    expect(needsReroute(drawn({ originKind: 'LIVE', originId: null }), now(), NOW)).toEqual({
      reroute: false,
      reason: null,
    });
  });

  it('has not started down a line drawn from the property they are standing in', () => {
    expect(
      routeProgress({
        originKind: 'STARTED_VISIT',
        origin: { latitude: 29.905, longitude: -95.5 },
        geometry: ROAD,
      }),
    ).toBe(0);
  });
});

describe('the visit under way, by the app', () => {
  const at = (hhmm: string) => `2026-12-08T${hhmm}:00.000Z`;
  const HOUSE_A: TimelinePlace = { id: 'a', latitude: 29.7604, longitude: -95.3698 };
  const HOUSE_B: TimelinePlace = { id: 'b', latitude: 29.7684, longitude: -95.3698 };
  const clock = Date.parse(at('21:27'));
  const work: RemainingWork = {
    ordered: [
      { inspectionId: 'at-a', placeId: 'a' },
      { inspectionId: 'at-b', placeId: 'b' },
    ],
    legs: [
      { durationSeconds: 0, distanceMeters: 0 },
      { durationSeconds: 56 * 60, distanceMeters: 60_000 },
    ],
    progress: 0,
    unordered: [],
  };

  it('puts a technician with no positions at the visit they started', () => {
    const projection = projectRemainder([], work, {
      now: clock,
      started: { placeId: 'a', startedAt: at('21:03') },
    });

    expect(projection.current).toMatchObject({
      placeId: 'a',
      inspectionIds: ['at-a'],
      arrivedAt: at('21:03'),
      source: 'APP',
      onSiteSeconds: 24 * 60,
      remainingSeconds: ASSUMED_VISIT_SECONDS - 24 * 60,
    });
    // Sixteen minutes left there, then fifty-six to drive: 4:39 PM in Texas.
    expect(projection.arrivals).toEqual([
      { inspectionId: 'at-b', arriveAt: at('22:39'), driveSeconds: 56 * 60 },
    ]);
    expect(projection.stopsRemaining).toBe(1);
  });

  it('keeps the trail\'s answer when the trail puts them at that same property', () => {
    const segments = segmentDay(
      [
        { ...HOUSE_A, recordedAt: at('20:50') },
        { ...HOUSE_A, recordedAt: at('21:00') },
      ],
      [HOUSE_A, HOUSE_B],
    );
    const projection = projectRemainder(segments, work, {
      now: clock,
      started: { placeId: 'a', startedAt: at('21:03') },
    });

    expect(projection.current).toMatchObject({ placeId: 'a', arrivedAt: at('20:50'), source: 'TRAIL' });
  });

  it('moves to the visit started since the trail last heard from them', () => {
    // The trail last had them at A an hour ago; they pressed Start at B since.
    const segments = segmentDay(
      [
        { ...HOUSE_A, recordedAt: at('20:00') },
        { ...HOUSE_A, recordedAt: at('20:20') },
      ],
      [HOUSE_A, HOUSE_B],
    );
    const projection = projectRemainder(segments, work, {
      now: clock,
      started: { placeId: 'b', startedAt: at('21:03') },
    });

    expect(projection.current).toMatchObject({ placeId: 'b', source: 'APP' });
    // A is a place they have left: it takes no more of the day.
    expect(projection.stopsRemaining).toBe(0);
  });

  it('believes a position newer than the Start', () => {
    // Started at A at 8:00 PM and never handed it in; the trail has them at B now.
    const segments = segmentDay(
      [
        { ...HOUSE_B, recordedAt: at('21:10') },
        { ...HOUSE_B, recordedAt: at('21:25') },
      ],
      [HOUSE_A, HOUSE_B],
    );
    const projection = projectRemainder(segments, work, {
      now: clock,
      started: { placeId: 'a', startedAt: at('20:00') },
    });

    expect(projection.current).toMatchObject({ placeId: 'b', source: 'TRAIL' });
  });

  it('says nothing on a day that is not under way', () => {
    const projection = projectRemainder([], work, {
      now: clock,
      underway: false,
      started: { placeId: 'a', startedAt: at('21:03') },
    });
    expect(projection.current).toBeNull();
  });
});
