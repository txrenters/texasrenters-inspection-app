import { describe, expect, it } from 'vitest';

import {
  dayWithOrders,
  droppedClock,
  jobberUserOf,
  movedSchedule,
  movedTeam,
  movedToDay,
  reorderedVisits,
  handOrder,
} from './schedule-drag';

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

/** The office, 2026-12-08, on the Week view: "drag to date or technician to reasign or reschedule". */
describe('a visit card dropped on a day of the Week view', () => {
  const anytime = { startDate: '2026-12-07', endDate: '2026-12-07', startTime: null, endTime: null };
  const timed = { ...anytime, startTime: '09:00', endTime: '11:00' };

  it('starts on the day it is dropped on', () => {
    expect(movedToDay(anytime, '2026-12-09', null)).toEqual({ ...anytime, startDate: '2026-12-09', endDate: '2026-12-09' });
    // An earlier day is a day like any other.
    expect(movedToDay(anytime, '2026-12-06', null)).toEqual({ ...anytime, startDate: '2026-12-06', endDate: '2026-12-06' });
  });

  it('has no clock time on the Anytime row, and starts at the hour it lands on', () => {
    expect(movedToDay(timed, '2026-12-09', null)).toEqual({ ...anytime, startDate: '2026-12-09', endDate: '2026-12-09' });
    // As long as it was: two hours.
    expect(movedToDay(timed, '2026-12-09', '13:30')).toEqual({
      startDate: '2026-12-09',
      endDate: '2026-12-09',
      startTime: '13:30',
      endTime: '15:30',
    });
    // One with no time gets an hour, as on the Day view.
    expect(movedToDay(anytime, '2026-12-09', '08:00')).toEqual({
      startDate: '2026-12-09',
      endDate: '2026-12-09',
      startTime: '08:00',
      endTime: '09:00',
    });
  });

  it('lasts as many days as it did, over the end of a month and of a year', () => {
    const long = { startDate: '2026-12-07', endDate: '2026-12-09', startTime: null, endTime: null };
    expect(movedToDay(long, '2026-12-30', null)).toEqual({ ...long, startDate: '2026-12-30', endDate: '2027-01-01' });
    // The night the clocks go forward in Texas is a day like any other: a date has no clock in it.
    expect(movedToDay({ ...long, startDate: '2027-03-12', endDate: '2027-03-13' }, '2027-03-14', null)).toEqual({
      ...long,
      startDate: '2027-03-14',
      endDate: '2027-03-15',
    });
  });

  it('keeps its clock time on a day of the Month view, which has no hours to drop on', () => {
    expect(movedToDay(timed, '2026-12-21')).toEqual({ ...timed, startDate: '2026-12-21', endDate: '2026-12-21' });
    expect(movedToDay(anytime, '2026-12-21')).toEqual({ ...anytime, startDate: '2026-12-21', endDate: '2026-12-21' });
    // Two days from nine: still two days from nine.
    const long = { startDate: '2026-12-07', endDate: '2026-12-08', startTime: '09:00', endTime: '08:00' };
    expect(movedToDay(long, '2026-12-31')).toEqual({ ...long, startDate: '2026-12-31', endDate: '2027-01-01' });
    // Its own day: nothing to change.
    expect(movedToDay(timed, '2026-12-07')).toBeNull();
  });

  it('changes only the time on its own day, and nothing where nothing would change', () => {
    expect(movedToDay(timed, '2026-12-07', null)).toEqual(anytime);
    expect(movedToDay(timed, '2026-12-07', '13:00')).toEqual({ ...timed, startTime: '13:00', endTime: '15:00' });
    expect(movedToDay(anytime, '2026-12-07', null)).toBeNull();
    expect(movedToDay(timed, '2026-12-07', '09:00')).toBeNull();
  });
});

