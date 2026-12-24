import { describe, expect, it } from 'vitest';

import {
  type AssignedCrew,
  type DayAnchor,
  type PlannableDay,
  type PlannableStop,
  anchorAsStop,
  anchorIdOf,
  compactGroups,
  crewKey,
  dayVisitRange,
  estimatedDriveMinutes,
  layoutEveryDay,
  nearestNeighbourOrder,
} from '../src/contracts/quarter-assignment.js';
import { monthOfQuarter, plannedVisitDaysOfQuarter } from '../src/index.js';

/** Houston-ish, so distances are realistic rather than degenerate. */
const at = (
  stopId: string,
  sequence: number,
  latitude: number,
  longitude: number,
  extra: Partial<PlannableStop> = {},
): PlannableStop => ({
  stopId,
  sequence,
  latitude,
  longitude,
  // The office plans every visit at twenty minutes (2026-09-17): eighteen fit in six hours.
  onSiteMinutes: 20,
  inspectionType: 'OCCUPIED',
  ...extra,
});

/** Consecutive days from October 1, 2026. */
const days = (count: number, technicianIds: string[], extra: Partial<PlannableDay> = {}): PlannableDay[] =>
  Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10),
    technicianIds,
    ...extra,
  }));

/** Stops a hundred metres or so apart around one corner of town, `latitude` north. */
const cluster = (prefix: string, count: number, from = 1, extra: Partial<PlannableStop> = {}, latitude = 29.76) =>
  Array.from({ length: count }, (_, index) =>
    at(`${prefix}${index + 1}`, from + index, latitude + index * 0.001, -95.37 + (index % 3) * 0.001, extra),
  );

const stopIds = (crew: AssignedCrew) => crew.stops.map((stop) => stop.stopId).sort();

/** The zones of a day's visits: '1', or '1,2' for a day across a zone line. */
const zonesOf = (crew: AssignedCrew) => [...new Set(crew.stops.map((stop) => stop.zone))].sort().join();

/** The estimated drive through a day's stops in the order given. */
const drivenMinutes = (stops: readonly PlannableStop[]) =>
  stops.slice(1).reduce((total, stop, index) => total + estimatedDriveMinutes(stops[index]!, stop), 0);

/** The longest estimated drive between two stops next to each other in a day. */
const longestLeg = (stops: readonly PlannableStop[]) =>
  Math.max(0, ...stops.slice(1).map((stop, index) => estimatedDriveMinutes(stops[index]!, stop)));

/** `count` stops in a line north, `kilometres` apart. */
const line = (prefix: string, count: number, kilometres: number) =>
  Array.from({ length: count }, (_, index) => at(`${prefix}${index + 1}`, index + 1, 29.76 + (index * kilometres) / 111.2, -95.37));

/**
 * The office's rules: "group the properties into 9 and make sure those grouping
 * is the least drive time" and never more than twenty minutes from one property
 * to the next (2026-09-19); "minimum of 9 vists maximum of 10" (2026-09-20).
 */
