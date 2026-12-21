import {
  addBusinessDays,
  alreadyDone,
  businessDayOnOrAfter,
  suggestDay,
  type DayStop,
} from '../src/work-orders/work-order-day-suggestion';

/**
 * Which day a work order should be done on, by the office's rules
 * (2026-12-01): an emergency the same day it is created; anything else once it
 * is 24 hours old, within 4 business days, beside the technician's other work.
 * Days are Texas days. 2026-11-30 is a Monday. Places invented.
 */

const HOME = { latitude: 29.76, longitude: -95.37 };
const stop = (buildingId: string, latitude: number, longitude: number): DayStop => ({
  buildingId,
  property: `${buildingId} St`,
  latitude,
  longitude,
});
/** About 3 miles north of HOME, and about 30. */
const NEAR = stop('near', 29.803, -95.37);
const FAR = stop('far', 30.19, -95.37);
const NONE = new Map<string, DayStop[]>();

describe('business days', () => {
  it('skips the weekend', () => {
    expect(addBusinessDays('2026-11-30', 4)).toBe('2026-12-04'); // Mon -> Fri
    expect(addBusinessDays('2026-12-03', 4)).toBe('2026-12-09'); // Thu -> Wed
    expect(addBusinessDays('2026-12-05', 1)).toBe('2026-12-07'); // Sat -> Mon
    expect(businessDayOnOrAfter('2026-12-05')).toBe('2026-12-07');
    expect(businessDayOnOrAfter('2026-12-07')).toBe('2026-12-07');
  });
});

describe('an emergency', () => {
  it('is done the same day it is created, weekend or not', () => {
    const day = suggestDay({ today: '2026-12-05', created: '2026-12-05', emergency: true, place: HOME, stopsByDay: NONE });
    expect(day).toEqual({ date: '2026-12-05', dueBy: '2026-12-05', overdue: false, rule: 'EMERGENCY', near: null });
  });

  it('is today, and late, once the day it was created has gone', () => {
    const day = suggestDay({ today: '2026-12-02', created: '2026-11-30', emergency: true, place: HOME, stopsByDay: NONE });
    expect(day).toMatchObject({ date: '2026-12-02', dueBy: '2026-11-30', overdue: true, rule: 'EMERGENCY' });
  });

  it("says which of the technician's stops it is beside that day", () => {
    const day = suggestDay({
      today: '2026-11-30',
      created: '2026-11-30',
      emergency: true,
      place: HOME,
      stopsByDay: new Map([['2026-11-30', [FAR, NEAR]]]),
    });
    expect(day.near).toMatchObject({ buildingId: 'near', property: 'near St' });
    expect(day.near?.miles).toBeGreaterThan(2);
    expect(day.near?.miles).toBeLessThan(4);
  });
});

