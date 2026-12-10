import { describe, expect, it } from 'vitest';

import {
  simplifyPath,
  trailMeters,
  trailSegments,
  LIVE_FIXES_KEEP_MS,
  LIVE_FIXES_MAX,
  rememberLiveFixes,
  TRAIL_GAP_MS,
  withLiveFixes,
  withLivePosition,
  type TrailFix,
} from '../src/contracts/technician-trail.js';
import type { LiveFix } from '../src/contracts/technician-location.js';

/** About 111m of latitude per 0.001 degree, near Houston. */
const START = { latitude: 29.76, longitude: -95.37 };
const MINUTE = 60_000;
const T0 = Date.parse('2026-10-02T14:00:00.000Z');

const fix = (
  minutes: number,
  northDegrees: number,
  extra: Partial<TrailFix> = {},
): TrailFix => ({
  latitude: START.latitude + northDegrees,
  longitude: START.longitude,
  recordedAt: new Date(T0 + minutes * MINUTE).toISOString(),
  ...extra,
});

describe('trailSegments', () => {
  it('draws a day of fixes as one line', () => {
    const segments = trailSegments([fix(0, 0), fix(1, 0.005), fix(2, 0.01)]);
    expect(segments).toHaveLength(1);
    expect(segments[0]!.startedAt).toBe(fix(0, 0).recordedAt);
    expect(segments[0]!.endedAt).toBe(fix(2, 0).recordedAt);
    // A straight drive keeps only its ends.
    expect(segments[0]!.points).toEqual([
      [START.latitude, START.longitude],
      [START.latitude + 0.01, START.longitude],
    ]);
  });

  /** The map colours each piece by what that minute was (2026-12-10). */
  it('keeps when each point it draws was recorded', () => {
    const segments = trailSegments([fix(0, 0), fix(1, 0.005), fix(2, 0.01), fix(3, 0.01, { longitude: START.longitude + 0.01 })]);
    expect(segments[0]!.points).toHaveLength(3);
    expect(segments[0]!.times).toEqual([T0, T0 + 2 * MINUTE, T0 + 3 * MINUTE]);
  });

  it('orders fixes that arrived out of order', () => {
    const segments = trailSegments([fix(2, 0.01), fix(0, 0), fix(1, 0.005, { longitude: START.longitude + 0.003 })]);
    expect(segments[0]!.points[0]).toEqual([START.latitude, START.longitude]);
    expect(segments[0]!.points.at(-1)).toEqual([START.latitude + 0.01, START.longitude]);
  });

  it('leaves out a vague fix rather than zig-zagging across the street', () => {
    const segments = trailSegments([
      fix(0, 0),
      fix(1, 0.002, { longitude: START.longitude + 0.004, accuracyMeters: 450 }),
      fix(2, 0.004, { accuracyMeters: 12 }),
    ]);
    expect(segments[0]!.points).toEqual([
      [START.latitude, START.longitude],
      [START.latitude + 0.004, START.longitude],
    ]);
  });

  it('leaves out a fix no car could have reached', () => {
    // 0.5 degrees north and back inside two minutes: about 55km a minute.
    const segments = trailSegments([fix(0, 0), fix(1, 0.5), fix(2, 0.002)]);
    expect(segments).toHaveLength(1);
    expect(segments[0]!.points.every(([latitude]) => latitude < START.latitude + 0.01)).toBe(true);
  });

  it('breaks the line where the phone went quiet and came back across town', () => {
    const quiet = TRAIL_GAP_MS / MINUTE + 5;
    const segments = trailSegments([fix(0, 0), fix(1, 0.002), fix(1 + quiet, 0.05), fix(2 + quiet, 0.052)]);
    expect(segments).toHaveLength(2);
    expect(segments[1]!.points[0]).toEqual([START.latitude + 0.05, START.longitude]);
  });

  it('keeps the line joined through a long stay in one place', () => {
    // An hour inside a property, then on: a visit, not a gap.
    const segments = trailSegments([fix(0, 0), fix(1, 0.002), fix(61, 0.0021), fix(62, 0.004)]);
    expect(segments).toHaveLength(1);
  });

  it('draws nothing for a stretch of a single fix', () => {
    const quiet = TRAIL_GAP_MS / MINUTE + 5;
    expect(trailSegments([fix(0, 0), fix(quiet, 0.05)])).toEqual([]);
    expect(trailSegments([])).toEqual([]);
  });

  it('ignores a fix at null island and one with no time', () => {
    const segments = trailSegments([
      fix(0, 0),
      { latitude: 0, longitude: 0, recordedAt: fix(1, 0).recordedAt },
      { ...fix(2, 0.003), recordedAt: 'not a time' },
      fix(3, 0.004),
    ]);
    expect(segments).toHaveLength(1);
    expect(segments[0]!.points).toHaveLength(2);
  });
});