describe('days of nine, grouped for the least driving', () => {
  it('takes a tenth visit on a day where the properties are on top of each other', () => {
    expect(layoutEveryDay(cluster('s', 20), days(5, ['t1'])).crews.map((day) => day.stops.length)).toEqual([10, 10]);
  });

  /**
   * The office (2026-09-20), on a quarter of days of six, four, two and one:
   * "this clearly is not optimized". Twenty-four visits on top of each other are
   * three days of the same size, not two full ones and the remainder.
   */
  it('evens the days out rather than leave one of them starved', () => {
    const sizes = layoutEveryDay(cluster('s', 24), days(5, ['t1'])).crews.map((day) => day.stops.length);

    expect([...sizes].sort((one, other) => other - one)).toEqual([9, 9, 6]);
  });

  /**
   * Nine is what a day holds before it asks how near the next visit is (the
   * office, 2026-09-20). Two kilometres apart is six minutes by the estimate:
   * inside the twenty a day allows, outside the five that fills it past nine.
   */
  it('stops at nine when the next visit is further than five minutes away', () => {
    const { crews } = layoutEveryDay(line('s', 18, 2), days(5, ['t1']));

    expect(crews.map((day) => day.stops.length)).toEqual([9, 9]);
  });

  /** A leg of eighteen minutes by the estimate is inside the rule; one of twenty-one is not. */
  it('never drives more than twenty minutes from one property to the next', () => {
    const eighteen = layoutEveryDay(line('a', 9, 10), days(10, ['t1']));
    const twentyOne = layoutEveryDay(line('b', 3, 12), days(10, ['t1']));

    expect(eighteen.crews.map((day) => day.stops.length)).toEqual([9]);
    expect(twentyOne.crews.map((day) => day.stops.length)).toEqual([1, 1, 1]);
    expect(twentyOne.unplaced).toEqual([]);
  });

  it('keeps a far property off a day rather than make up the nine with it', () => {
    // Nine together, and one some fifteen kilometres north: twenty-five minutes by the estimate.
    const far = at('far', 10, 29.9, -95.37);

    const { crews } = layoutEveryDay([...cluster('s', 9), far], days(5, ['t1']));

    // The far one's day first: it is the further from downtown Houston.
    expect(crews.map((day) => stopIds(day))).toEqual([['far'], ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']]);
  });

  /** The day the office found (2026-09-19): three visits on one side of town, six on the other. */
  it('never splits a day between two parts of town', () => {
    // Twelve in one neighbourhood and six in another fifteen kilometres south, a day's worth apart.
    const north = cluster('n', 12);
    const south = cluster('s', 6, 20, {}, 29.62);

    const { crews } = layoutEveryDay([...north, ...south], days(5, ['t1']));

    for (const day of crews) expect(new Set(day.stops.map((stop) => stop.stopId[0]))).toHaveProperty('size', 1);
    expect(crews.map((day) => day.stops.length).sort()).toEqual([9, 3, 6].sort());
  });

  it('gives one or two visits left over to the day beside them rather than a day of their own', () => {
    expect(layoutEveryDay(cluster('s', 10), days(5, ['t1'])).crews.map((day) => day.stops.length)).toEqual([10]);
    // Past ten a day cannot take another, however near it is, so what is left
    // over is a day of its own -- and the day beside it keeps its nine.
    expect(layoutEveryDay(cluster('s', 11), days(5, ['t1'])).crews.map((day) => day.stops.length).sort()).toEqual([9, 2].sort());
  });

  it('keeps every leg inside the rule, with the drive it says, when the properties are scattered', () => {
    // Scattered on a fixed pseudo-random pattern, so the test is the same every run.
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const scattered = Array.from({ length: 40 }, (_, index) => at(`p${index + 1}`, index + 1, 29.6 + next() * 0.3, -95.5 + next() * 0.3));

    const { crews, unplaced } = layoutEveryDay(scattered, days(40, ['t1']));

    expect(unplaced).toEqual([]);
    for (const day of crews) {
      expect(day.stops.length).toBeLessThanOrEqual(10);
      expect(longestLeg(day.stops)).toBeLessThanOrEqual(20);
      expect(day.driveMinutes).toBeCloseTo(drivenMinutes(day.stops), 6);
    }
    expect(crews.flatMap((day) => day.stops.map((stop) => stop.stopId)).sort()).toEqual(scattered.map((stop) => stop.stopId).sort());
  });

  it('holds a day to the longest drive the plan allows between properties', () => {
    // Ten kilometres apart is eighteen minutes: inside twenty, outside fifteen.
    const limits = { maxOnSiteMinutes: 360, minStopsPerDay: 9, maxStopsPerDay: 12, maxLegMinutes: 15 };

    expect(layoutEveryDay(line('a', 3, 10), days(5, ['t1']), { limits }).crews.map((day) => day.stops.length)).toEqual([1, 1, 1]);
  });

  /** Long visits: six hours on site is eight of them, so this is where a day holds fewer than nine. */
  it('holds a day to six hours on site', () => {
    const sameBuilding = Array.from({ length: 10 }, (_, index) => at(`b${index + 1}`, index + 1, 29.76, -95.37, { onSiteMinutes: 45 }));

    const { crews } = layoutEveryDay(sameBuilding, days(5, ['t1']));

    expect(crews.map((day) => day.onSiteMinutes)).toEqual([360, 90]);
    expect(crews.map((day) => day.stops.length)).toEqual([8, 2]);
  });

  /**
   * The office (2026-09-20), looking at visits with no day: sooner a fuller day
   * than a tenancy nobody visits. Only after everything else, and still inside
   * the twenty minutes and the six hours.
   */
  it('squeezes a visit with nowhere left to go into the day that adds least driving', () => {
    // Eighteen in a line two kilometres apart -- two days of nine -- and one day to do it in.
    const { crews, unplaced } = layoutEveryDay(line('s', 18, 2), days(1, ['t1']));

    expect(crews.map((day) => day.stops.length)).toEqual([10]);
    expect(unplaced.map((entry) => entry.reason)).toEqual(Array.from({ length: 8 }, () => 'NO_CAPACITY'));
    expect(longestLeg(crews[0]!.stops)).toBeLessThanOrEqual(20);
  });

  it('never lays a day on a technician-day a coordinator already took', () => {
    const { crews } = layoutEveryDay(cluster('s', 9), days(3, ['t1']), { taken: new Set([crewKey('2026-10-01', 't1')]) });

    expect(crews.map((day) => day.date)).toEqual(['2026-10-02']);
  });

  it('numbers each day’s stops from one, in driving order', () => {
    const { crews, placed } = layoutEveryDay(cluster('s', 9), days(3, ['t1']));

    expect(placed.map((stop) => stop.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(placed.map((stop) => stop.stopId)).toEqual(crews[0]!.stops.map((stop) => stop.stopId));
  });

  it('says why a stop has no day', () => {
    expect(layoutEveryDay(cluster('s', 2), []).unplaced).toEqual([
      { stopId: 's1', reason: 'NO_WORKING_DAYS' },
      { stopId: 's2', reason: 'NO_WORKING_DAYS' },
    ]);
    expect(layoutEveryDay([at('long', 1, 29.76, -95.37, { onSiteMinutes: 400 })], days(3, ['t1'])).unplaced).toEqual([
      { stopId: 'long', reason: 'LONGER_THAN_A_DAY' },
    ]);
    expect(
      layoutEveryDay([at('hvac', 1, 29.76, -95.37, { inspectionType: 'HVAC' })], days(3, ['t1'], { qualified: { HVAC: [] } })).unplaced,
    ).toEqual([{ stopId: 'hvac', reason: 'NO_QUALIFIED_TECHNICIAN' }]);
    // A day and a fifth of visits, and one day to put them on.
    const sameBuilding = Array.from({ length: 13 }, (_, index) => at(`b${index + 1}`, index + 1, 29.76, -95.37, { onSiteMinutes: 20 }));
    const { unplaced } = layoutEveryDay(sameBuilding, days(1, ['t1']));
    expect(unplaced).toHaveLength(3);
    expect(new Set(unplaced.map((entry) => entry.reason))).toEqual(new Set(['NO_CAPACITY']));
  });

  it('reports demand against capacity in minutes', () => {
    expect(layoutEveryDay(cluster('s', 4), days(2, ['t1', 't2'])).capacity).toEqual({
      stops: 4,
      onSiteMinutes: 80,
      availableMinutes: 4 * 360,
    });
  });
});

/**
 * The office's rules (2026-09-18): the whole crew every planned day, from the
 * quarter's first, until every visit has a day -- a zone each a week.
 */
describe('the whole crew, every day, until the visits are done', () => {
  const zones = { '1': 'moses', '2': 'kevin', '3': 'emanuel' };
  const crew = ['moses', 'kevin', 'emanuel'];

  it('gives every crew member a day on each day from the first, until nothing is left', () => {
    const stops = [
      ...cluster('a', 30, 1, { zone: '1' }),
      ...cluster('b', 30, 40, { zone: '2' }, 29.96),
      ...cluster('c', 30, 80, { zone: '3' }, 29.56),
    ];

    const { crews, unplaced } = layoutEveryDay(stops, days(10, crew, { zoneTechnicians: zones }));

    expect(unplaced).toEqual([]);
    expect(crews.map((day) => `${day.date} ${day.technicianId} ${day.stops.length}`)).toEqual([
      '2026-10-01 emanuel 10',
      '2026-10-01 kevin 10',
      '2026-10-01 moses 10',
      '2026-10-02 emanuel 10',
      '2026-10-02 kevin 10',
      '2026-10-02 moses 10',
      '2026-10-03 emanuel 10',
      '2026-10-03 kevin 10',
      '2026-10-03 moses 10',
    ]);
  });

  /**
   * The office (2026-10-03): "zone 1 today, tomorrow should be zone 2 then zone
   * 3 then zone 4 then back to zone 1". It was a zone a week before.
   */
  it('moves a crew member on a zone a day, round the circle', () => {
    const stops = [
      ...cluster('a', 18, 1, { zone: '1' }),
      ...cluster('b', 18, 30, { zone: '2' }, 29.96),
      ...cluster('c', 18, 60, { zone: '3' }, 29.56),
      ...cluster('d', 18, 90, { zone: '4' }, 29.66),
    ];

    const { crews } = layoutEveryDay(stops, days(8, ['moses'], { zoneTechnicians: { '1': 'moses' } }));

    expect(crews.map(zonesOf)).toEqual(['1', '2', '3', '4', '1', '2', '3', '4']);
  });

  it('starts each crew member in their zone for the day, and moves them all on together', () => {
    const stops = [
      ...cluster('a', 27, 1, { zone: '1' }),
      ...cluster('b', 27, 30, { zone: '2' }, 29.96),
      ...cluster('c', 27, 60, { zone: '3' }, 29.56),
    ];

    const { crews } = layoutEveryDay(stops, days(3, crew, { zoneTechnicians: zones }));

    const zoneOn = (date: string, technicianId: string) =>
      zonesOf(crews.find((day) => day.date === date && day.technicianId === technicianId)!);
    expect(crew.map((technicianId) => ['2026-10-01', '2026-10-02', '2026-10-03'].map((date) => zoneOn(date, technicianId)))).toEqual([
      ['1', '2', '3'],
      ['2', '3', '1'],
      ['3', '1', '2'],
    ]);
  });

  /** Rather than a second day running in the zone after it. */
  it('passes a zone with nothing left: 1, 2, 4, 1 once zone 3 is done', () => {
    const stops = [
      ...cluster('a', 27, 1, { zone: '1' }),
      ...cluster('b', 27, 30, { zone: '2' }, 29.96),
      ...cluster('c', 9, 60, { zone: '3' }, 29.56),
      ...cluster('d', 27, 70, { zone: '4' }, 29.66),
    ];

    const { crews } = layoutEveryDay(stops, days(12, ['moses'], { zoneTechnicians: { '1': 'moses' } }));

    expect(crews.map(zonesOf)).toEqual(['1', '2', '3', '4', '1', '2', '4', '1', '2', '4']);
  });

  it('never sends two crew members into one zone while another has work', () => {
    // Zone 3 is one day's work, so the two catch each other up once it is done.
    const stops = [
      ...cluster('a', 36, 1, { zone: '1' }),
      ...cluster('b', 36, 40, { zone: '2' }, 29.96),
      ...cluster('c', 9, 80, { zone: '3' }, 29.56),
    ];

    const { crews, unplaced } = layoutEveryDay(
      stops,
      days(8, ['moses', 'kevin'], { zoneTechnicians: { '1': 'moses', '2': 'kevin' } }),
    );

    expect(unplaced).toEqual([]);
    for (const date of new Set(crews.map((day) => day.date))) {
      const zonesThatDay = crews.filter((day) => day.date === date).map(zonesOf);
      expect(new Set(zonesThatDay).size).toBe(zonesThatDay.length);
    }
  });

  /**
   * The office (2026-10-03): "we schedule them from the furthest to the closest
   * marking Houston the closest". Last quarter's order only breaks a tie now.
   */
  it('takes a zone’s groups from the furthest from downtown Houston in, whatever last quarter’s order', () => {
    const near = cluster('near', 9, 1, { zone: '1' }, 29.78);
    const middle = cluster('middle', 9, 10, { zone: '1' }, 29.88);
    const far = cluster('far', 9, 19, { zone: '1' }, 29.98);
    const rotation = {
      position: new Map([...near, ...middle, ...far].map((stop, index): [string, number] => [stop.stopId, index])),
    };

    const { crews } = layoutEveryDay([...near, ...middle, ...far], days(5, ['moses'], { zoneTechnicians: { '1': 'moses' } }), {
      rotation,
    });

    expect(crews.map((day) => [...new Set(day.stops.map((stop) => stop.stopId.replace(/\d+$/, '')))].join())).toEqual([
      'far',
      'middle',
      'near',
    ]);
  });

  it('gives a crew member with no zone that day a day all the same', () => {
    const { crews } = layoutEveryDay(
      cluster('a', 18, 1, { zone: '1' }),
      days(3, ['moses', 'kevin'], { zoneTechnicians: { '1': 'moses' } }),
    );

    expect(crews.filter((day) => day.date === '2026-10-01').map((day) => day.technicianId).sort()).toEqual(['kevin', 'moses']);
  });
});

/**
 * The office (2026-09-18): "we will still follow the zoning but if there's a
 * property that is near ... like 5 mins away then let's add it to the group also."
 */
describe('a property near another zone’s day', () => {
  const owners = { zoneTechnicians: { '1': 'moses', '2': 'kevin' } };
  const home = cluster('home', 8, 1, { zone: '1' });
  const kevins = cluster('k', 8, 20, { zone: '2' }, 29.96);

  it('joins the day within five minutes of it, whatever zone it is in', () => {
    // Half a kilometre north of Moses's visits, and in Kevin's zone.
    const neighbour = at('neighbour', 30, 29.7735, -95.37, { zone: '2' });

    const { crews } = layoutEveryDay([...home, ...kevins, neighbour], days(3, ['moses', 'kevin'], owners));

    expect(stopIds(crews.find((day) => day.technicianId === 'moses')!)).toContain('neighbour');
  });

  it('goes to its own zone’s day when that is within twenty minutes', () => {
    // Twelve kilometres north of Moses's visits and eight south of Kevin's.
    const between = at('between', 30, 29.88, -95.37, { zone: '2' });

    const { crews } = layoutEveryDay([...home, ...kevins, between], days(3, ['moses', 'kevin'], owners));

    expect(stopIds(crews.find((day) => day.technicianId === 'moses')!)).not.toContain('between');
    expect(stopIds(crews.find((day) => day.technicianId === 'kevin')!)).toContain('between');
  });

  it('joins the other zone’s day as one left over, when its own zone has none within twenty minutes', () => {
    // Five kilometres north of Moses's visits, and sixteen south of Kevin's: a day of its own otherwise.
    const alone = at('alone', 30, 29.81, -95.37, { zone: '2' });

    const { crews } = layoutEveryDay([...home, ...kevins, alone], days(3, ['moses', 'kevin'], owners));

    expect(crews).toHaveLength(2);
    expect(stopIds(crews.find((day) => day.technicianId === 'moses')!)).toContain('alone');
  });
});

/** Zone 5 is some 200 km from the office (2026-09-18): "a 3-day trip for one person". */
describe('a zone too far for a day’s drive', () => {
  /** Nacogdoches-ish, 30 visits on top of each other: three days of ten. */
  const far = Array.from({ length: 30 }, (_, index) =>
    at(`far${index + 1}`, 100 + index, 31.6 + (index % 6) * 0.004, -94.65 + Math.floor(index / 6) * 0.004, { zone: '5' }),
  );
  const local = cluster('local', 9, 1, { zone: '1' });
  const owners = { zoneTechnicians: { '1': 'moses' } };

  it('is a trip of back-to-back days for the first of the crew, as everybody sets out from the office', () => {
    const { crews, unplaced } = layoutEveryDay([...local, ...far], days(10, ['moses', 'kevin'], owners), {
      tripZones: ['5'],
    });

    expect(unplaced).toEqual([]);
    const trip = crews.filter((day) => day.trip);
    expect(trip.map((day) => `${day.date} ${day.technicianId} day ${day.trip!.day} of ${day.trip!.days}`)).toEqual([
      '2026-10-01 moses day 1 of 3',
      '2026-10-02 moses day 2 of 3',
      '2026-10-03 moses day 3 of 3',
    ]);
    for (const day of trip) {
      expect(day.stops).toHaveLength(10);
      expect(day.stops.every((stop) => stop.zone === '5')).toBe(true);
    }
    // Nobody else's days go near it.
    expect(crews.filter((day) => !day.trip).flatMap((day) => day.stops).some((stop) => stop.zone === '5')).toBe(false);
  });

  it('goes on days in a row, never across a weekend or a closed day', () => {
    const planned = ['2026-10-01', '2026-10-06', '2026-10-07', '2026-10-08'].map((date) => ({
      date,
      technicianIds: ['moses', 'kevin'],
      ...owners,
    }));

    const { crews } = layoutEveryDay([...local, ...far], planned, { tripZones: ['5'] });

    // 1 October is on its own: the trip needs three days in a row.
    expect(crews.filter((day) => day.trip).map((day) => day.date)).toEqual(['2026-10-06', '2026-10-07', '2026-10-08']);
  });

  it('says so when no run of days in a row is free for anyone', () => {
    const { unplaced } = layoutEveryDay(far, days(1, ['moses', 'kevin'], owners), { tripZones: ['5'] });

    expect(unplaced).toHaveLength(30);
    expect(new Set(unplaced.map((entry) => entry.reason))).toEqual(new Set(['NO_TRIP_DAYS']));
  });
});

/**
 * The office (2026-09-17): move-outs are Moses's, and "we should be doing TBPs
 * around those". A move-out is the anchor of its day.
 */
describe('days built around a move-out', () => {
  const moveOut = (id: string, date: string, latitude: number, extra: Partial<DayAnchor> = {}): DayAnchor => ({
    id,
    date,
    technicianId: 'moses',
    latitude,
    longitude: -95.37,
    onSiteMinutes: 60,
    ...extra,
  });
  /** Moses has zone 1 every day, and Kevin zone 2. */
  const zoned = (count: number) => days(count, ['moses', 'kevin'], { zoneTechnicians: { '1': 'moses', '2': 'kevin' } });
  const north = cluster('n', 9, 1, { zone: '1' });
  /** Kevin's zone, some twenty kilometres south, where the move-out is. */
  const south = cluster('s', 12, 10, { zone: '2' }, 29.56);

  it('gives the move-out’s day the visits nearest it, whatever zone they are in', () => {
    const { crews, skippedAnchors, unplaced } = layoutEveryDay([...north, ...south], zoned(10), {
      anchors: [moveOut('move-out-1', '2026-10-01', 29.56)],
    });

    const anchored = crews.find((day) => day.anchors?.length)!;
    expect(skippedAnchors).toEqual([]);
    expect(unplaced).toEqual([]);
    expect(anchored).toMatchObject({ date: '2026-10-01', technicianId: 'moses' });
    expect(anchored.anchors!.map((anchor) => anchor.id)).toEqual(['move-out-1']);
    // Kevin's zone that day, because that is where the move-out is.
    expect(new Set(anchored.stops.map((stop) => stop.zone))).toEqual(new Set(['2']));
  });

  it('counts the move-out’s hour on site, and fills the rest of the day around it', () => {
    const { crews } = layoutEveryDay([...north, ...south], zoned(10), { anchors: [moveOut('move-out-1', '2026-10-01', 29.56)] });

    const anchored = crews.find((day) => day.anchors?.length)!;
    // Six besides the move-out, and more while they are on its doorstep -- to six hours on site.
    expect(anchored.stops.length).toBeGreaterThanOrEqual(6);
    expect(anchored.onSiteMinutes).toBe(60 + anchored.stops.length * 20);
    expect(anchored.onSiteMinutes).toBeLessThanOrEqual(360);
    expect(anchored.stops.every((stop) => anchorIdOf(stop) === null)).toBe(true);
  });

  it('takes three visits fewer for each move-out or move-in on the day', () => {
    const on = (count: number) =>
      layoutEveryDay([...north, ...south], zoned(10), {
        anchors: Array.from({ length: count }, (_, index) =>
          moveOut(`booked-${index}`, '2026-10-01', 29.56, index % 2 ? { kind: 'MOVE_IN' } : {}),
        ),
      }).crews.find((day) => day.anchors?.length)!;

    // Each takes an hour on site, so what is left of the six hours settles the rest.
    for (const count of [2, 3, 4]) {
      const day = on(count);
      expect(day.stops.length).toBeLessThanOrEqual(Math.max(0, 10 - 3 * count));
      expect(day.onSiteMinutes).toBeLessThanOrEqual(360);
    }
  });

  it('puts nine visits on a day and allows ten, three fewer at each end for each', () => {
    const limits = { maxOnSiteMinutes: 360, minStopsPerDay: 9, maxStopsPerDay: 10 };

    expect([0, 1, 2, 3, 4, 5].map((anchors) => dayVisitRange(limits, anchors))).toEqual([
      { min: 9, max: 10 },
      { min: 6, max: 7 },
      { min: 3, max: 4 },
      { min: 0, max: 1 },
      { min: 0, max: 0 },
      { min: 0, max: 0 },
    ]);
  });

  it('takes no visit further than the office allows from the move-out', () => {
    // The move-out twenty kilometres south of every visit.
    const { crews } = layoutEveryDay(north, zoned(10), { anchors: [moveOut('move-out-1', '2026-10-01', 29.56)] });

    expect(crews.find((day) => day.anchors?.length)).toMatchObject({ date: '2026-10-01', stops: [], onSiteMinutes: 60 });
  });

  it('keeps a move-out’s day after the visits are done, with the move-out alone', () => {
    const { crews } = layoutEveryDay(north, zoned(10), { anchors: [moveOut('move-out-1', '2026-10-08', 29.76)] });

    expect(crews.find((day) => day.anchors?.length)).toMatchObject({ date: '2026-10-08', stops: [], onSiteMinutes: 60 });
  });

  it('says why a move-out has no day built around it', () => {
    const { crews, skippedAnchors } = layoutEveryDay(north, zoned(3), {
      anchors: [
        moveOut('on-no-planned-day', '2026-11-30', 29.76),
        moveOut('not-working', '2026-10-01', 29.76, { technicianId: 'amy' }),
        moveOut('taken', '2026-10-02', 29.76),
      ],
      taken: new Set([crewKey('2026-10-02', 'moses')]),
    });

    expect(skippedAnchors).toEqual([
      { anchorId: 'not-working', reason: 'TECHNICIAN_NOT_WORKING' },
      { anchorId: 'taken', reason: 'DAY_TAKEN' },
      { anchorId: 'on-no-planned-day', reason: 'NOT_A_PLANNED_DAY' },
    ]);
    expect(crews.some((day) => day.anchors?.length)).toBe(false);
  });

  it('routes a move-out or move-in as a stop of its day, told apart from the visits', () => {
    const stop = anchorAsStop(moveOut('move-out-1', '2026-10-03', 29.56));

    expect(stop).toMatchObject({ latitude: 29.56, onSiteMinutes: 60, zone: null, inspectionType: 'MOVE_OUT' });
    expect(anchorIdOf(stop)).toBe('move-out-1');
    expect(anchorIdOf(north[0]!)).toBeNull();
    expect(anchorAsStop(moveOut('move-in-1', '2026-10-03', 29.56, { kind: 'MOVE_IN' })).inspectionType).toBe('MOVE_IN');
  });
});

/**
 * The office (2026-09-20): "if a technician can finish the visits as early as
 * possible that's good, if they can finish it in a month then that's good, we
 * don't realy need to fill out all the month on each quarter". Before that a
 * quarter was laid out a month at a time, each visit in the month it had last
 * quarter (2026-09-18), which left the end of every month a handful of visits.
 */
describe('the quarter finished as early as the crew can', () => {
  /** Every weekday of Q4 2026, for one technician. */
  const quarter = Array.from({ length: 92 }, (_, index) => new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10))
    .filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()))
    .map((date) => ({ date, technicianIds: ['t1'] }));

  it('knows the month of the quarter a day is in', () => {
    expect(['2026-07-31', '2026-08-01', '2026-09-30', '2026-10-01', '2026-12-31'].map(monthOfQuarter)).toEqual([1, 2, 3, 1, 3]);
  });

  it('fills the first days of the quarter and leaves the rest of it empty', () => {
    const stops = [
      ...cluster('july', 9, 1, { month: 1 }),
      ...cluster('august', 9, 10, { month: 2 }, 29.86),
      ...cluster('september', 9, 20, { month: 3 }, 29.96),
    ];

    const result = layoutEveryDay(stops, quarter);

    expect(result.unplaced).toEqual([]);
    expect(result.crews.map((day) => day.date)).toEqual(['2026-10-01', '2026-10-02', '2026-10-05']);
  });

  /**
   * The furthest from downtown Houston first, whatever month of last quarter a
   * property was visited in (the office, 2026-10-03). Before, the quarter was
   * walked in last quarter's order -- July's before September's -- only sooner.
   */
  it('takes the furthest first, whatever month of last quarter it was visited in', () => {
    const stops = [
      ...cluster('september', 9, 1, { month: 3 }, 29.96),
      ...cluster('july', 9, 10, { month: 1 }),
    ];

    const result = layoutEveryDay(stops, quarter);

    const dayOf = (stopId: string) => result.placed.find((placed) => placed.stopId === stopId)!.date;
    expect(dayOf('september1') < dayOf('july1')).toBe(true);
  });

  it('builds the days around the move-outs on them, wherever in the quarter they fall', () => {
    const anchor = (id: string, date: string): DayAnchor => ({ id, date, technicianId: 't1', latitude: 29.76, longitude: -95.37, onSiteMinutes: 60 });

    const result = layoutEveryDay(cluster('july', 9, 1, { month: 1 }), quarter, {
      anchors: [anchor('october-move-out', '2026-10-01'), anchor('november-move-out', '2026-11-03')],
    });

    expect(result.crews.map((day) => [day.date, day.anchors?.map((one) => one.id) ?? [], day.stops.length])).toEqual([
      ['2026-10-01', ['october-move-out'], 7],
      ['2026-10-02', [], 2],
      ['2026-11-03', ['november-move-out'], 0],
    ]);
    expect(result.skippedAnchors).toEqual([]);
  });

  /** The office (2026-09-19): "for the q4 we can start as early as september". */
  it('lays the visits out from a start before the quarter', () => {
    const q4 = { year: 2026, quarter: 4 as const };
    const planned = plannedVisitDaysOfQuarter(q4, [], '2026-09-21').map((date) => ({ date, technicianIds: ['t1'] }));
    const stops = [...cluster('july', 18, 1, { month: 1 }), ...cluster('august', 9, 20, { month: 2 }, 29.86)];

    const result = layoutEveryDay(stops, planned, { quarter: q4 });

    expect(result.crews.map((day) => `${day.date} ${day.stops.length}`)).toEqual([
      '2026-09-21 9',
      '2026-09-22 9',
      '2026-09-23 9',
    ]);
  });
});

/**
 * The office's own groups, from a group template (2026-09-30): "we want to have
 * the best property grouping", made by hand on the map and saved. A quarter
 * built from one takes its groups as its days.
 */
describe('a quarter built from the office’s own groups', () => {
  const ids = (stops: readonly PlannableStop[]) => stops.map((stop) => stop.stopId);
  const ofDay = (crew: AssignedCrew) => crew.stops.map((stop) => stop.stopId);

  it('keeps each group whole, a day each, in the order it was drawn', () => {
    // Eleven on top of each other: the planner itself would stop at ten.
    const west = cluster('w', 11, 1, {}, 29.76);
    const east = cluster('e', 9, 20, {}, 29.9);
    const drawn = [[...ids(west)].reverse(), ids(east)];

    const { crews, unplaced } = layoutEveryDay([...west, ...east], days(5, ['moses']), { presetGroups: drawn });

    expect(unplaced).toEqual([]);
    expect(crews).toHaveLength(2);
    expect(crews.map(ofDay)).toEqual(expect.arrayContaining(drawn));
    expect(crews.map((day) => day.preset).sort()).toEqual([0, 1]);
  });

  /** Its zone decides only whether it goes on a trip: a template's days go by number, not by zone (2026-12-24). */
  it('counts a group crossing a zone line as the zone most of it is in', () => {
    const mixed = [...cluster('a', 7, 1, { zone: '5' }), ...cluster('b', 3, 10, { zone: '1' }, 29.768)];
    const other = [...cluster('c', 3, 20, { zone: '5' }, 29.9), ...cluster('d', 7, 30, { zone: '1' }, 29.903)];

    const { crews } = layoutEveryDay([...mixed, ...other], days(3, ['moses']), {
      tripZones: ['5'],
      presetGroups: [ids(mixed), ids(other)],
    });

    expect(crews.map((day) => [day.preset, day.trip?.zone])).toEqual([
      [0, '5'],
      [1, undefined],
    ]);
  });

  it('puts a visit in no group into the group it adds least driving to', () => {
    const group = cluster('g', 9);
    const added = at('new', 50, 29.7605, -95.3705);

    const { crews } = layoutEveryDay([...group, added], days(5, ['moses']), { presetGroups: [ids(group)] });

    expect(crews).toHaveLength(1);
    expect(stopIds(crews[0]!)).toContain('new');
    expect(crews[0]!.preset).toBe(0);
  });

  it('makes a day of its own from a day’s worth of visits in no group', () => {
    const group = cluster('g', 9);
    // Twenty-odd kilometres north: too far to join, and nine of them.
    const newArea = cluster('n', 9, 30, {}, 29.96);

    const { crews, unplaced } = layoutEveryDay([...group, ...newArea], days(5, ['moses']), { presetGroups: [ids(group)] });

    expect(unplaced).toEqual([]);
    expect(crews.map((day) => [day.preset, day.stops.length])).toEqual(
      expect.arrayContaining([
        [0, 9],
        [undefined, 9],
      ]),
    );
  });

  /**
   * The office (2026-10-15): "should respect the group template we create not
   * make an own rule ... some group became 1 property only". A property far
   * from every group, or with every group at its target, joins the group it
   * adds least driving to -- never a day of one.
   */
  it('puts a property far from every group into the nearest one rather than a day of its own', () => {
    const group = cluster('g', 9);
    const alone = at('alone', 60, 30.2, -95.37);

    const { crews, unplaced } = layoutEveryDay([...group, alone], days(5, ['moses']), { presetGroups: [ids(group)] });

    expect(unplaced).toEqual([]);
    expect(crews).toHaveLength(1);
    expect(stopIds(crews[0]!)).toContain('alone');
    expect(crews[0]!.preset).toBe(0);
  });

  it('puts a visit into a group already at its target rather than a day of its own', () => {
    const north = cluster('n', 9);
    const south = cluster('s', 9, 20, {}, 29.7);
    const extra = at('extra', 50, 29.7605, -95.3705);

    const { crews } = layoutEveryDay([...north, ...south, extra], days(5, ['moses']), {
      presetGroups: [ids(north), ids(south)],
      // Both drawn to hold nine, and both full.
      presetTargets: [9, 9],
    });

    expect(crews).toHaveLength(2);
    expect(crews.every((day) => day.preset !== undefined)).toBe(true);
    // The nearer group took it.
    expect(stopIds(crews.find((day) => day.preset === 0)!)).toContain('extra');
  });

  it('takes the last visits off a group that would run past six hours on site', () => {
    // Twenty visits of twenty minutes is 400 minutes; eighteen is the six hours.
    const long = cluster('l', 20);

    const { crews, unplaced } = layoutEveryDay(long, days(5, ['moses']), { presetGroups: [ids(long)] });

    expect(unplaced).toEqual([]);
    const drawn = crews.find((day) => day.preset === 0)!;
    expect(ofDay(drawn)).toEqual(ids(long).slice(0, 18));
    expect(crews.flatMap(ofDay).sort()).toEqual(ids(long).sort());
  });

  it('ignores a stop the quarter does not have, and a stop named twice stays in its first group', () => {
    const group = cluster('g', 9);

    const { crews, unplaced } = layoutEveryDay(group, days(5, ['moses']), {
      presetGroups: [['gone', ...ids(group)], [ids(group)[0]!]],
    });

    expect(unplaced).toEqual([]);
    expect(crews.map(ofDay)).toEqual([ids(group)]);
  });

  describe('with a move-out', () => {
    const moveOut: DayAnchor = {
      id: 'move-out-1',
      date: '2026-10-01',
      technicianId: 'moses',
      latitude: 29.56,
      longitude: -95.37,
      onSiteMinutes: 60,
    };
    const north = cluster('n', 9, 1, { zone: '1' });
    const south = cluster('s', 10, 10, { zone: '2' }, 29.56);

    /**
     * Whole since 2026-10-15 ("should respect the group template we create not
     * make an own rule"): it used to give up three visits for the move-out.
     */
    it('takes the group nearest it, whole, with the move-out', () => {
      const { crews, unplaced } = layoutEveryDay([...north, ...south], days(5, ['moses']), {
        anchors: [moveOut],
        presetGroups: [ids(north), ids(south)],
      });

      expect(unplaced).toEqual([]);
      const anchored = crews.find((day) => day.anchors?.length)!;
      expect(anchored.preset).toBe(1);
      expect(ofDay(anchored).sort()).toEqual(ids(south).sort());
      // Two days, each one of the office's groups: nothing given up, nothing made.
      expect(crews).toHaveLength(2);
      expect(crews.every((day) => day.preset !== undefined)).toBe(true);
    });

    it('gives up only what the move-out’s six hours cannot hold', () => {
      // Sixteen visits of twenty minutes and an hour's move-out: fifteen fit.
      const big = cluster('b', 16, 10, { zone: '2' }, 29.56);

      const { crews, unplaced } = layoutEveryDay(big, days(5, ['moses']), {
        anchors: [moveOut],
        presetGroups: [ids(big)],
      });

      expect(unplaced).toEqual([]);
      expect(crews.find((day) => day.anchors?.length)!.stops).toHaveLength(15);
      expect(crews.flatMap(ofDay).sort()).toEqual(ids(big).sort());
    });

    it('keeps its day with the move-out alone once every group has a day', () => {
      const planned: PlannableDay[] = [
        { date: '2026-10-01', technicianIds: ['kevin'] },
        { date: '2026-10-02', technicianIds: ['moses'] },
      ];

      const { crews, unplaced } = layoutEveryDay(north, planned, {
        anchors: [{ ...moveOut, date: '2026-10-02' }],
        presetGroups: [ids(north)],
      });

      expect(unplaced).toEqual([]);
      expect(crews.map((day) => [day.date, day.technicianId, day.stops.length, day.anchors?.length ?? 0])).toEqual([
        ['2026-10-01', 'kevin', 9, 0],
        ['2026-10-02', 'moses', 0, 1],
      ]);
    });
  });

  /**
   * The office (2026-12-24): "the first day should start from group 1 cause
   * right now I rebuilded it but it start at the top group 43". A template's
   * groups were handed out as the planner's own are -- the zone round the
   * circle, then the furthest from downtown -- so the northernmost went first.
   */
  describe('in number order', () => {
    /** Groups of nine, each further north than the one before it: the last is furthest from downtown. */
    const northward = Array.from({ length: 5 }, (_, index) =>
      cluster(`g${index + 1}-`, 9, index * 9 + 1, { zone: String((index % 4) + 1) }, 29.8 + index * 0.1),
    );
    const byDay = (crews: readonly AssignedCrew[]) => crews.map((day) => [day.date.slice(5), day.technicianId, day.preset]);

    it('starts at group 1 and goes on by number, whatever the zone or how far out', () => {
      const { crews, unplaced } = layoutEveryDay(northward.flat(), days(6, ['moses']), { presetGroups: northward.map(ids) });

      expect(unplaced).toEqual([]);
      expect(byDay(crews)).toEqual([
        ['10-01', 'moses', 0],
        ['10-02', 'moses', 1],
        ['10-03', 'moses', 2],
        ['10-04', 'moses', 3],
        ['10-05', 'moses', 4],
      ]);
    });

    it('gives the next numbers to the crew in its order each day', () => {
      const { crews } = layoutEveryDay(
        northward.flat(),
        days(3, ['moses', 'kevin', 'emanuel'], { zoneTechnicians: { '1': 'emanuel', '2': 'moses', '3': 'kevin' } }),
        { presetGroups: northward.map(ids) },
      );

      expect(byDay(crews)).toEqual(
        expect.arrayContaining([
          ['10-01', 'moses', 0],
          ['10-01', 'kevin', 1],
          ['10-01', 'emanuel', 2],
          ['10-02', 'moses', 3],
          ['10-02', 'kevin', 4],
        ]),
      );
      expect(crews).toHaveLength(5);
    });

    it('leaves days made from visits in no group for after the last number', () => {
      // Further out than any group, and a day's worth of its own.
      const own = cluster('own', 9, 200, { zone: '1' }, 30.4);

      const { crews } = layoutEveryDay([...own, ...northward.flat()], days(8, ['moses']), { presetGroups: northward.map(ids) });

      expect(crews.map((day) => day.preset)).toEqual([0, 1, 2, 3, 4, undefined]);
    });

    it('still gives a move-out’s day the group nearest it, and goes on by number around it', () => {
      const moveOut: DayAnchor = {
        id: 'move-out-1',
        date: '2026-10-02',
        technicianId: 'moses',
        // Beside group 5.
        latitude: 30.2,
        longitude: -95.37,
        onSiteMinutes: 60,
      };

      const { crews } = layoutEveryDay(northward.flat(), days(6, ['moses']), {
        anchors: [moveOut],
        presetGroups: northward.map(ids),
      });

      expect(crews.map((day) => day.preset)).toEqual([0, 4, 1, 2, 3]);
    });
  });

  /**
   * Q1 2027 on production (2026-12-24): a move-out 157 km from the nearest
   * visit of the quarter took a whole group of nine, with 218 minutes of
   * driving between them and the drive home on top. The office: "Give it its
   * own day".
   */
  describe('a move-out too far from every group', () => {
    const groups = Array.from({ length: 3 }, (_, index) => cluster(`g${index + 1}-`, 9, index * 9 + 1, {}, 29.8 + index * 0.1));
    const presetGroups = groups.map(ids);
    const moveOut = (id: string, latitude: number, date = '2026-10-02'): DayAnchor => ({
      id,
      date,
      technicianId: 'moses',
      latitude,
      longitude: -95.37,
      onSiteMinutes: 60,
    });
    /** Some 145 km north of the last group. */
    const FAR = 31.3;
    const presetsOf = (crews: readonly AssignedCrew[]) => crews.map((day) => day.preset);

    it('has the day to itself, and the groups go on by number the day after', () => {
      const { crews, unplaced, skippedAnchors } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        anchors: [moveOut('far', FAR)],
        presetGroups,
        anchorReachMinutes: 90,
      });

      expect(presetsOf(crews)).toEqual([0, undefined, 1, 2]);
      expect(crews[1]).toMatchObject({ date: '2026-10-02', stops: [], onSiteMinutes: 60, driveMinutes: 0 });
      expect(crews[1]!.anchors!.map((anchor) => anchor.id)).toEqual(['far']);
      // Nobody goes without a visit for it.
      expect(unplaced).toEqual([]);
      expect(skippedAnchors).toEqual([]);
      expect(crews.flatMap((day) => day.stops)).toHaveLength(27);
    });

    it('takes its nearest group up to the limit, and not past it', () => {
      const minutes = Math.min(...groups[2]!.map((stop) => estimatedDriveMinutes({ latitude: 30.4, longitude: -95.37 }, stop)));
      const withReach = (anchorReachMinutes: number) =>
        presetsOf(
          layoutEveryDay(groups.flat(), days(6, ['moses']), {
            anchors: [moveOut('edge', 30.4)],
            presetGroups,
            anchorReachMinutes,
          }).crews,
        );

      expect(withReach(minutes)).toEqual([0, 2, 1]);
      expect(withReach(minutes - 0.01)).toEqual([0, undefined, 1, 2]);
    });

    it('keeps the visits off a day that has a near move-out as well', () => {
      const { crews } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        // One beside group 1, and one that takes the day whatever else is on it.
        anchors: [moveOut('near', 29.8), moveOut('far', FAR)],
        presetGroups,
        anchorReachMinutes: 90,
      });

      expect(presetsOf(crews)).toEqual([0, undefined, 1, 2]);
      expect(crews[1]).toMatchObject({ stops: [], onSiteMinutes: 120 });
    });

    it('leaves the others out that day their groups', () => {
      const { crews } = layoutEveryDay(groups.flat(), days(3, ['moses', 'kevin']), {
        anchors: [moveOut('far', FAR, '2026-10-01')],
        presetGroups,
        anchorReachMinutes: 90,
      });

      expect(crews.map((day) => [day.date.slice(5), day.technicianId, day.preset])).toEqual([
        ['10-01', 'kevin', 0],
        ['10-01', 'moses', undefined],
        ['10-02', 'kevin', 2],
        ['10-02', 'moses', 1],
      ]);
    });

    it('still takes the group the office chose for its date', () => {
      const { crews } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        anchors: [moveOut('far', FAR)],
        presetGroups,
        presetDates: new Map([[2, '2026-10-02']]),
        anchorReachMinutes: 90,
      });

      expect(presetsOf(crews)).toEqual([0, 2, 1]);
      expect(crews[1]!.stops).toHaveLength(9);
    });
  });

  /**
   * The office (2026-12-24): "make a calendar on the rebuild where we can
   * manually click the dates for the groups too if we have to".
   */
  describe('with dates the office chose', () => {
    const groups = Array.from({ length: 5 }, (_, index) => cluster(`g${index + 1}-`, 9, index * 9 + 1, {}, 29.8 + index * 0.1));
    const presetGroups = groups.map(ids);
    const onDay = (crews: readonly AssignedCrew[]) =>
      Object.fromEntries(crews.map((day) => [`${day.date.slice(5)} ${day.technicianId}`, day.preset]));

    it('puts a group on its date and the rest round it by number', () => {
      const { crews, unplaced } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        presetGroups,
        presetDates: new Map([[4, '2026-10-02']]),
      });

      expect(unplaced).toEqual([]);
      expect(crews.map((day) => day.preset)).toEqual([0, 4, 1, 2, 3]);
    });

    it('holds a group for a later date, and the days between stay empty', () => {
      const { crews } = layoutEveryDay(groups.flat(), days(10, ['moses']), {
        presetGroups,
        presetDates: new Map([[0, '2026-10-09']]),
      });

      expect(onDay(crews)).toEqual({ '10-01 moses': 1, '10-02 moses': 2, '10-03 moses': 3, '10-04 moses': 4, '10-09 moses': 0 });
    });

    it('takes as many on one date as people go out', () => {
      const { crews } = layoutEveryDay(groups.flat(), days(3, ['moses', 'kevin']), {
        presetGroups,
        presetDates: new Map([
          [3, '2026-10-01'],
          [4, '2026-10-01'],
        ]),
      });

      expect(onDay(crews)).toEqual({ '10-01 moses': 3, '10-01 kevin': 4, '10-02 moses': 0, '10-02 kevin': 1, '10-03 moses': 2 });
    });

    it('lets a group its date has no room for go by number instead', () => {
      const { crews, unplaced } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        presetGroups,
        presetDates: new Map([
          [3, '2026-10-01'],
          // Nobody is left on the 1st, and the 30th is no day of the plan.
          [4, '2026-10-01'],
          [2, '2026-10-30'],
        ]),
      });

      expect(unplaced).toEqual([]);
      expect(crews.map((day) => day.preset)).toEqual([3, 0, 1, 2, 4]);
    });

    it('keeps the date over a move-out’s nearest group, and the move-out stays on the day', () => {
      const moveOut: DayAnchor = {
        id: 'move-out-1',
        date: '2026-10-01',
        technicianId: 'moses',
        // Beside group 1.
        latitude: 29.8,
        longitude: -95.37,
        onSiteMinutes: 60,
      };

      const { crews } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        anchors: [moveOut],
        presetGroups,
        presetDates: new Map([[2, '2026-10-01']]),
      });

      expect(crews.map((day) => day.preset)).toEqual([2, 0, 1, 3, 4]);
      expect(crews[0]!.anchors).toHaveLength(1);
    });

    it('never gives a move-out’s day a group held for another date', () => {
      const moveOut: DayAnchor = {
        id: 'move-out-1',
        date: '2026-10-01',
        technicianId: 'moses',
        latitude: 29.8,
        longitude: -95.37,
        onSiteMinutes: 60,
      };

      const { crews } = layoutEveryDay(groups.flat(), days(6, ['moses']), {
        anchors: [moveOut],
        presetGroups,
        // Group 1 is nearest the move-out, and is wanted on the 3rd.
        presetDates: new Map([[0, '2026-10-03']]),
      });

      expect(crews.map((day) => day.preset)).toEqual([1, 2, 0, 3, 4]);
    });

    describe('on a Monday kept for rescheduled visits', () => {
      // The 5th is kept: a day of its own, not one of the planned days.
      const kept: PlannableDay[] = [{ date: '2026-10-05', technicianIds: ['moses'] }];
      const planned = days(9, ['moses']).filter((day) => day.date !== '2026-10-05');

      it('takes a group put there by hand, and no other', () => {
        const { crews, unplaced } = layoutEveryDay(groups.flat(), planned, {
          presetGroups,
          rescheduleMondays: kept,
          presetDates: new Map([[4, '2026-10-05']]),
        });

        expect(unplaced).toEqual([]);
        expect(onDay(crews)).toEqual({ '10-01 moses': 0, '10-02 moses': 1, '10-03 moses': 2, '10-04 moses': 3, '10-05 moses': 4 });
        // A day the office chose, not where a move-out day's visits went.
        expect(crews.at(-1)!.rescheduleMonday).toBeUndefined();
      });

      it('takes nothing a move-out day gave up once it has a group', () => {
        const big = cluster('b', 16, 100, {}, 29.56);
        const moveOut: DayAnchor = {
          id: 'move-out-1',
          date: '2026-10-01',
          technicianId: 'moses',
          latitude: 29.56,
          longitude: -95.37,
          onSiteMinutes: 60,
        };

        const { crews, unplaced } = layoutEveryDay([...groups.flat(), ...big], planned, {
          anchors: [moveOut],
          presetGroups: [...presetGroups, ids(big)],
          rescheduleMondays: kept,
          presetDates: new Map([[4, '2026-10-05']]),
        });

        expect(unplaced).toEqual([]);
        const monday = crews.find((day) => day.date === '2026-10-05')!;
        expect(monday.preset).toBe(4);
        expect(ofDay(monday).filter((stop) => stop.startsWith('b'))).toEqual([]);
      });
    });
  });

  it('sends a far zone’s groups on its trip whole', () => {
    const far = Array.from({ length: 20 }, (_, index) =>
      at(`far${index + 1}`, 100 + index, 31.6 + (index % 5) * 0.004, -94.65 + Math.floor(index / 5) * 0.004, { zone: '5' }),
    );
    const drawn = [ids(far).slice(0, 11), ids(far).slice(11)];

    const { crews, unplaced } = layoutEveryDay(far, days(10, ['moses', 'kevin'], { zoneTechnicians: { '1': 'moses' } }), {
      tripZones: ['5'],
      presetGroups: drawn,
    });

    expect(unplaced).toEqual([]);
    const trip = crews.filter((day) => day.trip);
    expect(trip.map((day) => day.technicianId)).toEqual(['moses', 'moses']);
    expect(trip.map(ofDay)).toEqual(expect.arrayContaining(drawn));
  });
});