describe('a job that is not an emergency', () => {
  it('is not scheduled before it is 24 hours old, and is due 4 business days after it was created', () => {
    const day = suggestDay({ today: '2026-11-30', created: '2026-11-30', emergency: false, place: HOME, stopsByDay: NONE });
    expect(day).toEqual({ date: '2026-12-01', dueBy: '2026-12-04', overdue: false, rule: 'EARLIEST', near: null });
  });

  it('is never put on a weekend', () => {
    // Created Friday: the day after is Saturday, so Monday; due the Thursday after.
    const day = suggestDay({ today: '2026-12-04', created: '2026-12-04', emergency: false, place: HOME, stopsByDay: NONE });
    expect(day).toMatchObject({ date: '2026-12-07', dueBy: '2026-12-10' });
  });

  it('goes on the day the technician already has work nearby, not simply the first day', () => {
    const day = suggestDay({
      today: '2026-11-30',
      created: '2026-11-30',
      emergency: false,
      place: HOME,
      stopsByDay: new Map([
        ['2026-12-01', [FAR]],
        ['2026-12-03', [NEAR]],
      ]),
    });
    expect(day).toMatchObject({ date: '2026-12-03', rule: 'CLUSTER', overdue: false });
    expect(day.near?.buildingId).toBe('near');
  });

  it('takes the earlier of two days as near, and the nearer of two days', () => {
    const both = new Map([
      ['2026-12-02', [NEAR]],
      ['2026-12-03', [NEAR]],
    ]);
    expect(suggestDay({ today: '2026-11-30', created: '2026-11-30', emergency: false, place: HOME, stopsByDay: both }).date).toBe('2026-12-02');
    const nearer = new Map([
      ['2026-12-02', [stop('five', 29.832, -95.37)]],
      ['2026-12-04', [stop('one', 29.774, -95.37)]],
    ]);
    expect(suggestDay({ today: '2026-11-30', created: '2026-11-30', emergency: false, place: HOME, stopsByDay: nearer }).date).toBe('2026-12-04');
  });

  it('does not count work too far away to be the same cluster, or work on a day the rules do not allow', () => {
    const day = suggestDay({
      today: '2026-11-30',
      created: '2026-11-30',
      emergency: false,
      place: HOME,
      stopsByDay: new Map([
        ['2026-11-30', [NEAR]], // too soon: not 24 hours old
        ['2026-12-02', [FAR]], // 30 miles: another cluster
        ['2026-12-08', [NEAR]], // past the 4 business days
      ]),
    });
    expect(day).toMatchObject({ date: '2026-12-01', rule: 'EARLIEST', near: null });
  });

  it('cannot cluster a property with no place, or with nobody suggested', () => {
    const stops = new Map([['2026-12-03', [NEAR]]]);
    expect(suggestDay({ today: '2026-11-30', created: '2026-11-30', emergency: false, place: null, stopsByDay: stops })).toMatchObject({
      date: '2026-12-01',
      rule: 'EARLIEST',
      near: null,
    });
  });

  it('is late once the 4 business days have gone, and then the first day still possible', () => {
    const day = suggestDay({ today: '2026-12-12', created: '2026-11-30', emergency: false, place: HOME, stopsByDay: NONE });
    // Saturday the 12th: the next business day is Monday the 14th.
    expect(day).toMatchObject({ date: '2026-12-14', dueBy: '2026-12-04', overdue: true, rule: 'EARLIEST' });
  });

  it('is never suggested for a day already gone', () => {
    const day = suggestDay({ today: '2026-12-03', created: '2026-11-30', emergency: false, place: HOME, stopsByDay: NONE });
    expect(day).toMatchObject({ date: '2026-12-03', overdue: false });
  });
});

describe('a work order already done', () => {
  it('is one the maintenance app marked completed, or one Jobber has nothing left to do on', () => {
    expect(alreadyDone({ work_order: { completed_date: '2026-11-30' } }, false)).toBe(true);
    expect(alreadyDone({ work_order: { completed_date: null } }, true)).toBe(true);
    expect(alreadyDone({ work_order: { completed_date: '  ' } }, false)).toBe(false);
    expect(alreadyDone({ work_order: {} }, false)).toBe(false);
    // Work order 44808 (2026-12-21): verified and waiting on its bill, with no completed date, and still suggested.
    expect(alreadyDone({ work_order: { completed_date: null, service_status: 'COMPLETED - VERIFIED - WAITING ON BILL' } }, false)).toBe(true);
    expect(alreadyDone({ work_order: { service_status: 'Service Completed - Call Tenant for Followup' } }, false)).toBe(true);
    // Work still to do is still suggested, whatever word its status starts with.
    expect(alreadyDone({ work_order: { service_status: 'Scheduled' } }, false)).toBe(false);
    expect(alreadyDone({ work_order: { service_status: 'New' } }, false)).toBe(false);
    expect(alreadyDone({ work_order: { service_status: 'Not completed - needs parts' } }, false)).toBe(false);
    expect(alreadyDone(null, false)).toBe(false);
  });
});
