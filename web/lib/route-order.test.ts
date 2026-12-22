import type { RouteOrderResult } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { milesLabel, routeOrderWords } from './route-order';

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
