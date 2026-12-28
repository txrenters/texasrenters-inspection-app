import type { JobberDayComparison, JobberDayRow, RouteOrderResult } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { anytimeEnds, milesLabel, routeOrderWords, routeOrdersWords } from './route-order';

/** What the office is told once "Optimize route" has answered (2026-12-22). Invented. */
const result = (over: Partial<RouteOrderResult> = {}): RouteOrderResult => ({
  technicianId: 't-ada',
  date: '2026-12-22',
  inspectionIds: ['a', 'b', 'c'],
  placed: 3,
  unplaced: 0,
  meters: 8690,
  reused: false,
  ...over,
});

describe('what Optimize route says', () => {
  it('writes metres as miles', () => {
    expect(milesLabel(8690)).toBe('5.4 mi');
    expect(milesLabel(0)).toBe('0.0 mi');
  });

  it('says how many were put in order and how far round, as the crow flies', () => {
    expect(routeOrderWords(result(), 'Ada Lane')).toEqual({
      title: 'Ada Lane’s route is in order',
      description: '3 Anytime visits, 5.4 mi as the crow flies.',
    });
  });

  it('says which were left last for having no place, and when the answer was the saved one', () => {
    expect(routeOrderWords(result({ unplaced: 1, reused: true }), 'Ada Lane').description).toBe(
      '3 Anytime visits, 5.4 mi as the crow flies. 1 with no place on the map is last. The same stops as before: the saved order.',
    );
  });

  it('says there is nothing to put in order for fewer than two placed visits, and why', () => {
    expect(routeOrderWords(result({ placed: 1 }), 'Ada Lane')).toEqual({
      title: 'Nothing to put in order for Ada Lane',
      description: 'They have fewer than two Anytime visits that day.',
    });
    expect(routeOrderWords(result({ placed: 0, unplaced: 3 }), 'Ada Lane').description).toBe(
      'Their Anytime visits that day have no place on the map yet.',
    );
  });
});

/**
 * Jobber's "Optimize anytime appointments" window (the office, 2026-12-28): which visit "Keep first
 * appointment(s)" and "Keep last appointment(s)" hold, and what the office is told afterwards. Invented.
 */
describe('the first and last of a person’s Anytime visits, as the Day view lists them', () => {
  const visit = (id: string, over: Partial<JobberDayRow> = {}): JobberDayRow => ({
    key: id,
    inspectionId: id,
    jobberVisitId: null,
    property: `${id} St`,
    inspectionType: 'MAINTENANCE',
    status: 'SCHEDULED',
    technicianId: 't-ada',
    here: { startAt: null, technician: 'Ada Lane' },
    jobber: null,
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: null,
    ...over,
  });
  const dayOf = (rows: JobberDayRow[], otherWork: unknown[] = []) => ({ rows, otherWork, technicians: [], team: [], items: [] }) as unknown as JobberDayComparison;

  it('reads them in the saved order when there is one, not by name', () => {
    const day = dayOf([
      visit('a', { here: { startAt: null, technician: 'Ada Lane', order: 2 } }),
      visit('b', { here: { startAt: null, technician: 'Ada Lane', order: 0 } }),
      visit('c', { here: { startAt: null, technician: 'Ada Lane', order: 1 } }),
    ]);
    expect(anytimeEnds(day, 't-ada')).toEqual({ first: 'b', last: 'a' });
  });

  it('reads them by name where no order was saved', () => {
    expect(anytimeEnds(dayOf([visit('m'), visit('z'), visit('b')]), 't-ada')).toEqual({ first: 'b', last: 'z' });
  });

  it('leaves out a visit with a clock time, a cancelled one, another person’s, and work only Jobber has', () => {
    const day = dayOf(
      [
        visit('a-timed', { here: { startAt: '2026-12-28T15:00:00.000Z', technician: 'Ada Lane' } }),
        visit('b'),
        visit('c'),
        visit('y-cancelled', { status: 'CANCELLED' }),
        visit('z-zoe', { technicianId: 't-zoe' }),
      ],
      [{ jobberVisitId: 'jv-1', property: 'A Jobber St', technicianId: 't-ada', technicianIds: ['t-ada'], startAt: null, technician: 'Ada Lane', title: 'A key pickup', reason: '', order: 0 }],
    );
    expect(anytimeEnds(day, 't-ada')).toEqual({ first: 'b', last: 'c' });
  });

  it('is the same visit at both ends for one visit, and nobody for none or a day not read', () => {
    expect(anytimeEnds(dayOf([visit('a')]), 't-ada')).toEqual({ first: 'a', last: 'a' });
    expect(anytimeEnds(dayOf([]), 't-ada')).toEqual({ first: null, last: null });
    expect(anytimeEnds(undefined, 't-ada')).toEqual({ first: null, last: null });
  });
});

describe('what Optimize anytime appointments says', () => {
  it('counts the routes put in order and the way round them all', () => {
    expect(routeOrdersWords([result(), result({ technicianId: 't-zoe', meters: 1609.344 })])).toEqual({
      title: '2 routes are in order',
      description: '6.4 mi in all, as the crow flies.',
    });
  });

  it('says which were already in that order, which visits are last for having no place, and which days had nothing', () => {
    expect(routeOrdersWords([result({ reused: true, unplaced: 1 }), result({ placed: 0, inspectionIds: [], meters: 0 })])).toEqual({
      title: '1 route is in order',
      description: '5.4 mi in all, as the crow flies. 1 already in that order. 1 visit with no place on the map is last. 1 day had nothing to put in order.',
    });
  });

  it('says so when nobody picked had anything to put in order', () => {
    expect(routeOrdersWords([result({ placed: 1 }), result({ placed: 0 })]).title).toBe('Nothing to put in order');
  });
});
