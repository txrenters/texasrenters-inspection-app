import type { Inspection } from '@/src/domain/models';
import {
  ARRIVE_WITHIN_M,
  arrivalToStart,
  DWELL_MS,
  LEFT_BEYOND_M,
  locationTimerStep,
  settled,
  timerVisitsOf,
  type TimerState,
  type TimerVisit,
} from '@/src/utils/location-timer';

/**
 * The location timer (the office, 2026-12-21: "jobber got a location timer
 * ... 'you've arrived' 'you've left' can we also have location timer?"): what
 * the phone's fixes are read as. A degree of latitude is about 111 km.
 */

const HOUSE: TimerVisit = { id: 'visit-1', latitude: 30.2, longitude: -95.5, address: '10 Sample Ct', day: '2026-12-21' };
const T0 = new Date('2026-12-21T16:00:00.000Z').getTime();
/** A fix `meters` north of the house, `seconds` after the first. */
const fix = (meters: number, seconds: number, accuracyMeters = 10) => ({
  latitude: HOUSE.latitude + meters / 111_320,
  longitude: HOUSE.longitude,
  at: T0 + seconds * 1000,
  accuracyMeters,
});
const run = (start: TimerState, fixes: ReturnType<typeof fix>[]) => {
  let state = start;
  const told: string[] = [];
  for (const each of fixes) {
    const step = locationTimerStep(state, [HOUSE], each);
    state = step.state;
    for (const event of step.events) told.push(event.kind);
  }
  return { state, told };
};

describe('arriving', () => {
  it('is being at the house and still there a minute later', () => {
    const { told } = run({}, [fix(30, 0), fix(20, 30), fix(25, DWELL_MS / 1000)]);
    expect(told).toEqual(['ARRIVED']);
  });

  it('is not a drive past it, nor a fix that does not know where it is', () => {
    expect(run({}, [fix(400, 0), fix(40, 10), fix(500, 20), fix(900, 90)]).told).toEqual([]);
    expect(run({}, [fix(30, 0, 400), fix(30, 90, 400)]).told).toEqual([]);
    // Just outside the ring is not there, however long.
    expect(run({}, [fix(ARRIVE_WITHIN_M + 15, 0), fix(ARRIVE_WITHIN_M + 15, 600)]).told).toEqual([]);
  });

  it('is told again on the next fix until somebody acts on it, and once after that', () => {
    const waiting = run({}, [fix(30, 0), fix(30, 60), fix(30, 70)]);
    expect(waiting.told).toEqual(['ARRIVED', 'ARRIVED']);
    const acted = settled(waiting.state, { visitId: HOUSE.id, kind: 'ARRIVED' });
    expect(run(acted, [fix(30, 80), fix(30, 600)]).told).toEqual([]);
  });
});

describe('leaving', () => {
  const there: TimerState = { [HOUSE.id]: { inside: true, since: null } };

  it('is being well away and still gone a minute later', () => {
    expect(run(there, [fix(LEFT_BEYOND_M + 50, 0), fix(600, 30), fix(900, 61)]).told).toEqual(['LEFT']);
  });

  it('is not a fix that wanders across the street, or a walk to the truck and back', () => {
    expect(run(there, [fix(150, 0), fix(180, 120), fix(20, 240)]).told).toEqual([]);
    expect(run(there, [fix(300, 0), fix(30, 20), fix(300, 40), fix(30, 70)]).told).toEqual([]);
  });
});

describe('which visits are watched', () => {
  const job = (id: string, type: string, place: { latitude?: number; longitude?: number }) =>
    ({ id, type, scheduledAt: '2026-12-21T00:00:00.000Z', property: { address: `${id} St`, ...place } }) as unknown as Inspection;

  it('are the work orders with a place on the map, never an inspection', () => {
    expect(
      timerVisitsOf([
        job('a', 'MAINTENANCE', { latitude: 30.2, longitude: -95.5 }),
        job('b', 'MOVE_OUT', { latitude: 30.2, longitude: -95.5 }),
        job('c', 'PEST_CONTROL', {}),
      ]),
    ).toEqual([{ id: 'a', latitude: 30.2, longitude: -95.5, address: 'a St', day: '2026-12-21' }]);
  });

  it('start one timer for two work orders at one house: the first on the list', () => {
    const second = { ...HOUSE, id: 'visit-2' };
    const events = [
      { visitId: 'visit-2', kind: 'ARRIVED' as const },
      { visitId: 'visit-1', kind: 'ARRIVED' as const },
    ];
    expect(arrivalToStart(events, [HOUSE, second])).toBe('visit-1');
    expect(arrivalToStart([{ visitId: 'visit-1', kind: 'LEFT' }], [HOUSE])).toBeNull();
  });
});
