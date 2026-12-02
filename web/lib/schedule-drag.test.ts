import { describe, expect, it } from 'vitest';

import { droppedClock, jobberUserOf, movedSchedule, movedTeam } from './schedule-drag';

/** The office, 2026-12-03: "can we make the card likee draggable? the same as in jobber". People invented. */
describe('a visit card dragged to another column', () => {
  it('takes off the person it was dragged from and puts on the one it is dropped on', () => {
    expect(movedTeam(['ada'], 'ada', 'ben')).toEqual(['ben']);
  });

  it('leaves anybody else on it where they are', () => {
    expect(movedTeam(['ada', 'cy'], 'ada', 'ben')).toEqual(['cy', 'ben']);
    // Dropped on somebody already on it: the one it came from comes off, nobody is on it twice.
    expect(movedTeam(['ada', 'ben'], 'ada', 'ben')).toEqual(['ben']);
  });

  it('gives an unassigned visit to the person, and takes one back to Unassigned', () => {
    expect(movedTeam([], null, 'ben')).toEqual(['ben']);
    expect(movedTeam(['ada'], 'ada', null)).toEqual([]);
    expect(movedTeam(['ada', 'cy'], 'ada', null)).toEqual(['cy']);
  });

  it('changes nothing when dropped where it was', () => {
    expect(movedTeam(['ada'], 'ada', 'ada')).toBeNull();
    expect(movedTeam([], null, null)).toBeNull();
  });

  it('finds the Jobber person a column stands for', () => {
    const people = [
      { jobberUserId: 'ada', name: 'Ada Example', email: null, technicianId: 't-ada' },
      { jobberUserId: 'old', name: 'Somebody Else', email: null, technicianId: null },
    ];
    expect(jobberUserOf(people, 't-ada')).toBe('ada');
    expect(jobberUserOf(people, 't-new')).toBeNull();
    expect(jobberUserOf(people, null)).toBeNull();
  });
});

describe('a visit card dropped on the hours', () => {
  const anytime = { startDate: '2026-12-03', endDate: '2026-12-03', startTime: null, endTime: null };

  it('rounds the drop down to the half hour, inside the day', () => {
    expect(droppedClock(9 * 60 + 44)).toBe('09:30');
    expect(droppedClock(9 * 60)).toBe('09:00');
    expect(droppedClock(-20)).toBe('00:00');
    expect(droppedClock(24 * 60 + 5)).toBe('23:30');
  });

  it('gives an Anytime visit a start and an hour', () => {
    expect(movedSchedule(anytime, '09:30')).toEqual({ ...anytime, startTime: '09:30', endTime: '10:30' });
  });

  it('keeps the length of one that already had a time, and does not run past midnight', () => {
    const timed = { ...anytime, startTime: '08:00', endTime: '10:30' };
    expect(movedSchedule(timed, '13:00')).toEqual({ ...timed, startTime: '13:00', endTime: '15:30' });
    expect(movedSchedule(timed, '23:00')).toEqual({ ...timed, startTime: '23:00', endTime: '23:59' });
  });

  it('keeps the end of a visit that ends on a later day', () => {
    const long = { startDate: '2026-12-03', endDate: '2026-12-04', startTime: '08:00', endTime: '07:00' };
    expect(movedSchedule(long, '13:00')).toEqual({ ...long, startTime: '13:00' });
  });

  it('takes the time off on the Anytime row, and changes nothing when nothing would change', () => {
    const timed = { ...anytime, startTime: '08:00', endTime: '09:00' };
    expect(movedSchedule(timed, null)).toEqual(anytime);
    expect(movedSchedule(anytime, null)).toBeNull();
    expect(movedSchedule(timed, '08:00')).toBeNull();
  });
});
