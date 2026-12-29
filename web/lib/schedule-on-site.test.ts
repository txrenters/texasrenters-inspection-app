import { describe, expect, it } from 'vitest';

import { onSiteIndex, onSiteOf, onSiteSpan, onSiteWords, stillThere } from './schedule-on-site';
import type { TimesheetVisit } from './timesheet-queries';

/** The office, 2026-12-29: the location timer on the Schedule -- when a technician was at a visit's property. People invented. */
const stay = (over: Partial<TimesheetVisit> = {}): TimesheetVisit => ({
  key: 'tech-a:b-1:2026-12-29',
  technicianId: 'tech-a',
  technician: 'Ada Lane',
  buildingId: 'b-1',
  inspectionId: 'insp-1',
  address: '12 Sample St',
  // 9:14 AM to 10:02 AM in Texas.
  arrivedAt: '2026-12-29T15:14:00.000Z',
  leftAt: '2026-12-29T16:02:00.000Z',
  onsiteSeconds: 48 * 60,
  quietSeconds: 0,
  stays: 1,
  segmentIds: ['seg-1'],
  adjusted: false,
  addedByHand: false,
  jobs: [],
  ...over,
});

describe('the stay behind a card', () => {
  const index = onSiteIndex({ visits: [stay(), stay({ key: 'z', technicianId: 'tech-z', technician: 'Zoe Park' })] });

  it('is the same technician at the same property', () => {
    expect(onSiteOf({ buildingId: 'b-1', technicianId: 'tech-a' }, index).map((found) => found.technician)).toEqual(['Ada Lane']);
  });

  it('is one for each person on a shared visit, in the visit’s order', () => {
    const found = onSiteOf({ buildingId: 'b-1', technicianId: 'tech-a', technicianIds: ['tech-z', 'tech-a'] }, index);
    expect(found.map((one) => one.technician)).toEqual(['Zoe Park', 'Ada Lane']);
  });

  it('is nothing for another property, another person, nobody, or a visit with no property', () => {
    expect(onSiteOf({ buildingId: 'b-2', technicianId: 'tech-a' }, index)).toEqual([]);
    expect(onSiteOf({ buildingId: 'b-1', technicianId: 'tech-q' }, index)).toEqual([]);
    expect(onSiteOf({ buildingId: 'b-1', technicianId: null }, index)).toEqual([]);
    expect(onSiteOf({ buildingId: null, technicianId: 'tech-a' }, index)).toEqual([]);
  });

  it('is nothing from a day not read, or an answer that is not a timesheet', () => {
    expect(onSiteIndex(undefined).size).toBe(0);
    expect(onSiteIndex({ queued: false } as never).size).toBe(0);
    // A row from before stretches named a property cannot be matched to one.
    expect(onSiteIndex({ visits: [stay({ buildingId: null })] }).size).toBe(0);
  });
});

describe('the words', () => {
  const noon = Date.parse('2026-12-29T18:00:00.000Z');

  it('say when they arrived and left, in Texas time, and how long they were inside', () => {
    expect(onSiteSpan(stay(), true, noon)).toBe('On site 9:14 AM – 10:02 AM');
    expect(onSiteWords(stay(), true, noon)).toBe('On site 9:14 AM – 10:02 AM · 48 min');
  });

  it('say "since" while the timesheet still has them inside, today', () => {
    const now = Date.parse('2026-12-29T16:06:00.000Z');
    expect(stillThere(stay(), true, now)).toBe(true);
    expect(onSiteWords(stay(), true, now)).toBe('On site since 9:14 AM · 48 min');
  });

  it('never say "since" for an earlier day, or once ten minutes have passed', () => {
    expect(stillThere(stay(), false, Date.parse('2026-12-29T16:06:00.000Z'))).toBe(false);
    expect(stillThere(stay(), true, Date.parse('2026-12-29T16:13:00.000Z'))).toBe(false);
  });
});