describe('simplifyPath', () => {
  it('keeps a bend and drops the points along a straight road', () => {
    const path: [number, number][] = [
      [29.76, -95.37],
      [29.761, -95.37],
      [29.762, -95.37],
      [29.762, -95.369],
      [29.762, -95.368],
    ];
    expect(simplifyPath(path, 5)).toEqual([
      [29.76, -95.37],
      [29.762, -95.37],
      [29.762, -95.368],
    ]);
  });

  it('hands back a path too short to simplify', () => {
    expect(simplifyPath([[29.76, -95.37]], 5)).toEqual([[29.76, -95.37]]);
  });
});

describe('withLivePosition', () => {
  const segments = trailSegments([fix(0, 0), fix(1, 0.002)]);

  it('carries the line on to where they are now', () => {
    const now = fix(2, 0.004);
    const joined = withLivePosition(segments, now);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.points.at(-1)).toEqual([now.latitude, now.longitude]);
    expect(joined[0]!.endedAt).toBe(now.recordedAt);
  });

  it('leaves the trail alone for a position it already holds, an older one, or none', () => {
    expect(withLivePosition(segments, fix(1, 0.002))).toBe(segments);
    expect(withLivePosition(segments, fix(0, 0.001))).toBe(segments);
    expect(withLivePosition(segments, null)).toBe(segments);
    expect(withLivePosition([], fix(5, 0.01))).toEqual([]);
  });

  it('does not join a vague position or one across a long silence far away', () => {
    expect(withLivePosition(segments, fix(2, 0.004, { accuracyMeters: 300 }))).toBe(segments);
    const quiet = TRAIL_GAP_MS / MINUTE + 5;
    expect(withLivePosition(segments, fix(1 + quiet, 0.05))).toBe(segments);
  });
});

describe('trailMeters', () => {
  it('adds up every segment', () => {
    const quiet = TRAIL_GAP_MS / MINUTE + 5;
    const segments = trailSegments([fix(0, 0), fix(1, 0.001), fix(1 + quiet, 0.05), fix(2 + quiet, 0.051)]);
    // Two stretches of about 111m each.
    expect(trailMeters(segments)).toBeGreaterThan(215);
    expect(trailMeters(segments)).toBeLessThan(230);
  });
});

/**
 * Standing still, as a phone indoors reports it: tens of metres of wander in
 * every direction. Drawn fix by fix it was a scribble across the property and
 * the street (the office, 2026-10-02: "fix this extra drawing of the lines it
 * makes the map messy").
 */
