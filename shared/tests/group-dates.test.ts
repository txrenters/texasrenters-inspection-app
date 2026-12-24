import { describe, expect, it } from 'vitest';

import { groupDatesInOrder, type GroupDay } from '../src/contracts/group-dates.js';
import { layoutEveryDay, type PlannableDay, type PlannableStop } from '../src/contracts/quarter-assignment.js';

const GROUPS = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7'];

const dateOf = (index: number) => new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10);

/** Days from 1 October 2026, `room` people out on each; the 5th is a Monday kept free. */
const calendar = (count: number, room: number): GroupDay[] =>
  Array.from({ length: count }, (_, index) => ({
    date: dateOf(index),
    room,
    ...(dateOf(index) === '2026-10-05' ? { keptFree: true } : {}),
  }));

describe('the date each group falls on', () => {
  it('goes by number from the first day, one for each person out, past a Monday kept free', () => {
    expect([...groupDatesInOrder(GROUPS, calendar(8, 1), new Map())]).toEqual([
      ['g1', '2026-10-01'],
      ['g2', '2026-10-02'],
      ['g3', '2026-10-03'],
      ['g4', '2026-10-04'],
      ['g5', '2026-10-06'],
      ['g6', '2026-10-07'],
      ['g7', '2026-10-08'],
    ]);
    expect(groupDatesInOrder(GROUPS, calendar(8, 3), new Map()).get('g4')).toBe('2026-10-02');
  });

  it('keeps a chosen date and moves the rest up round it', () => {
    const dates = groupDatesInOrder(GROUPS, calendar(9, 1), new Map([['g1', '2026-10-05'], ['g7', '2026-10-01']]));

    expect(dates.get('g7')).toBe('2026-10-01');
    expect(dates.get('g1')).toBe('2026-10-05');
    expect(dates.get('g2')).toBe('2026-10-02');
  });

  it('leaves out a group the days run out before', () => {
    const dates = groupDatesInOrder(GROUPS, calendar(3, 1), new Map());

    expect([...dates.keys()]).toEqual(['g1', 'g2', 'g3']);
  });

  /**
   * The dialog must not show one thing and the build do another: the same
   * groups, days and chosen dates through both, over many made-up choices.
   */
  it('says what the build does', () => {
    const stops: PlannableStop[] = GROUPS.map((id, index) => ({
      stopId: id,
      sequence: index + 1,
      latitude: 29.6 + index * 0.05,
      longitude: -95.4,
      onSiteMinutes: 20,
      inspectionType: 'OCCUPIED',
    }));
    let seed = 7;
    const draw = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
    for (let round = 0; round < 200; round += 1) {
      const people = ['moses', 'kevin', 'emanuel'].slice(0, 1 + draw(3));
      const count = 3 + draw(8);
      // Some on a day nobody is left for, some on no day of the plan at all.
      const chosen = new Map(GROUPS.filter(() => draw(3) === 0).map((id) => [id, dateOf(draw(count + 2))]));
      const days = calendar(count, people.length);
      const asDays = (keptFree: boolean): PlannableDay[] =>
        days.filter((day) => Boolean(day.keptFree) === keptFree).map((day) => ({ date: day.date, technicianIds: people }));

      const { crews, unplaced } = layoutEveryDay(stops, asDays(false), {
        presetGroups: GROUPS.map((id) => [id]),
        presetDates: new Map([...chosen].map(([id, date]) => [GROUPS.indexOf(id), date])),
        rescheduleMondays: asDays(true),
        // A group of one each, and no room to squeeze another in.
        limits: { maxOnSiteMinutes: 20, minStopsPerDay: 1, maxStopsPerDay: 1 },
      });

      const built = new Map(crews.map((day) => [GROUPS[day.preset!]!, day.date]));
      const expected = groupDatesInOrder(GROUPS, days, chosen);
      expect(Object.fromEntries(built), JSON.stringify({ people, count, chosen: [...chosen] })).toEqual(
        Object.fromEntries(expected),
      );
      expect(unplaced).toHaveLength(GROUPS.length - expected.size);
    }
  });
});
