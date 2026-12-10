import { describe, expect, it } from 'vitest';

import {
  SEGMENT_DEFAULTS,
  defaultCircleOn,
  computeDayLedger,
  geofenceRadiusProblem,
  secondsIn,
  withoutIntervals,
  type DayFence,
  type LedgerStretch,
  type SegmentFix,
} from '../src/contracts/time-segments';

/**
 * The rule that replaces Start job / End job.
 *
 * A technician is paid from these numbers, so the cases below are the
 * acceptance criteria the office gave on 2026-10-06, not a sample of them: the
 * clock starts inside a property's circle and stops outside it, everything
 * between two properties is general time, a phone that goes quiet indoors does
 * not stop the clock, and the day runs from the first arrival to the last
 * departure with no hole in it.
 */

const METRE = 1 / 111_320;
const START = Date.UTC(2026, 9, 6, 14, 0, 0);

/** A property in Houston, and another a given distance due north of it. */
const fence = (id: string, metresNorth = 0): DayFence => ({
  id,
  latitude: 29.76 + metresNorth * METRE,
  longitude: -95.37,
  enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
  exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
});

const HOME = fence('home');
/** Four kilometres up the road: a different visit, the same day. */
const SECOND = fence('second', 4_000);

const fix = (seconds: number, metresNorth: number, accuracy: number | null = 5): SegmentFix => ({
  latitude: 29.76 + metresNorth * METRE,
  longitude: -95.37,
  accuracyMeters: accuracy,
  at: START + seconds * 1000,
});

/** A stretch of fixes at one place, one every thirty seconds as the recorder makes them. */
const standing = (fromSeconds: number, forSeconds: number, metresNorth: number) =>
  Array.from({ length: Math.floor(forSeconds / 30) + 1 }, (_, index) =>
    fix(fromSeconds + index * 30, metresNorth),
  );

/** A drive in a straight line, a fix every ten seconds as a moving recorder makes them. */
const driving = (fromSeconds: number, forSeconds: number, fromMetres: number, toMetres: number) =>
  Array.from({ length: Math.floor(forSeconds / 10) + 1 }, (_, index) => {
    const share = Math.min(1, (index * 10) / forSeconds);
    return fix(fromSeconds + index * 10, fromMetres + (toMetres - fromMetres) * share);
  });

const shape = (stretches: readonly LedgerStretch[]) =>
  stretches.map((stretch) => `${stretch.category}:${stretch.fenceId ?? '-'}`);

describe('arriving and leaving', () => {
  it('starts the clock once the technician has been inside long enough', () => {
    const { stretches } = computeDayLedger([...standing(0, 300, 500), ...standing(330, 1_800, 5)], [HOME]);

    expect(shape(stretches)).toEqual(['ONSITE:home']);
    expect(stretches[0]!.durationSeconds).toBe(1_800);
  });

  /**
   * The dwell is a confirmation, not a charge. Backdating the stretch to the
   * fix that started the run is what stops three minutes vanishing from every
   * visit -- once on the way in and once on the way out.
   */
  it('backdates the arrival to when it happened, not when it was confirmed', () => {
    const arrivedAt = 330;
    const { stretches } = computeDayLedger(
      [...standing(0, 300, 500), ...standing(arrivedAt, 1_800, 5)],
      [HOME],
    );

    expect(stretches[0]!.startedAt).toBe(START + arrivedAt * 1000);
  });

  it('produces no false exit from an hour of standing still', () => {
    const { stretches } = computeDayLedger([...standing(0, 3_600, 3)], [HOME]);

    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('does not count a drive past the door as a visit', () => {
    // Through the circle at 13 m/s: inside for well under the dwell.
    const past = Array.from({ length: 40 }, (_, index) => fix(index * 3, 500 - index * 39));

    expect(computeDayLedger(past, [HOME]).stretches).toEqual([]);
  });

  /** The office's rule in as many words: out of the circle, the clock stops. */
  it('stops the clock when they walk out of the circle and starts it again when they come back', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 600, 5), ...standing(630, 600, 80), ...standing(1_260, 600, 5)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:home']);
    expect(secondsIn(stretches, 'ONSITE')).toBe(630 + 600);
    expect(secondsIn(stretches, 'DRIVING')).toBe(630);
  });
});