describe('a stay', () => {
  /** The house, 1.1 km north of the start. */
  const HOUSE = 0.01;
  /** Each within about 80 m of the house, up to 150 m from one another. */
  const WANDER: [number, number][] = [
    [0.0004, -0.0005],
    [-0.0003, 0.0006],
    [0.0005, 0.0002],
    [-0.0005, -0.0004],
    [0.0001, 0.0006],
    [-0.0002, -0.0006],
    [0.0005, -0.0001],
    [-0.0004, 0.0003],
  ];
  const near = (point: [number, number], north: number, east = 0) =>
    Math.abs(point[0] - (START.latitude + north)) < 0.0009 && Math.abs(point[1] - (START.longitude + east)) < 0.001;

  /** Drive in, half an hour at the house, drive on north. */
  function day(during: (minute: number) => TrailFix) {
    return [
      fix(0, 0),
      fix(1, 0.0025),
      fix(2, 0.005),
      fix(3, 0.0075),
      fix(4, HOUSE),
      ...Array.from({ length: 30 }, (_, index) => during(5 + index)),
      fix(36, 0.0115),
      fix(37, 0.0135),
      fix(38, 0.0155),
    ];
  }

  it('is drawn as one point, however far the phone wandered', () => {
    const segments = trailSegments(
      day((minute) => {
        const [north, east] = WANDER[minute % WANDER.length]!;
        return fix(minute, HOUSE + north, { longitude: START.longitude + east });
      }),
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]!.points.filter((point) => near(point, HOUSE)).length).toBeLessThanOrEqual(1);
    // No scribble: the line is about as long as the drive itself, 1.7 km --
    // drawn fix by fix the wander alone added kilometres.
    expect(trailMeters(segments)).toBeLessThan(1900);
  });

  it('leaves out a fix thrown across the street and back', () => {
    const segments = trailSegments(
      day((minute) =>
        minute === 20
          ? fix(minute, HOUSE, { longitude: START.longitude + 0.002 })
          : fix(minute, HOUSE + (minute % 2 ? 0.0001 : -0.0001)),
      ),
    );

    expect(segments[0]!.points.some((point) => near(point, HOUSE, 0.002))).toBe(false);
  });

  it('keeps a short wait fix by fix: a minute at a light is not a stay', () => {
    const segments = trailSegments([
      fix(0, 0),
      fix(1, 0.003),
      fix(1.25, 0.0032, { longitude: START.longitude + 0.0003 }),
      fix(1.5, 0.0031, { longitude: START.longitude - 0.0003 }),
      fix(2, 0.0034, { longitude: START.longitude + 0.0003 }),
      fix(3, 0.007),
    ]);

    expect(segments[0]!.points.filter((point) => near(point, 0.0032)).length).toBeGreaterThan(1);
  });

  it('is not drawn out to every live fix while they are still there', () => {
    const segments = trailSegments([fix(0, 0), fix(1, 0.003), fix(2, 0.006)]);
    // A minute later, 40 m from where the line ends: still there.
    expect(withLivePosition(segments, fix(3, 0.00636))).toBe(segments);
  });
});

/**
 * The live end of the line, through every fix since the trail was fetched
 * (production, 2026-12-10). It ran straight from where the trail ended to the
 * marker: 1,188 m of straight line after a minute at 86 km/h, across a park
 * where the road curved.
 */
