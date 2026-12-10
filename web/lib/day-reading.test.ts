import type { AssignedStop, CurrentVisit, DayReading, DayStretch } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { labelsThatFit } from '@/components/map-portfolio';

import {
  dayBar,
  placesInOrder,
  readDay,
  readingToNow,
  stopItWasDoneAt,
  stopOnTheDay,
  trailByKind,
  unknownSilence,
} from './day-reading';

/**
 * The day as the map's panel lists it, from the timesheet's own reading (the
 * canvas the office approved on 2026-12-10). Times are minutes after 8 AM in
 * Texas (14:00 UTC).
 */
const T0 = Date.parse('2026-12-01T14:00:00.000Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

const stretch = (
  kind: DayStretch['kind'],
  from: number,
  to: number,
  over: Partial<DayStretch> = {},
): DayStretch => ({
  kind,
  placeId: null,
  startedAt: at(from),
  endedAt: at(to),
  seconds: (to - from) * 60,
  quietSeconds: kind === 'GENERAL' ? (to - from) * 60 : 0,
  distanceMeters: null,
  stop: null,
  ...over,
});

const PLACE_A = { id: 'b-a', name: '1 Sample St', latitude: 29.7, longitude: -95.4, inspectionIds: ['i-a'], jobber: [] };
const PLACE_B = { id: 'b-b', name: '2 Mock Ave', latitude: 29.8, longitude: -95.4, inspectionIds: ['i-b'], jobber: [] };

const reading = (stretches: DayStretch[]): DayReading => ({
  stretches,
  places: [PLACE_A, PLACE_B],
  firstFixAt: at(-31),
  lastFixAt: stretches[stretches.length - 1]?.endedAt ?? null,
  totals: { onSiteSeconds: 0, drivingSeconds: 0, stopSeconds: 0, generalSeconds: 0, stops: 0 },
});

const stop = (over: Partial<AssignedStop>): AssignedStop => ({
  inspectionId: 'i-a',
  buildingId: 'b-a',
  propertyName: '1 Sample St',
  inspectionType: 'MOVE_IN',
  status: 'COMPLETED',
  finishedAt: at(40),
  ...over,
});

const HARDWARE = {
  id: 'seg-9',
  latitude: 29.75,
  longitude: -95.4,
  kind: 'BUSINESS' as const,
  name: 'A Hardware Store',
  address: null,
  category: 'shop=hardware',
};

describe('readDay', () => {
  it('lists each stretch at a property as a card and what came between as one row', () => {
    const day = readDay(
      reading([
        stretch('ONSITE', 0, 40, { placeId: 'b-a' }),
        stretch('DRIVING', 40, 60, { distanceMeters: 11_000 }),
        stretch('STOP', 60, 88, { stop: HARDWARE }),
        stretch('DRIVING', 88, 95),
        stretch('ONSITE', 95, 130, { placeId: 'b-b' }),
      ]),
      [stop({}), stop({ inspectionId: 'i-b', buildingId: 'b-b', propertyName: '2 Mock Ave', finishedAt: at(125) })],
    );

    expect(day.map((item) => item.type)).toEqual(['visit', 'between', 'visit']);
    const between = day[1]!;
    expect(between.type === 'between' && between.pieces.map((piece) => piece.kind)).toEqual(['DRIVING', 'STOP', 'DRIVING']);
    expect(between.type === 'between' && between.away).toBe(false);
  });

  it('calls a step out of a property and back "away", and knows the second visit is a return', () => {
    const day = readDay(
      reading([
        stretch('ONSITE', 0, 30, { placeId: 'b-a' }),
        stretch('DRIVING', 30, 45),
        stretch('ONSITE', 45, 80, { placeId: 'b-a' }),
      ]),
      [stop({ finishedAt: at(78) })],
    );

    const [, away, back] = day;
    expect(away?.type === 'between' && away.away).toBe(true);
    expect(back?.type === 'visit' && back.returned).toBe(true);
    expect(back?.type === 'visit' && back.placeSeconds).toBe(65 * 60);
  });

  it('lists a done visit the positions never saw, at the time it was marked done', () => {
    const day = readDay(
      reading([stretch('ONSITE', 0, 30, { placeId: 'b-a' }), stretch('DRIVING', 30, 90), stretch('ONSITE', 90, 120, { placeId: 'b-b' })]),
      [stop({}), stop({ inspectionId: 'i-c', buildingId: null, propertyName: '3 Fixture Rd', finishedAt: at(60) })],
    );

    expect(day.map((item) => item.type)).toEqual(['visit', 'between', 'untimed', 'visit']);
  });
});

describe('what the panel says about a silence and a stop', () => {
  it('says nobody knows where they were only for a long silence that ended far away', () => {
    expect(unknownSilence([stretch('GENERAL', 0, 37, { distanceMeters: 6_000 })])).not.toBeNull();
    expect(unknownSilence([stretch('GENERAL', 0, 37, { distanceMeters: 300 })])).toBeNull();
    expect(unknownSilence([stretch('GENERAL', 0, 8, { distanceMeters: 6_000 })])).toBeNull();
  });

  it('offers the one stop a visit was marked done during as that property’s place', () => {
    const day = reading([
      stretch('ONSITE', 0, 30, { placeId: 'b-a' }),
      stretch('STOP', 40, 121, { stop: HARDWARE }),
      stretch('DRIVING', 121, 130),
    ]);
    // Marked done 3 minutes before they left the stop.
    expect(stopItWasDoneAt(stop({ finishedAt: at(118) }), day)?.stop?.id).toBe('seg-9');
    // Long after they left it.
    expect(stopItWasDoneAt(stop({ finishedAt: at(150) }), day)).toBeNull();
    // Not written down by the timesheet yet: nothing to read a place from.
    const unwritten = reading([stretch('STOP', 40, 121, { stop: { ...HARDWARE, id: null } })]);
    expect(stopItWasDoneAt(stop({ finishedAt: at(118) }), unwritten)).toBeNull();
  });

  it('splits the day bar by how long each stretch took', () => {
    const bar = dayBar(reading([stretch('ONSITE', 0, 30, { placeId: 'b-a' }), stretch('DRIVING', 30, 60)]));
    expect(bar.map((part) => [part.kind, part.share])).toEqual([
      ['ONSITE', 0.5],
      ['DRIVING', 0.5],
    ]);
  });
});

describe('what the map writes beside the day', () => {
  const day = reading([
    stretch('ONSITE', 0, 30, { placeId: 'b-b' }),
    stretch('DRIVING', 30, 40),
    stretch('STOP', 40, 68, { stop: HARDWARE }),
    stretch('DRIVING', 68, 80),
    stretch('ONSITE', 80, 135, { placeId: 'b-a' }),
    stretch('DRIVING', 135, 140),
    stretch('ONSITE', 140, 150, { placeId: 'b-b' }),
  ]);

  it('numbers the properties in the order they were first reached, with all their time on site', () => {
    expect(placesInOrder(day).map(({ place, order, onSiteSeconds }) => [order, place.id, onSiteSeconds / 60])).toEqual([
      [1, 'b-b', 40],
      [2, 'b-a', 55],
    ]);
  });

  it('says how far a stop was from the property they had come from', () => {
    const found = stopOnTheDay(day, 'seg-9');
    expect(found?.from?.id).toBe('b-b');
    // 0.05 degrees of latitude: about 5.6 km.
    expect(found?.meters).toBeGreaterThan(5_500);
    expect(found?.meters).toBeLessThan(5_600);
    expect(stopOnTheDay(day, 'seg-unknown')).toBeNull();
  });
});

describe('the trail in the four kinds', () => {
  const day = reading([
    stretch('ONSITE', 0, 30, { placeId: 'b-a' }),
    stretch('DRIVING', 30, 50),
    stretch('GENERAL', 50, 80),
    stretch('DRIVING', 80, 90),
    stretch('ONSITE', 90, 120, { placeId: 'b-b' }),
  ]);
  const ms = (minutes: number) => T0 + minutes * 60_000;

  it('colours each piece by the minute it ends in, and draws a silence straight across', () => {
    const lines = trailByKind(
      [
        // From home, into the first property's circle at 8:00.
        { points: [[1, 0], [1, 1], [2, 2], [3, 3]], times: [ms(-20), ms(0), ms(35), ms(48)] },
        { points: [[6, 6], [7, 7]], times: [ms(85), ms(95)] },
      ],
      day,
      false,
    );
    expect(lines.map((line) => [line.kind, line.points.length])).toEqual([
      ['OUTSIDE', 2],
      ['DRIVING', 3],
      ['GENERAL', 2],
      ['ONSITE', 2],
    ]);
  });

  it('draws after the last departure as driving while the day is happening', () => {
    const lines = trailByKind([{ points: [[1, 1], [2, 2]], times: [ms(110), ms(130)] }], day, true);
    expect(lines.map((line) => line.kind)).toEqual(['DRIVING']);
    expect(trailByKind([{ points: [[1, 1], [2, 2]], times: [ms(110), ms(130)] }], day, false)[0]!.kind).toBe('OUTSIDE');
  });

  it('draws nothing kinded from a server that sends no times', () => {
    expect(trailByKind([{ points: [[1, 1], [2, 2]] }], day, false)).toEqual([]);
  });
});

/**
 * Production, 2026-12-10: "On site 41 min" from the last position at 8:44,
 * beside a visit card and a map box saying 1 hr 21 min -- the phone indoors
 * and quiet, the technician still there.
 */
describe('a stay at the property they are still at', () => {
  const stillThere = (): DayReading => ({
    ...reading([stretch('DRIVING', -20, 0), stretch('ONSITE', 0, 41, { placeId: 'b-a' })]),
    totals: { onSiteSeconds: 41 * 60, drivingSeconds: 20 * 60, stopSeconds: 0, generalSeconds: 0, stops: 0 },
  });
  /** The visit under way as the card counts it: arrived at 0, counted at 81 minutes. */
  const underWay = (over: Partial<CurrentVisit> = {}): CurrentVisit => ({
    placeId: 'b-a',
    inspectionIds: ['i-a'],
    arrivedAt: at(0),
    source: 'TRAIL',
    onSiteSeconds: 81 * 60,
    remainingSeconds: 0,
    ...over,
  });

  it('runs to the moment the card counts to, however old the last position is', () => {
    const now = readingToNow(stillThere(), underWay())!;

    expect(now.totals.onSiteSeconds).toBe(81 * 60);
    expect(now.totals.drivingSeconds).toBe(20 * 60);
    expect(now.stretches[1]).toMatchObject({ startedAt: at(0), endedAt: at(81), seconds: 81 * 60 });
    expect(placesInOrder(now)[0]!.onSiteSeconds).toBe(81 * 60);
  });

  it('is left as it was read with no visit under way: a day that is over, or one with nothing on the card', () => {
    const day = stillThere();

    expect(readingToNow(day, null)).toBe(day);
    expect(readingToNow(day, undefined)).toBe(day);
  });

  it('never stretches a stay somewhere else, a drive, or a stay the card counts no further than', () => {
    const day = stillThere();
    const drive = reading([stretch('ONSITE', 0, 10, { placeId: 'b-a' }), stretch('DRIVING', 10, 23)]);

    expect(readingToNow(day, underWay({ placeId: 'b-b' }))).toBe(day);
    expect(readingToNow(drive, underWay())).toBe(drive);
    expect(readingToNow(day, underWay({ onSiteSeconds: 41 * 60 }))).toBe(day);
    expect(readingToNow(null, underWay())).toBeNull();
  });
});

describe('name labels on the map', () => {
  it('keeps the first of two labels that would cover each other, and both when apart', () => {
    expect(
      labelsThatFit([
        { id: 'picked', x: 100, y: 100, text: 'Pat · driving' },
        { id: 'other', x: 104, y: 110, text: 'Lee · last seen 2 h ago' },
      ]),
    ).toEqual(new Set(['picked']));
    expect(
      labelsThatFit([
        { id: 'picked', x: 100, y: 100, text: 'Pat' },
        { id: 'other', x: 100, y: 200, text: 'Lee' },
      ]),
    ).toEqual(new Set(['picked', 'other']));
  });

  /** Production, 2026-12-10: the first property's label hidden under the second's, a few streets away. */
  it('reads a label drawn under its point as centred across it', () => {
    const close = [
      { id: 'first', x: 100, y: 100, text: '1 · 1 Sample St · 15 min' },
      { id: 'second', x: 130, y: 108, text: '2 · 2 Mock Ave · 45 min' },
    ];
    expect(labelsThatFit(close, 'below')).toEqual(new Set(['first']));
    // To the left of the first, as a right-hand label would never clash.
    expect(
      labelsThatFit(
        [
          { id: 'first', x: 300, y: 100, text: '1 · 1 Sample St · 15 min' },
          { id: 'second', x: 200, y: 100, text: '2 · 2 Mock Ave · 45 min' },
        ],
        'below',
      ),
    ).toEqual(new Set(['first']));
    expect(
      labelsThatFit(
        [
          { id: 'first', x: 100, y: 100, text: '1 · 1 Sample St · 15 min' },
          { id: 'second', x: 100, y: 160, text: '2 · 2 Mock Ave · 45 min' },
        ],
        'below',
      ),
    ).toEqual(new Set(['first', 'second']));
  });
});