describe('the day between properties', () => {
  /**
   * What the first version could not do. It read one job at a time, so the
   * drive from one property to the next belonged to neither, and a fortnight
   * of real work came to 36 hours on site and three minutes of anything else.
   */
  it('counts the time between two properties as the drive', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 900, 5), ...driving(910, 600, 5, 4_003), ...standing(1_520, 900, 4_003)],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:second']);
  });

  it('leaves no hole between the first arrival and the last departure', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 900, 5), ...driving(910, 600, 5, 4_003), ...standing(1_520, 900, 4_003)],
      [HOME, SECOND],
    );

    for (const [index, stretch] of stretches.entries())
      if (index) expect(stretch.startedAt).toBe(stretches[index - 1]!.endedAt);
    expect(secondsIn(stretches, 'ONSITE') + secondsIn(stretches, 'DRIVING')).toBe(
      (stretches[stretches.length - 1]!.endedAt - stretches[0]!.startedAt) / 1000,
    );
  });

  /** Decided by the office: the day is first arrival to last departure. */
  it('leaves out the drive in and the drive home', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 1_200, 9_000), ...standing(1_230, 900, 5), ...standing(2_160, 1_200, 9_000)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('is empty on a day the technician reached no property at all', () => {
    expect(computeDayLedger(standing(0, 3_600, 9_000), [HOME]).stretches).toEqual([]);
  });

  it('is empty when the technician has no visit that day, wherever they stood', () => {
    expect(computeDayLedger(standing(0, 3_600, 5), []).stretches).toEqual([]);
  });

  /**
   * Two houses on one street. Without this the first visit would run on, inside
   * its own departure distance, for as long as the technician was next door.
   */
  it('ends one visit and starts the next when the technician walks to the house next door', () => {
    const NEXT_DOOR = fence('next-door', 25);
    const { stretches } = computeDayLedger(
      [...standing(0, 900, 0), ...standing(930, 900, 25)],
      [HOME, NEXT_DOOR],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'ONSITE:next-door']);
    expect(stretches[1]!.startedAt).toBe(START + 930 * 1000);
  });
});

/**
 * The drive and the silence apart (the office, 2026-12-10). They were one
 * figure, and a day with four hours of a quiet phone read as five hours behind
 * the wheel.
 */
describe('driving and general time', () => {
  it('is general time where the phone was silent between two places, and the drive either side of it', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 900, 5),
        ...driving(910, 300, 5, 1_500),
        // Silent for twenty minutes, then found two kilometres on.
        ...driving(2_410, 300, 3_500, 4_003),
        ...standing(2_720, 900, 4_003),
      ],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'GENERAL:-', 'DRIVING:-', 'ONSITE:second']);
    expect(stretches[2]).toMatchObject({
      startedAt: START + 1_210 * 1000,
      endedAt: START + 2_410 * 1000,
      durationSeconds: 1_200,
      quietSeconds: 1_200,
    });
    // In a straight line from the last position before the silence to the first after it.
    expect(stretches[2]!.distanceMeters).toBeGreaterThan(1_990);
    expect(stretches[2]!.distanceMeters).toBeLessThan(2_010);
    // The drives carry no silence: positions were arriving the whole way.
    expect(stretches[1]!.quietSeconds + stretches[3]!.quietSeconds).toBe(0);
  });

  it('measures a drive along its positions', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 900, 5), ...driving(910, 600, 5, 4_003), ...standing(1_520, 900, 4_003)],
      [HOME, SECOND],
    );

    expect(stretches[1]!.category).toBe('DRIVING');
    expect(stretches[1]!.distanceMeters).toBeGreaterThan(3_900);
    expect(stretches[1]!.distanceMeters).toBeLessThan(4_050);
    expect(stretches[0]!.distanceMeters).toBeUndefined();
  });

  /** A light, traffic, a gate: positions kept arriving, so it is still the drive. */
  it('keeps a pause shorter than the silence limit in the drive', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 900, 5),
        ...driving(910, 300, 5, 2_000),
        ...driving(1_210 + SEGMENT_DEFAULTS.maxFixGapSeconds, 300, 2_050, 4_003),
        ...standing(1_520 + SEGMENT_DEFAULTS.maxFixGapSeconds, 900, 4_003),
      ],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:second']);
  });

  it('gives the day the same general time the stretches used to carry as silence', () => {
    const fixes = [
      ...standing(0, 900, 5),
      ...driving(910, 300, 5, 1_500),
      ...driving(2_410, 300, 3_500, 4_003),
      ...standing(2_720, 900, 4_003),
    ];
    const { stretches } = computeDayLedger(fixes, [HOME, SECOND]);
    const between = stretches.filter((stretch) => stretch.category !== 'ONSITE');

    expect(secondsIn(stretches, 'GENERAL')).toBe(between.reduce((sum, stretch) => sum + stretch.quietSeconds, 0));
    for (const [index, stretch] of stretches.entries())
      if (index) expect(stretch.startedAt).toBe(stretches[index - 1]!.endedAt);
  });

  it('cuts a drive round a decided hour by length, and a silence without its distance', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 900, 5),
        ...driving(910, 300, 5, 1_500),
        ...driving(2_410, 300, 3_500, 4_003),
        ...standing(2_720, 900, 4_003),
      ],
      [HOME, SECOND],
    );
    const drive = stretches[1]!;
    const silence = stretches[2]!;
    const half = (stretch: LedgerStretch) => ({
      startedAt: stretch.startedAt,
      endedAt: stretch.startedAt + (stretch.endedAt - stretch.startedAt) / 2,
    });

    const [driveRest] = withoutIntervals([drive], [half(drive)]);
    const [silenceRest] = withoutIntervals([silence], [half(silence)]);

    expect(driveRest!.distanceMeters).toBe(Math.round(drive.distanceMeters! / 2));
    expect(silenceRest!.distanceMeters).toBeUndefined();
    expect(withoutIntervals([drive], [])[0]!.distanceMeters).toBe(drive.distanceMeters);
  });
});

