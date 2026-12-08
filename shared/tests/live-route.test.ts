import { describe, expect, it } from 'vitest';

import {
  MIN_OFF_ROUTE_REDRAW_MS,
  needsReroute,
  OFF_ROUTE_M,
  projectOntoPath,
  routeProgress,
  type DrawnRoute,
} from '../src/contracts/live-route.js';

/**
 * A route that follows the technician, and what it costs.
 *
 * Drawing a route is a billed Google request; timing an already-drawn one from
 * where somebody now stands is arithmetic. The console previously re-asked
 * Google every two minutes for as long as a technician was selected, whether or
 * not anything had changed. These rules are what decide when it is worth it.
 */

/** A straight road running due north, about 1.1 km, in [lat, lng]. */
const ROAD: [number, number][] = [
  [29.9, -95.5],
  [29.905, -95.5],
  [29.91, -95.5],
];

describe('projecting a position onto the drawn line', () => {
  it('finds how far along the line a point on it is', () => {
    const halfway = projectOntoPath({ latitude: 29.905, longitude: -95.5 }, ROAD);
    expect(halfway?.offsetMeters).toBeLessThan(1);
    expect(halfway!.alongMeters / halfway!.totalMeters).toBeCloseTo(0.5, 2);
  });

  it('measures how far off the line a point beside it is', () => {
    // ~290 m east of the road at its midpoint.
    const beside = projectOntoPath({ latitude: 29.905, longitude: -95.497 }, ROAD);
    expect(beside!.offsetMeters).toBeGreaterThan(250);
    expect(beside!.offsetMeters).toBeLessThan(330);
  });

  it('clamps a point before the start to the start rather than negative', () => {
    const before = projectOntoPath({ latitude: 29.899, longitude: -95.5 }, ROAD);
    expect(before!.alongMeters).toBe(0);
  });

  it('has nothing to say about a path too short to have length', () => {
    expect(projectOntoPath({ latitude: 29.9, longitude: -95.5 }, [[29.9, -95.5]])).toBeNull();
    expect(projectOntoPath({ latitude: 29.9, longitude: -95.5 }, [])).toBeNull();
  });
});

