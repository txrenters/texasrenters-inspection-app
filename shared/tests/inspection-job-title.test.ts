import { describe, expect, it } from 'vitest';

import { INSPECTION_JOB_TITLE_WORDS, SCHEDULE_JOB_INSPECTION_KINDS, inspectionJobTitle } from '../src/contracts/schedule-jobber-job';

/** The office, 2026-12-29: the New Job window writes an inspection's title itself. */
describe("an inspection job's title", () => {
  it('is the street, the zone and the kind, as the office writes one in Jobber', () => {
    expect(inspectionJobTitle({ address: '12 Sample St', zone: '2', kind: 'MOVE_IN' })).toBe(
      '12 Sample St - Zone 2 - Move in inspection',
    );
    expect(inspectionJobTitle({ address: '12 Sample St, Testville, TX', zone: 'Zone 04', kind: 'HVAC' })).toBe(
      '12 Sample St - Zone 4 - HVAC inspection',
    );
  });

  it('leaves out a zone nobody has filed, and an address it was not given', () => {
    expect(inspectionJobTitle({ address: '12 Sample St', zone: null, kind: 'MOVE_OUT' })).toBe('12 Sample St - Move out inspection');
    expect(inspectionJobTitle({ address: '12 Sample St', zone: 'Not Set', kind: 'OCCUPIED' })).toBe('12 Sample St - Occupied inspection');
    expect(inspectionJobTitle({ address: null, zone: null, kind: 'BACK_TO_MARKET' })).toBe('Back to market inspection');
  });

  it('has words for every kind the window offers, and never cuts the kind from a long address', () => {
    expect(Object.keys(INSPECTION_JOB_TITLE_WORDS).sort()).toEqual(SCHEDULE_JOB_INSPECTION_KINDS.map((kind) => kind.value).sort());
    const long = inspectionJobTitle({ address: 'A'.repeat(400), zone: '3', kind: 'MOVE_IN' });
    expect(long.length).toBeLessThanOrEqual(255);
    expect(long.endsWith(' - Move in inspection')).toBe(true);
  });
});