/**
 * Somewhere that is not a property (the office, 2026-10-17): the hardware
 * store, a supply run, lunch. Its own figure on the timesheet, so general time
 * is the drive and nothing else.
 */
describe('a stop away from the properties', () => {
  /** Two kilometres up the road from the first house, on the way to the second. */
  const STORE = 2_000;
  /** There from 1,220 s, and off again ten seconds after the last fix at the store. */
  const toTheStoreAndOn = (atTheStore: SegmentFix[]) => {
    const leaves = (atTheStore[atTheStore.length - 1]!.at - START) / 1000 + 10;
    return [
      ...standing(0, 900, 5),
      ...driving(910, 300, 5, STORE),
      ...atTheStore,
      ...driving(leaves, 300, STORE, 4_003),
      ...standing(leaves + 310, 900, 4_003),
    ];
  };

  it('is a stop of its own between two drives', () => {
    const { stretches } = computeDayLedger(toTheStoreAndOn(standing(1_220, 1_200, STORE)), [HOME, SECOND]);

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'STOP:-', 'DRIVING:-', 'ONSITE:second']);
    const stop = stretches[2]!;
    // Twenty minutes, give or take the last fix of the drive in and the first out.
    expect(stop.durationSeconds).toBeGreaterThanOrEqual(1_200);
    expect(stop.durationSeconds).toBeLessThanOrEqual(1_240);
    // Placed where they stood, not at either property.
    expect(stop.position!.latitude).toBeCloseTo(29.76 + STORE * METRE, 4);
    expect(stop.fenceId).toBeNull();
  });

  it('still leaves no hole: on site, stops and the drive make the whole day', () => {
    const { stretches } = computeDayLedger(toTheStoreAndOn(standing(1_220, 1_200, STORE)), [HOME, SECOND]);

    for (const [index, stretch] of stretches.entries())
      if (index) expect(stretch.startedAt).toBe(stretches[index - 1]!.endedAt);
    expect(secondsIn(stretches, 'ONSITE') + secondsIn(stretches, 'STOP') + secondsIn(stretches, 'DRIVING')).toBe(
      (stretches[stretches.length - 1]!.endedAt - stretches[0]!.startedAt) / 1000,
    );
  });

  it('is not a red light, or a queue at a junction', () => {
    const { stretches } = computeDayLedger(toTheStoreAndOn(standing(1_220, 120, STORE)), [HOME, SECOND]);

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:second']);
  });

  /** Waiting at the kerb outside the next house is the visit's surroundings. */
  it('is not the kerb outside a property they had a visit at', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 900, 5),
        ...driving(910, 300, 5, 3_920),
        ...standing(1_220, 600, 3_920),
        ...standing(1_830, 900, 4_003),
      ],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:second']);
  });

  /**
   * The replay of 2026-10-17: every "stop" 100 to 150 m from a visit property
   * sat right beside the visit itself, a phone gone quiet some way from the pin.
   */
  it('is not a quiet phone 130 m from the property the visit is at', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 900, 5),
        ...driving(910, 300, 5, 3_873),
        ...standing(1_220, 60, 3_873),
        ...standing(1_800, 60, 3_873),
        ...standing(1_890, 900, 4_003),
      ],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'GENERAL:-', 'DRIVING:-', 'ONSITE:second']);
  });

  /** Inside a steel building the phone rarely does better than fifty metres. */
  it('counts fixes too vague for the circle but good enough to say where the store was', () => {
    const vague = standing(1_220, 1_200, STORE).map((at) => ({ ...at, accuracyMeters: 60 }));
    const { stretches } = computeDayLedger(toTheStoreAndOn(vague), [HOME, SECOND]);

    expect(shape(stretches)).toContain('STOP:-');
  });

  it('stays one stop through a phone that goes quiet inside', () => {
    const { stretches } = computeDayLedger(
      toTheStoreAndOn([...standing(1_220, 120, STORE), ...standing(2_400, 120, STORE)]),
      [HOME, SECOND],
    );

    const stops = stretches.filter((stretch) => stretch.category === 'STOP');
    expect(stops).toHaveLength(1);
    expect(stops[0]!.quietSeconds).toBe(2_400 - 1_340);
  });

  it('is not split by a fix thrown across the car park and straight back', () => {
    const atTheStore = standing(1_220, 1_200, STORE);
    atTheStore[20] = { ...atTheStore[20]!, latitude: atTheStore[20]!.latitude + 300 * METRE };
    const { stretches } = computeDayLedger(toTheStoreAndOn(atTheStore), [HOME, SECOND]);

    expect(stretches.filter((stretch) => stretch.category === 'STOP')).toHaveLength(1);
  });

  /** The office, 2026-10-17: only stops between properties are shown. */
  it('leaves out a stop before the first property and after the last', () => {
    const { stretches } = computeDayLedger(
      [
        ...standing(0, 1_200, 9_000),
        ...driving(1_210, 600, 9_000, 5),
        ...standing(1_820, 900, 5),
        ...driving(2_730, 600, 5, 9_000),
        ...standing(3_340, 1_200, 9_000),
      ],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('keeps where the stop was when hours a person decided are cut out of it', () => {
    const { stretches } = computeDayLedger(toTheStoreAndOn(standing(1_220, 1_200, STORE)), [HOME, SECOND]);
    const stop = stretches[2]!;
    const middle = (stop.startedAt + stop.endedAt) / 2;

    const pieces = withoutIntervals([stop], [{ startedAt: middle, endedAt: middle + 60_000 }]);

    expect(pieces).toHaveLength(2);
    for (const piece of pieces) expect(piece).toMatchObject({ category: 'STOP', position: stop.position });
  });
});

describe('a phone that goes quiet', () => {
  /**
   * The commonest case by far: a phone inside a house loses the sky. Every one
   * of these used to end the visit and leave a row for the office to settle.
   */
  it('keeps the clock running when the technician is still at the property afterwards', () => {
    const { stretches } = computeDayLedger(
      // Forty minutes of nothing, then back where they were.
      [...standing(0, 600, 5), ...standing(3_000, 600, 5)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
    expect(stretches[0]!.durationSeconds).toBe(3_600);
    expect(stretches[0]!.quietSeconds).toBe(2_400);
  });

  /** Still inside the departure distance counts as still there. */
  it('reads the far side of the silence with the same benefit of the doubt as any other fix', () => {
    const { stretches } = computeDayLedger([...standing(0, 600, 5), ...standing(3_000, 600, 27)], [HOME]);

    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('ends the visit at the last fix and calls the silence general time when they turn up elsewhere', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 600, 5), ...standing(3_000, 600, 4_003)],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'GENERAL:-', 'ONSITE:second']);
    expect(stretches[0]!.durationSeconds).toBe(600);
    expect(stretches[1]).toMatchObject({ durationSeconds: 2_400, quietSeconds: 2_400 });
  });

  /**
   * An iPhone standing still records nothing until it has moved 25 m, so the
   * fix that ends the silence is the technician walking out, just past the
   * circle. Over 14 days to 2026-11-03 this filed 463 minutes inside houses
   * as general time.
   */
  it('keeps the silence on site when the phone wakes just outside the circle, on the way out', () => {
    const { stretches } = computeDayLedger(
      // Ten minutes inside, forty silent, then woken 50 m out and walking on to the van and away.
      [...standing(0, 600, 5), ...driving(3_000, 300, 50, 600)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
    // Arrival to the fix that woke the phone: the visit, silence and all.
    expect(stretches[0]!).toMatchObject({ durationSeconds: 3_000, quietSeconds: 2_400 });
  });

  it('leaves from the fix that woke the phone, as from any other, once the next ones hold outside', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 600, 5), ...driving(3_000, 300, 45, 1_200), ...standing(3_400, 600, 4_000)],
      [HOME, SECOND],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home', 'DRIVING:-', 'ONSITE:second']);
    expect(stretches[0]!.endedAt).toBe(START + 3_000 * 1000);
    expect(stretches[1]!.quietSeconds).toBe(0);
  });

  it('goes back to the circle without leaving, when the phone wakes outside and they walk back in', () => {
    const { stretches } = computeDayLedger(
      [...standing(0, 600, 5), fix(3_000, 42), ...standing(3_030, 600, 5)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
    expect(stretches[0]!.durationSeconds).toBe(3_630);
  });

  it('still calls the silence general time when the phone wakes past the margin', () => {
    const { stretches } = computeDayLedger(
      // 30 m circle + 30 m margin = 60 m. Woken 80 m out is somewhere else.
      [...standing(0, 600, 5), ...driving(3_000, 300, 80, 900)],
      [HOME],
    );

    expect(shape(stretches)).toEqual(['ONSITE:home']);
    expect(stretches[0]!).toMatchObject({ durationSeconds: 600, quietSeconds: 0 });
  });

  it('reaches as far past a property’s own leaving distance', () => {
    const bigLot: DayFence = { ...HOME, enterRadiusMeters: 80, exitRadiusMeters: 120 };
    const { stretches } = computeDayLedger([...standing(0, 600, 5), ...driving(3_000, 300, 140, 900)], [bigLot]);

    expect(stretches[0]!).toMatchObject({ durationSeconds: 3_000, quietSeconds: 2_400 });
  });

  it('never takes a fix at another property for the way out of this one', () => {
    // The house next door, 50 m away: inside this one's margin, but a visit of its own.
    const NEXT_DOOR = fence('next-door', 50);
    const { stretches } = computeDayLedger([...standing(0, 600, 5), ...standing(3_000, 600, 50)], [HOME, NEXT_DOOR]);

    expect(shape(stretches)).toEqual(['ONSITE:home', 'GENERAL:-', 'ONSITE:next-door']);
    expect(stretches[1]).toMatchObject({ durationSeconds: 2_400, quietSeconds: 2_400 });
  });

  it('throws away a fix too vague to place, and says how many', () => {
    const { discardedFixes, stretches } = computeDayLedger(
      // A tower fix half a kilometre wide, in the middle of a visit.
      [...standing(0, 600, 5), fix(630, 900, 400), ...standing(660, 600, 5)],
      [HOME],
    );

    expect(discardedFixes).toBe(1);
    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('says nothing at all from a trail of one fix', () => {
    expect(computeDayLedger([fix(0, 5)], [HOME]).stretches).toEqual([]);
  });
});

describe('the boundary itself', () => {
  /**
   * Hysteresis. A technician at the kerb sits between the two radii; without
   * the band, noise alone would flip them in and out all afternoon.
   */
  it('does not flip state for a technician standing between the two radii', () => {
    const { stretches } = computeDayLedger([...standing(0, 300, 5), ...standing(330, 1_800, 25)], [HOME]);

    expect(shape(stretches)).toEqual(['ONSITE:home']);
  });

  it('does not start the clock for somebody who only ever stood between them', () => {
    expect(computeDayLedger(standing(0, 1_800, 35), [HOME]).stretches).toEqual([]);
  });
});

describe('the settings', () => {
  /** The office's number, 2026-12-10: "use 30/40 for the circle". It was 20 and 30, and before that 40 and 60. */
  it('arrives at 30 m and leaves at 40 m', () => {
    expect(SEGMENT_DEFAULTS.enterRadiusMeters).toBe(30);
    expect(SEGMENT_DEFAULTS.exitRadiusMeters).toBe(40);
  });

  /** The office, 2026-12-10: "Only from the deploy". */
  it('keeps 20 m and 30 m for the days before the wider circle began', () => {
    expect(defaultCircleOn('2026-12-10', '2026-12-11')).toEqual({ enterRadiusMeters: 20, exitRadiusMeters: 30 });
    expect(defaultCircleOn('2026-12-11', '2026-12-11')).toEqual({ enterRadiusMeters: 30, exitRadiusMeters: 40 });
    expect(defaultCircleOn('2026-12-01', null)).toEqual({ enterRadiusMeters: 30, exitRadiusMeters: 40 });
  });

  it('ignores fixes vaguer than 25 m, far tighter than the map allows', () => {
    expect(SEGMENT_DEFAULTS.maxAccuracyMeters).toBe(25);
  });
});

/**
 * Hours a person has decided are cut out of what the trail says, so reading the
 * day again cannot put the same hour on the timesheet twice.
 */
describe('time somebody has already decided', () => {
  const stretch = (from: number, to: number, quietSeconds = 0): LedgerStretch => ({
    category: 'ONSITE',
    fenceId: 'home',
    startedAt: from * 1000,
    endedAt: to * 1000,
    durationSeconds: to - from,
    quietSeconds,
  });
  const kept = (from: number, to: number) => ({ startedAt: from * 1000, endedAt: to * 1000 });
  const spans = (stretches: LedgerStretch[]) =>
    stretches.map((piece) => [piece.startedAt / 1000, piece.endedAt / 1000]);

  it('leaves a stretch alone when nothing overlaps it', () => {
    expect(withoutIntervals([stretch(0, 600)], [kept(900, 1_200)])).toEqual([stretch(0, 600)]);
  });

  it('drops a stretch that a correction covers completely', () => {
    expect(withoutIntervals([stretch(100, 500)], [kept(0, 600)])).toEqual([]);
  });

  it('keeps the pieces either side of a correction in the middle', () => {
    expect(spans(withoutIntervals([stretch(0, 1_000)], [kept(400, 600)]))).toEqual([
      [0, 400],
      [600, 1_000],
    ]);
  });

  it('cuts around several, in whatever order they are given', () => {
    expect(
      spans(withoutIntervals([stretch(0, 1_000)], [kept(700, 800), kept(-50, 100), kept(300, 400)])),
    ).toEqual([
      [100, 300],
      [400, 700],
      [800, 1_000],
    ]);
  });

  it('never calls a piece quiet for longer than it lasted', () => {
    const [piece] = withoutIntervals([stretch(0, 1_000, 1_000)], [kept(100, 1_000)]);

    expect(piece).toMatchObject({ durationSeconds: 100, quietSeconds: 100 });
  });
});

/**
 * What the office may set a property's radius to.
 *
 * The rule lives in shared because three places ask it — the console before it
 * sends, the server before it writes, and the phone when it reads a geofence
 * back. Three copies of "is this sensible" is how they come to disagree.
 */
describe('a geofence the office proposes', () => {
  const ok = (enter: number, exit: number) => geofenceRadiusProblem(enter, exit);

  it('accepts the defaults', () => {
    expect(ok(SEGMENT_DEFAULTS.enterRadiusMeters, SEGMENT_DEFAULTS.exitRadiusMeters)).toBeNull();
  });

  it('accepts a wide one, for a property on a large lot', () => {
    expect(ok(150, 200)).toBeNull();
  });

  /**
   * The gap is the whole point of having two numbers. Equal radii flap a
   * technician in and out on noise, and each flap ends one segment and starts
   * another — an hour on site becomes a column of one-minute rows.
   */
  it('refuses a departure distance that is not larger than the arrival one', () => {
    expect(ok(40, 40)).toMatch(/larger than the arrival distance/);
    expect(ok(60, 40)).toMatch(/larger than the arrival distance/);
  });

  /**
   * The office once asked for 6 m. A radius tighter than the error it is
   * measured with does not record a shorter visit, it records no visit.
   */
  it('refuses a radius tighter than the handsets can measure', () => {
    expect(ok(6, 30)).toMatch(/between 10 and 500/);
  });

  it('refuses one so wide it would bill the neighbours', () => {
    expect(ok(40, 900)).toMatch(/between 10 and 500/);
  });

  it('refuses a fraction of a metre', () => {
    expect(ok(40.5, 60)).toMatch(/whole metres/);
  });

  /** Says which of the two is wrong, because the office has to fix one of them. */
  it('names the distance it is complaining about', () => {
    expect(ok(5, 60)).toContain('arrival');
    expect(ok(40, 5_000)).toContain('departure');
  });
});