/** The office, 2026-12-04: "when dragging the cards in calendar for route optimiziation, the map should also change". Places invented. */
describe("a card dragged up or down a person's Anytime list", () => {
  const card = (id: string, order: number | null) => ({ key: `work:${id}`, jobberVisitId: id, order });
  const list = [card('a', 3), card('b', 7), card('c', 16), card('d', 20)];

  it('hands the places the list already holds out again in the new order, and names only the visits that changed', () => {
    // The last card to the top: every visit moves down one place.
    expect(reorderedVisits(list, 'work:d', 0)).toEqual([
      { jobberVisitId: 'd', order: 3 },
      { jobberVisitId: 'a', order: 7 },
      { jobberVisitId: 'b', order: 16 },
      { jobberVisitId: 'c', order: 20 },
    ]);
    // Past one other: two visits change and the rest of the day is left alone.
    expect(reorderedVisits(list, 'work:a', 1)).toEqual([
      { jobberVisitId: 'b', order: 3 },
      { jobberVisitId: 'a', order: 7 },
    ]);
    expect(reorderedVisits(list, 'work:b', 3)).toEqual([
      { jobberVisitId: 'c', order: 7 },
      { jobberVisitId: 'd', order: 16 },
      { jobberVisitId: 'b', order: 20 },
    ]);
  });

  it('changes nothing when it is let go where it was, or past either end of the list', () => {
    expect(reorderedVisits(list, 'work:b', 1)).toEqual([]);
    expect(reorderedVisits(list, 'work:a', -4)).toEqual([]);
    expect(reorderedVisits(list, 'work:d', 99)).toEqual([]);
    expect(reorderedVisits(list, 'work:nobody', 0)).toEqual([]);
  });

  it('numbers the list afresh when a visit has no place yet, or two have the same one', () => {
    expect(reorderedVisits([card('a', 5), card('b', null), card('c', null)], 'work:c', 0)).toEqual([
      { jobberVisitId: 'c', order: 1 },
      { jobberVisitId: 'a', order: 2 },
      { jobberVisitId: 'b', order: 3 },
    ]);
    expect(reorderedVisits([card('a', 2), card('b', 2)], 'work:b', 0)).toEqual([
      { jobberVisitId: 'b', order: 1 },
      // 'a' is second and already at 2: not sent again.
    ]);
  });

  it('gives no place to a task, an event or a visit only here, and will not move one', () => {
    const task = { key: 'item:1', jobberVisitId: null, order: null };
    const mixed = [card('a', 3), card('b', 7), task];
    expect(reorderedVisits(mixed, 'item:1', 0)).toEqual([]);
    // Dropped under the task at the foot: it is still last of the visits, so nothing changes.
    expect(reorderedVisits(mixed, 'work:b', 2)).toEqual([]);
    expect(reorderedVisits(mixed, 'work:b', 0)).toEqual([
      { jobberVisitId: 'b', order: 3 },
      { jobberVisitId: 'a', order: 7 },
    ]);
  });

  it('keeps a long day to the visits the card passed: one of sixty moved up five is six writes, not sixty', () => {
    const day = Array.from({ length: 60 }, (_, index) => card(`v${index}`, index * 2));
    expect(reorderedVisits(day, 'work:v40', 35)).toHaveLength(6);
    // The worst case, the foot of the day to its head, is the whole list and no more.
    expect(reorderedVisits(day, 'work:v59', 0)).toHaveLength(60);
  });

  it('reads the day in its new order at once, an inspection and other Jobber work alike, without changing the day it was given', () => {
    const day = {
      rows: [
        { key: 'i', jobberVisitId: 'a', jobber: { order: 3 } },
        { key: 'h', jobberVisitId: null, jobber: null },
      ],
      otherWork: [{ jobberVisitId: 'b', order: 7 }, { jobberVisitId: 'z', order: 9 }],
    } as never as Parameters<typeof dayWithOrders>[0];
    const next = dayWithOrders(day, [
      { jobberVisitId: 'b', order: 3 },
      { jobberVisitId: 'a', order: 7 },
    ]);
    expect(next.rows.map((row) => row.jobber?.order ?? null)).toEqual([7, null]);
    expect(next.otherWork.map((work) => work.order)).toEqual([3, 9]);
    expect(day.rows[0]!.jobber!.order).toBe(3);
  });
});

/** Schedule later (2026-12-21): a visit on no day that is dropped on one is on that day. */
describe('a visit on no day, dropped on one', () => {
  const later = { startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null, later: true };

  it('is given the day, and is no longer for later, even on the day its boxes were left at', () => {
    expect(movedToDay(later, '2026-12-23')).toEqual({ startDate: '2026-12-23', endDate: '2026-12-23', startTime: null, endTime: null });
    expect(movedToDay(later, '2026-12-21')).toEqual({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null });
    expect(movedToDay(later, '2026-12-21', null)).toEqual({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null });
    expect(movedToDay(later, '2026-12-21', '09:00')).toMatchObject({ startTime: '09:00', endTime: '10:00' });
    expect(movedToDay(later, '2026-12-21', '09:00')).not.toHaveProperty('later');
  });
});

// The office, 2026-12-23, of a column of visits and a task only this app has: "why i cant drag? it keeps on coming back".
describe("a person's Anytime cards put in order by hand", () => {
  const list = [
    { key: 'item:key', id: 'task-key' },
    { key: 'a', id: 'insp-a' },
    { key: 'jobber:1', id: null },
    { key: 'b', id: 'insp-b' },
  ];

  it("is this app's own cards top to bottom, with the dragged one where it was let go", () => {
    expect(handOrder(list, 'b', 0)).toEqual(['insp-b', 'task-key', 'insp-a']);
    expect(handOrder(list, 'item:key', 3)).toEqual(['insp-a', 'insp-b', 'task-key']);
    expect(handOrder(list, 'a', 2)).toEqual(['task-key', 'insp-a', 'insp-b']);
  });

  it("is nothing for a card let go where it was, and for one that is only Jobber's", () => {
    expect(handOrder(list, 'a', 1)).toBeNull();
    expect(handOrder(list, 'jobber:1', 0)).toBeNull();
    expect(handOrder(list, 'gone', 0)).toBeNull();
  });
});