describe('withLiveFixes', () => {
  // The trail ends driving north; the road then turns east.
  const segments = trailSegments([fix(0, 0), fix(1, 0.002)]);
  const at = (seconds: number) => new Date(T0 + MINUTE + seconds * 1000).toISOString();
  const live = (seconds: number, north: number, east = 0, extra: Partial<LiveFix> = {}): LiveFix => ({
    latitude: START.latitude + north,
    longitude: START.longitude + east,
    recordedAt: at(seconds),
    accuracyMeters: 5,
    speedMetersPerSecond: 12,
    ...extra,
  });
  const CORNER = [
    live(5, 0.0025),
    live(10, 0.003),
    live(15, 0.003, 0.0005),
    live(20, 0.003, 0.001),
    live(25, 0.003, 0.0015),
  ];

  it('carries the line through every fix, so it turns the corner the road turns', () => {
    const [line] = withLiveFixes(segments, CORNER);

    expect(line!.points.slice(-5)).toEqual(CORNER.map((each) => [each.latitude, each.longitude]));
    expect(line!.points).toContainEqual([START.latitude + 0.003, START.longitude]);
    expect(line!.endedAt).toBe(at(25));
    // Where the newest position alone drew one straight line past the corner.
    expect(withLivePosition(segments, CORNER.at(-1))[0]!.points.at(-2)).toEqual([START.latitude + 0.002, START.longitude]);
  });

  it('carries a time with every point it adds, for the colours of the day', () => {
    const [line] = withLiveFixes(segments, CORNER);
    expect(line!.times!.slice(-5)).toEqual(CORNER.map((each) => Date.parse(each.recordedAt)));
  });

  it('draws a drive inside the stay radius rather than a 100 m straight line out of it', () => {
    const away = [live(3, 0.0022), live(6, 0.0024), live(9, 0.0026), live(12, 0.0028)];
    expect(withLiveFixes(segments, away)[0]!.points.slice(-4)).toEqual(
      away.map((each) => [each.latitude, each.longitude]),
    );
  });

  it('adds nothing for a phone standing still there, however many fixes it sends', () => {
    const indoors = [0.0021, 0.0026, 0.0019, 0.0024, 0.0023].map((north, index) =>
      live(10 * (index + 1), north, 0.0002, { speedMetersPerSecond: 0.4 }),
    );
    expect(withLiveFixes(segments, indoors)).toBe(segments);
    // And a moving fix a metre or two on adds nothing either.
    expect(withLiveFixes(segments, [live(2, 0.00201)])).toBe(segments);
  });

  it('takes them in any order, and passes over the old, the vague and the impossible', () => {
    const vague = live(12, 0.0031, 0.0002, { accuracyMeters: 300 });
    const jump = live(13, 0.05, 0.05);
    const old = { ...live(0, 0.0015), recordedAt: new Date(T0 + 30_000).toISOString() };
    const [line] = withLiveFixes(segments, [CORNER[3]!, vague, old, CORNER[0]!, jump, CORNER[1]!]);

    expect(line!.points.slice(2)).toEqual([CORNER[0], CORNER[1], CORNER[3]].map((each) => [each!.latitude, each!.longitude]));
  });

  it('stops at a long silence a long way off', () => {
    const quiet = TRAIL_GAP_MS / 1000 + 60;
    const [line] = withLiveFixes(segments, [CORNER[0]!, live(quiet, 0.05)]);
    expect(line!.points.at(-1)).toEqual([CORNER[0]!.latitude, CORNER[0]!.longitude]);
  });

  it('hands the trail back unchanged with nothing to add', () => {
    expect(withLiveFixes(segments, [])).toBe(segments);
    expect(withLiveFixes(segments, [null, undefined])).toBe(segments);
    expect(withLiveFixes([], CORNER)).toEqual([]);
  });
});

describe('rememberLiveFixes', () => {
  const NOW = T0 + 30 * MINUTE;
  const held = (minutesAgo: number, north = 0): LiveFix => ({
    latitude: START.latitude + north,
    longitude: START.longitude,
    recordedAt: new Date(NOW - minutesAgo * MINUTE).toISOString(),
    accuracyMeters: 5,
    speedMetersPerSecond: 10,
  });

  it('keeps each moment once, oldest first', () => {
    const remembered = rememberLiveFixes([held(2), held(1)], [held(0.5), held(1), held(1.5)], NOW);
    expect(remembered.map((each) => each.recordedAt)).toEqual([held(2), held(1.5), held(1), held(0.5)].map((each) => each.recordedAt));
  });

  it('forgets what is older than the trail could still be missing', () => {
    const remembered = rememberLiveFixes([held(LIVE_FIXES_KEEP_MS / MINUTE + 1)], [held(0)], NOW);
    expect(remembered).toEqual([held(0)]);
  });

  it('holds at most the newest few hundred', () => {
    const many = Array.from({ length: LIVE_FIXES_MAX + 50 }, (_, index) => held(index / 100));
    const remembered = rememberLiveFixes(undefined, many, NOW);
    expect(remembered).toHaveLength(LIVE_FIXES_MAX);
    expect(remembered.at(-1)!.recordedAt).toBe(held(0).recordedAt);
  });
});