describe('deciding whether to ask Google again', () => {
  const NOW = 1_000_000_000_000;
  const drawn = (over: Partial<DrawnRoute> = {}): DrawnRoute => ({
    originKind: 'LIVE',
    stopIds: ['a', 'b'],
    geometry: ROAD,
    computedAt: NOW - 60_000,
    ...over,
  });
  const onRoad = { latitude: 29.905, longitude: -95.5 };

  it('draws when there is nothing drawn yet', () => {
    expect(
      needsReroute(null, { originKind: 'OFFICE', stopIds: ['a'], position: null }, NOW),
    ).toEqual({ reroute: true, reason: 'NO_ROUTE' });
  });

  it('does not redraw a live route that is still being followed', () => {
    /**
     * The saving. On the line, same stops, drawn a minute ago: nothing about
     * the day changed, and asking Google would buy the same answer.
     */
    expect(
      needsReroute(drawn(), { originKind: 'LIVE', stopIds: ['a', 'b'], position: onRoad }, NOW),
    ).toEqual({ reroute: false, reason: null });
  });

  it('redraws the moment somebody comes online', () => {
    // The route was from the office; now there is a live position to start from.
    expect(
      needsReroute(
        drawn({ originKind: 'OFFICE' }),
        { originKind: 'LIVE', stopIds: ['a', 'b'], position: onRoad },
        NOW,
      ).reason,
    ).toBe('ORIGIN_CHANGED');
  });

  it('keeps the live route when the handset goes quiet', () => {
    /**
     * Routes are recalculated while somebody is online and sending. A phone
     * that stops reporting has told us nothing new about where they are going,
     * so the line drawn from their last live position stays.
     */
    expect(
      needsReroute(
        drawn({ originKind: 'LIVE', computedAt: NOW - 15 * 60_000 }),
        { originKind: 'LAST_KNOWN', stopIds: ['a', 'b'], position: null },
        NOW,
      ),
    ).toEqual({ reroute: false, reason: null });
  });

  it('still redraws a quiet route when the office changes the day', () => {
    expect(
      needsReroute(
        drawn({ originKind: 'LIVE' }),
        { originKind: 'LAST_KNOWN', stopIds: ['a', 'b', 'c'], position: null },
        NOW,
      ).reason,
    ).toBe('STOPS_CHANGED');
  });

  it('redraws a route from the office once they are known to have left it', () => {
    // A position from today, even an old one, says the office is no longer
    // where the day starts.
    expect(
      needsReroute(
        drawn({ originKind: 'OFFICE' }),
        { originKind: 'LAST_KNOWN', stopIds: ['a', 'b'], position: null },
        NOW,
      ).reason,
    ).toBe('ORIGIN_CHANGED');
  });

  it('redraws when a stop is finished or added', () => {
    expect(
      needsReroute(drawn(), { originKind: 'LIVE', stopIds: ['b'], position: onRoad }, NOW).reason,
    ).toBe('STOPS_CHANGED');
  });

  it('treats the same stops in a different order as unchanged', () => {
    // The order is what a redraw decides, so it cannot be a reason for one.
    expect(
      needsReroute(drawn(), { originKind: 'LIVE', stopIds: ['b', 'a'], position: onRoad }, NOW)
        .reroute,
    ).toBe(false);
  });

  it('redraws when they leave the line', () => {
    const offRoad = { latitude: 29.905, longitude: -95.497 }; // ~290 m east
    expect(
      needsReroute(
        drawn({ computedAt: NOW - MIN_OFF_ROUTE_REDRAW_MS }),
        { originKind: 'LIVE', stopIds: ['a', 'b'], position: offRoad },
        NOW,
      ).reason,
    ).toBe('OFF_ROUTE');
  });

  it('does not redraw for leaving a line drawn under two minutes ago', () => {
    /**
     * The floor. A technician working their day in another order than the one
     * drawn is off the new line seconds after every redraw, and each redraw is
     * a billed matrix and drive. However far off they are, the line just drawn
     * stands until it is two minutes old.
     */
    const farOff = { latitude: 29.905, longitude: -95.45 }; // ~4.8 km east
    expect(
      needsReroute(drawn(), { originKind: 'LIVE', stopIds: ['a', 'b'], position: farOff }, NOW),
    ).toEqual({ reroute: false, reason: null });
    expect(
      needsReroute(
        drawn({ computedAt: NOW - MIN_OFF_ROUTE_REDRAW_MS + 1 }),
        { originKind: 'LIVE', stopIds: ['a', 'b'], position: farOff },
        NOW,
      ).reroute,
    ).toBe(false);
    expect(MIN_OFF_ROUTE_REDRAW_MS).toBe(2 * 60_000);
  });

  it('still redraws at once for a changed day inside those two minutes', () => {
    // The floor is on leaving the line only: a finished stop is the day changing.
    const farOff = { latitude: 29.905, longitude: -95.45 };
    expect(
      needsReroute(drawn({ computedAt: NOW - 1_000 }), { originKind: 'LIVE', stopIds: ['b'], position: farOff }, NOW)
        .reason,
    ).toBe('STOPS_CHANGED');
  });

  it('does not redraw for ordinary GPS wander beside the road', () => {
    // ~30 m off: parking, a driveway, the usual scatter. Well inside the slack.
    const wander = { latitude: 29.905, longitude: -95.4997 };
    expect(
      needsReroute(drawn(), { originKind: 'LIVE', stopIds: ['a', 'b'], position: wander }, NOW)
        .reroute,
    ).toBe(false);
    expect(OFF_ROUTE_M).toBeGreaterThan(30);
  });

  it('never redraws a live route for its age', () => {
    /**
     * It used to, every five minutes, "for traffic" -- from a router that is
     * free-flow and so gives the same line back. On the line, same stops: a
     * route three hours old is still the route.
     */
    expect(
      needsReroute(
        drawn({ computedAt: NOW - 3 * 60 * 60_000 }),
        { originKind: 'LIVE', stopIds: ['a', 'b'], position: onRoad },
        NOW,
      ),
    ).toEqual({ reroute: false, reason: null });
  });

  it('redraws a route nobody is following only when the day changes', () => {
    // Everybody's dashed route on the technician map: context, not navigation.
    const offRoad = { latitude: 29.905, longitude: -95.497 };
    const stale = drawn({ computedAt: NOW - 60 * 60_000 });
    expect(
      needsReroute(stale, { originKind: 'LIVE', stopIds: ['a', 'b'], position: offRoad }, NOW, {
        follow: false,
      }),
    ).toEqual({ reroute: false, reason: null });
    expect(
      needsReroute(stale, { originKind: 'LIVE', stopIds: ['b'], position: offRoad }, NOW, {
        follow: false,
      }).reason,
    ).toBe('STOPS_CHANGED');
    expect(
      needsReroute(drawn({ originKind: 'OFFICE' }), { originKind: 'LIVE', stopIds: ['a', 'b'], position: offRoad }, NOW, {
        follow: false,
      }).reason,
    ).toBe('ORIGIN_CHANGED');
  });

  it('never redraws an office route for position', () => {
    /**
     * "Only recalculate once they are online and sending." Before the handset
     * reports, there is no drive in progress to follow, so an office route stays
     * put however old it gets.
     */
    expect(
      needsReroute(
        drawn({ originKind: 'OFFICE', computedAt: NOW - 3 * 60 * 60_000 }),
        { originKind: 'OFFICE', stopIds: ['a', 'b'], position: null },
        NOW,
      ),
    ).toEqual({ reroute: false, reason: null });
  });
});

describe('how far down its line a route has got', () => {
  /**
   * The arrival times are timed from here. A route is drawn once and reused for
   * minutes, so its line starts where the technician was when it was drawn.
   */
  const route = (over: Partial<Parameters<typeof routeProgress>[0]>) => ({
    originKind: 'LIVE' as const,
    origin: { latitude: 29.905, longitude: -95.5 },
    geometry: ROAD,
    ...over,
  });

  it('is how far along the line a live position is', () => {
    expect(routeProgress(route({}))).toBeCloseTo(0.5, 2);
  });

  it('has not started a route from the office', () => {
    // The office is the start of the line by definition; nothing has been driven.
    expect(routeProgress(route({ originKind: 'OFFICE' }))).toBe(0);
  });

  it('counts a position nowhere near the line as not started', () => {
    // ~290 m east of the road. The nearest point of the line says nothing
    // about how far down it they are.
    expect(routeProgress(route({ origin: { latitude: 29.905, longitude: -95.497 } }))).toBe(0);
  });

  it('has nothing to measure without a line or a position', () => {
    expect(routeProgress(route({ geometry: [] }))).toBe(0);
    expect(routeProgress(route({ origin: null }))).toBe(0);
  });
});
