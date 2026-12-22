import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { availability, clockLabel, clockValue, freeStretches, minuteOfValue, texasMinute } from './find-a-time';

/**
 * Find a time (2026-12-22): when a technician is free for a visit of a given
 * length, from the day the calendar already reads. Everything invented.
 */

const row = (over: Partial<JobberDayRow>): JobberDayRow => ({
  key: 'r',
  inspectionId: 'r',
  jobberVisitId: null,
  property: '12 Sample St',
  inspectionType: 'MAINTENANCE',
  status: 'SCHEDULED',
  technicianId: 't-ada',
  here: { startAt: null, technician: 'Ada Lane' },
  jobber: null,
  state: 'NOT_IN_JOBBER',
  differences: [],
  waitingToSend: false,
  importNote: null,
  ...over,
});

// December: Texas is six hours behind UTC, so 15:00Z is 9:00 AM there.
const at = (hour: number, minute = 0) => `2026-12-22T${String(hour + 6).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

const day = (rows: JobberDayRow[]): JobberDayComparison =>
  ({
    date: '2026-12-22',
    rows,
    technicians: [],
    team: [
      { technicianId: 't-ada', name: 'Ada Lane' },
      { technicianId: 't-zoe', name: 'Zoe Park' },
    ],
  }) as unknown as JobberDayComparison;

describe('the clock', () => {
  it('reads an instant as Texas minutes, and writes minutes both ways', () => {
    expect(texasMinute(at(9, 30))).toBe(570);
    expect(clockLabel(570)).toBe('9:30 AM');
    expect(clockLabel(12 * 60)).toBe('12:00 PM');
    expect(clockLabel(17 * 60)).toBe('5:00 PM');
    expect(clockValue(570)).toBe('09:30');
    expect(minuteOfValue('09:30')).toBe(570);
    expect(minuteOfValue('9:30')).toBeNull();
    expect(minuteOfValue('25:00')).toBeNull();
  });
});

describe('the gaps in a day', () => {
  it('is the whole working day when nothing is taken', () => {
    expect(freeStretches([], 60)).toEqual([{ from: 480, to: 1020 }]);
  });

  it('leaves out a gap too short for the visit, and joins what overlaps', () => {
    const taken = [
      { from: 9 * 60, to: 10 * 60 },
      { from: 9 * 60 + 30, to: 11 * 60 },
      { from: 11 * 60 + 30, to: 13 * 60 },
    ];
    // 8-9 holds an hour; 11-11:30 does not; 1 PM to 5 PM does.
    expect(freeStretches(taken, 60)).toEqual([
      { from: 480, to: 540 },
      { from: 780, to: 1020 },
    ]);
    expect(freeStretches(taken, 30)).toContainEqual({ from: 660, to: 690 });
  });

  it('is nothing on a day taken whole, and ignores what lies outside the working day', () => {
    expect(freeStretches([{ from: 0, to: 24 * 60 }], 30)).toEqual([]);
    expect(freeStretches([{ from: 5 * 60, to: 7 * 60 }], 60)).toEqual([{ from: 480, to: 1020 }]);
  });
});

describe('who is free that day', () => {
  it('takes a timed visit’s hours from its technician, and counts an Anytime visit without taking any', () => {
    const people = availability(
      day([
        row({ key: 'a', here: { startAt: at(9), endAt: at(10, 30), technician: 'Ada Lane' } }),
        row({ key: 'b' }),
        row({ key: 'c', technicianId: 't-zoe', here: { startAt: null, technician: 'Zoe Park' } }),
      ]),
      60,
      null,
    );
    expect(people).toEqual([
      { technicianId: 't-ada', name: 'Ada Lane', anytime: 1, timed: 1, free: [{ from: 480, to: 540 }, { from: 630, to: 1020 }] },
      { technicianId: 't-zoe', name: 'Zoe Park', anytime: 1, timed: 0, free: [{ from: 480, to: 1020 }] },
    ]);
  });

  it('takes an hour for a timed visit that says no end', () => {
    const [ada] = availability(day([row({ key: 'a', here: { startAt: at(13), technician: 'Ada Lane' } })]), 60, null);
    expect(ada!.free).toEqual([
      { from: 480, to: 780 },
      { from: 840, to: 1020 },
    ]);
  });

  it('does not let the visit being placed stand in its own way, nor a cancelled one in anybody’s', () => {
    const rows = [
      row({ key: 'mine', here: { startAt: at(9), endAt: at(10), technician: 'Ada Lane' } }),
      row({ key: 'off', status: 'CANCELLED', here: { startAt: at(11), endAt: at(12), technician: 'Ada Lane' } }),
    ];
    const [ada] = availability(day(rows), 60, 'mine');
    expect(ada).toMatchObject({ timed: 0, anytime: 0, free: [{ from: 480, to: 1020 }] });
  });

  it('has nobody for a day that has not been read', () => {
    expect(availability(undefined, 60, null)).toEqual([]);
  });
});