describe('estimating a drive before it is measured', () => {
  it('is no drive at all within one building', () => {
    expect(estimatedDriveMinutes({ latitude: 29.76, longitude: -95.37 }, { latitude: 29.76, longitude: -95.37 })).toBe(0);
  });

  it('grows with the distance', () => {
    const near = estimatedDriveMinutes({ latitude: 29.76, longitude: -95.37 }, { latitude: 29.77, longitude: -95.37 });
    const far = estimatedDriveMinutes({ latitude: 29.76, longitude: -95.37 }, { latitude: 29.96, longitude: -95.37 });
    expect(near).toBeGreaterThan(3);
    expect(far).toBeGreaterThan(near * 5);
  });
});

describe('ordering a day without a road matrix', () => {
  /**
   * The fallback, not the answer -- `shortestOpenPathOrder` with a real duration
   * matrix is what the planner uses when routing is configured. This exists so
   * an unrouted plan is still ordered sensibly rather than presented in
   * rotation order as if it were a route.
   */
  it('walks to the nearest unvisited stop each time', () => {
    const ordered = nearestNeighbourOrder([
      at('start', 1, 29.76, -95.37),
      at('far', 2, 29.9, -95.37),
      at('near', 3, 29.77, -95.37),
    ]);

    expect(ordered.map((stop) => stop.stopId)).toEqual(['start', 'near', 'far']);
  });

  it('leaves one or two stops alone, where there is no choice to make', () => {
    const pair = [at('a', 1, 29.76, -95.37), at('b', 2, 29.9, -95.37)];
    expect(nearestNeighbourOrder(pair).map((stop) => stop.stopId)).toEqual(['a', 'b']);
    expect(nearestNeighbourOrder([])).toEqual([]);
  });
});

