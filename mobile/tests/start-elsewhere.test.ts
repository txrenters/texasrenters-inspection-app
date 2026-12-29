import { haversineMeters, SEGMENT_DEFAULTS } from '@texasrenters/shared';

import type { InspectionStatus } from '../src/domain/models';
import { CLEARLY_NEARER_M, startElsewhereWarning, type StartCheckJob } from '../src/utils/start-elsewhere';

/**
 * Start job asks first when the phone is at another of today's jobs
 * (2026-12-29): two occupied visits on neighbouring streets, and the first
 * house was walked on the second one's job. Every address and place here is
 * made up.
 */

const TODAY = '2026-12-29';
const ORIGIN = { latitude: 29.76, longitude: -95.37 };
const METERS_PER_DEGREE = haversineMeters({ latitude: 29, longitude: -95 }, { latitude: 30, longitude: -95 });

/** A point so many metres north of the first house; everything here is on one line, so distances simply add up. */
const north = (meters: number) => ({
  latitude: ORIGIN.latitude + meters / METERS_PER_DEGREE,
  longitude: ORIGIN.longitude,
});

const job = (
  id: string,
  at: { latitude?: number; longitude?: number },
  over: { day?: string; status?: InspectionStatus } = {},
): StartCheckJob => ({
  id,
  scheduledAt: `${over.day ?? TODAY}T00:00:00.000Z`,
  status: over.status ?? 'SCHEDULED',
  property: { id: `property-${id}`, address: `${id} Example St`, cityStateZip: 'Houston, TX 77000', imageTone: 'navy', ...at },
});

const phone = (meters: number, accuracyMeters: number | undefined = 5) => ({ ...north(meters), accuracyMeters });

/** Neighbouring streets: the two houses back on to each other, 70 m from pin to pin. */
const first = job('100', north(0));
const second = job('200', north(70));

describe('Start job while the phone is at another of today’s jobs', () => {
  it('asks first when the other house is on the neighbouring street, naming both', () => {
    const warning = startElsewhereWarning(second, [first, second], phone(8), TODAY);
    expect(warning?.title).toBe('You may be at another job');
    expect(warning?.message).toContain('Your phone is at 100 Example St');
    expect(warning?.message).toContain('This job is 200 Example St');
    expect(warning?.message).toContain('Start it only if you are at 200 Example St.');
  });

  it('starts the job of the house the phone is at', () => {
    expect(startElsewhereWarning(first, [first, second], phone(8), TODAY)).toBeNull();
  });

  it('asks when the other job is already started, and when this one is still open from an earlier day', () => {
    const started = job('100', north(0), { status: 'IN_PROGRESS' });
    expect(startElsewhereWarning(second, [started, second], phone(0), TODAY)).not.toBeNull();
    const late = job('200', north(70), { day: '2026-12-26' });
    expect(startElsewhereWarning(late, [first, late], phone(0), TODAY)).not.toBeNull();
  });

  it('names the nearest of several', () => {
    const far = job('300', north(-25));
    expect(startElsewhereWarning(second, [far, first, second], phone(2), TODAY)?.message).toContain('100 Example St');
  });

  it('says nothing without a position', () => {
    expect(startElsewhereWarning(second, [first, second], undefined, TODAY)).toBeNull();
    expect(startElsewhereWarning(second, [first, second], null, TODAY)).toBeNull();
  });

  it('says nothing when the position is vaguer than the timesheet accepts, or does not say how vague', () => {
    const { maxAccuracyMeters } = SEGMENT_DEFAULTS;
    expect(startElsewhereWarning(second, [first, second], phone(0, maxAccuracyMeters), TODAY)).not.toBeNull();
    expect(startElsewhereWarning(second, [first, second], phone(0, maxAccuracyMeters + 1), TODAY)).toBeNull();
    expect(startElsewhereWarning(second, [first, second], north(0), TODAY)).toBeNull();
  });

  it('says nothing when the position’s own error could account for the difference', () => {
    // 20 m from one and 50 m from the other: 30 m nearer.
    expect(startElsewhereWarning(second, [first, second], phone(19.9, 10), TODAY)).not.toBeNull();
    expect(startElsewhereWarning(second, [first, second], phone(19.9, 20), TODAY)).toBeNull();
  });

  it('says nothing when either property has no place on the map', () => {
    expect(startElsewhereWarning(job('200', {}), [first], phone(0), TODAY)).toBeNull();
    expect(startElsewhereWarning(second, [job('100', {}), second], phone(0), TODAY)).toBeNull();
    expect(startElsewhereWarning(second, [job('100', { latitude: 0, longitude: 0 }), second], phone(0), TODAY)).toBeNull();
  });

  it('says nothing outside the other property’s circle, the timesheet’s arrival distance', () => {
    const { enterRadiusMeters } = SEGMENT_DEFAULTS;
    const across = job('200', north(300));
    expect(startElsewhereWarning(across, [first, across], phone(enterRadiusMeters - 1), TODAY)).not.toBeNull();
    expect(startElsewhereWarning(across, [first, across], phone(enterRadiusMeters + 1), TODAY)).toBeNull();
  });

  it('says nothing for next-door houses, and for two units of one complex', () => {
    const nextDoor = job('102', north(CLEARLY_NEARER_M - 5));
    // Even from the far side of the first house, where the difference is greatest.
    for (const meters of [-25, 0, 10]) {
      expect(startElsewhereWarning(nextDoor, [first, nextDoor], phone(meters, 3), TODAY)).toBeNull();
    }
    const unit = job('100-B', north(0));
    expect(startElsewhereWarning(unit, [first, unit], phone(0), TODAY)).toBeNull();
  });

  it('looks only at today’s open jobs', () => {
    const ask = (other: StartCheckJob) => startElsewhereWarning(second, [other, second], phone(0), TODAY);
    expect(ask(job('100', north(0), { status: 'TECHNICIAN_SUBMITTED' }))).toBeNull();
    expect(ask(job('100', north(0), { status: 'CANCELLED' }))).toBeNull();
    expect(ask(job('100', north(0), { day: '2026-12-30' }))).toBeNull();
    expect(ask(job('100', north(0), { day: '2026-12-28' }))).toBeNull();
    expect(startElsewhereWarning(second, [], phone(0), TODAY)).toBeNull();
  });
});