/**
 * A quarter's unscheduled visits grouped for the Group maker (the office,
 * 2026-10-15: "regroup those unscheduled visits for the Q4" for "a more compact
 * grouping"): the build's own rules, with no calendar.
 */
describe('compact groups for a template', () => {
  it('makes days of nine to ten from close visits, and never a drive longer than allowed', () => {
    const groups = compactGroups([...cluster('a', 19), ...cluster('b', 10, 30, {}, 29.95)]);

    expect(groups.flat()).toHaveLength(29);
    for (const group of groups) {
      expect(group.length).toBeLessThanOrEqual(10);
      expect(longestLeg(group)).toBeLessThanOrEqual(20);
    }
    // 29 close visits: three days, not four.
    expect(groups).toHaveLength(3);
  });

  it('keeps apart visits too far for one day, however few', () => {
    // Two places about 40 km apart: no group crosses between them.
    const groups = compactGroups([...cluster('near', 4), ...cluster('far', 4, 10, {}, 30.12)]);

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.map((stop) => stop.stopId[0]).join(''))).toEqual(
      expect.arrayContaining(['nnnn', 'ffff']),
    );
  });

  it('puts the groups furthest from downtown first', () => {
    const groups = compactGroups([...cluster('town', 3, 1, {}, 29.76), ...cluster('out', 3, 10, {}, 30.2)]);

    expect(groups[0]!.every((stop) => stop.stopId.startsWith('out'))).toBe(true);
  });

  it('leaves a visit longer than a day as a day of its own', () => {
    const groups = compactGroups([...cluster('a', 3), at('long', 9, 29.761, -95.371, { onSiteMinutes: 400 })]);

    expect(groups.find((group) => group.some((stop) => stop.stopId === 'long'))).toHaveLength(1);
  });

  it('is nothing for no visits', () => {
    expect(compactGroups([])).toEqual([]);
  });
});
