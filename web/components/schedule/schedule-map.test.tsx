import type { JobberDayRow, PropertyPosition } from '@texasrenters/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDraftStore, ScheduleDraftContext } from '@/lib/schedule-draft';
import { createHoverStore, ScheduleHoverContext } from '@/lib/schedule-hover';

import { allInView, arrowHeads, bearing, dayRuns, hoverLabelPlace, joinedOutOfView, notOnMap, NOT_ON_MAP_WORDS, nowMarks, pinsOf, runArrows, ScheduleMap, taskPins, techniciansNow } from './schedule-map';

/**
 * The map beside the Schedule: only the shown day's properties, drawn as
 * Jobber draws them (the office, 2026-12-01: "make the arrow the same as
 * jobber, also the icons") -- a straight arrow from each of a technician's
 * stops to the next, and a pin that says to do, completed or nobody assigned.
 * Nothing is asked of Mapbox for a route. Places invented.
 */

const seen = vi.hoisted(() => ({
  portfolio: null as null | {
    properties: readonly { id: string }[];
    pins?: ReadonlyMap<string, string> | null;
    highlighted?: ReadonlySet<string> | null;
    searched?: ReadonlySet<string> | null;
    selectedPropertyId?: string | null;
  },
  routesRead: 0,
  // Where the console holds each technician to be, as the Technician map reads it.
  live: [] as unknown[],
  // And each phone, as that map reads it.
  phones: [] as unknown[],
  sources: {} as Record<string, { features: { properties: Record<string, unknown>; geometry: { coordinates: unknown } }[] }>,
}));

const went = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (path: string) => went.to.push(path) }) }));
vi.mock('@/components/console-map', () => ({
  ConsoleMap: ({ portfolio, children }: { portfolio: NonNullable<(typeof seen)['portfolio']>; children?: ReactNode }) => {
    seen.portfolio = portfolio;
    return <div>the map{children}</div>;
  },
}));
vi.mock('react-map-gl/mapbox', () => ({
  Layer: () => null,
  Marker: ({ children, onClick }: { children?: ReactNode; onClick?: (event: { originalEvent: { stopPropagation: () => void } }) => void }) => (
    <div onClick={onClick ? () => onClick({ originalEvent: { stopPropagation: () => undefined } }) : undefined}>{children}</div>
  ),
  Source: ({ id, data }: { id: string; data: (typeof seen)['sources'][string] }) => {
    seen.sources[id] = data;
    return null;
  },
  useMap: () => ({ current: null }),
}));

const place = (id: string, latitude: number, longitude: number) =>
  ({ id, latitude, longitude, name: id, tbpEnrolled: true }) as unknown as PropertyPosition;
const PLACES = [place('b-1', 29.9, -95.6), place('b-2', 29.8, -95.5), place('b-3', 29.7, -95.4), place('b-far', 30.4, -95.9)];
const DAY = [
  { technicianId: 'tech-a', displayName: 'Ada Lane', stops: [{ buildingId: 'b-1' }, { buildingId: 'b-2' }] },
  { technicianId: 'tech-z', displayName: 'Zoe Park', stops: [{ buildingId: 'b-3' }, { buildingId: null }] },
];

vi.mock('@/lib/queries', () => ({
  useMapAssignments: () => ({ data: DAY, isLoading: false }),
  usePropertyLocations: () => ({ data: PLACES }),
  useTechnicianLocations: () => ({ data: seen.live }),
  useTechnicianPhones: () => ({ data: seen.phones }),
  // The technician map's road routes: this map must never read them.
  useTechnicianRoutes: () => {
    seen.routesRead += 1;
    return [];
  },
}));

beforeEach(() => {
  seen.portfolio = null;
  seen.routesRead = 0;
  seen.live = [];
  seen.sources = {};
});

/** A visit as far as the map reads it: where it is, who is on it, and where it stands. */
const visit = (buildingId: string | null, over: Partial<JobberDayRow> = {}) =>
  ({
    key: `row-${buildingId}-${Math.random()}`,
    buildingId,
    property: buildingId ?? 'No place',
    inspectionId: 'insp',
    status: 'SCHEDULED',
    technicianId: 'tech-a',
    technicianIds: ['tech-a'],
    jobber: null,
    ...over,
  }) as unknown as JobberDayRow;
const shownAt = (...buildingIds: (string | null)[]) => buildingIds.map((buildingId) => visit(buildingId));
const zoe = { technicianId: 'tech-z', technicianIds: ['tech-z'] };
const NAMES = new Map([
  ['tech-a', 'Ada Lane'],
  ['tech-z', 'Zoe Park'],
]);
const NOBODY_HIDDEN: ReadonlySet<string> = new Set();
const mapOf = (rows = shownAt('b-1', 'b-2', 'b-3'), hidden = NOBODY_HIDDEN) => (
  <ScheduleMap date="2026-11-02" hiddenTechnicians={hidden} names={NAMES} rows={rows} />
);

describe('the Schedule map', () => {
  it("draws only the day's properties, not the rest of the portfolio", () => {
    render(mapOf());
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-2', 'b-3']);
  });

  it('pins what the calendar shows -- its filters, and Jobber’s own work -- and says what it cannot place (2026-11-26)', () => {
    // b-far is Jobber work on the calendar no technician here has; b-2 is filtered off the calendar.
    render(mapOf(shownAt('b-1', 'b-far', null)));
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-far']);
    expect(screen.getByText(/1 on the calendar is not on the map/)).toBeTruthy();
  });

  // The office, 2026-12-23, of a Jobber visit missing from the map: which card, and why, took a query of the database.
  it('says which cards have no pin and why: no property here for the address, or a property with no location yet', () => {
    const positions = new Map([['b-1', { id: 'b-1' }]]) as unknown as Parameters<typeof notOnMap>[1];
    const rows = [
      visit('b-1'),
      visit(null, { key: 'jobber-only', property: '12 Sample Drive', jobber: { title: '12 Sample Drive - Make-ready' } as JobberDayRow['jobber'] }),
      visit('b-new', { key: 'not-placed', property: '40 Lantern Row' }),
    ];
    expect(notOnMap(rows, positions)).toEqual([
      { key: 'jobber-only', name: '12 Sample Drive - Make-ready', reason: 'NO_PROPERTY' },
      { key: 'not-placed', name: '40 Lantern Row', reason: 'NO_LOCATION' },
    ]);

    const { container } = render(mapOf(shownAt('b-1', null)));
    const note = container.querySelector('[data-testid="not-on-map"]')!;
    expect(note.querySelectorAll('li')).toHaveLength(1);
    expect(note.textContent).toContain(NOT_ON_MAP_WORDS.NO_PROPERTY);
  });

  it("follows the calendar's Team filter: nobody hidden there is named or drawn (2026-11-26)", () => {
    render(mapOf([visit('b-1'), visit('b-3', zoe)], new Set(['tech-z'])));
    expect(screen.getByText('Ada Lane')).toBeTruthy();
    expect(screen.queryByText(/Zoe Park/)).toBeNull();
  });

  it('reads no route and says nothing of roads: the arrows are drawn from places it already has', () => {
    render(mapOf());
    expect(seen.routesRead).toBe(0);
    expect(screen.queryByText(/From the office/)).toBeNull();
    render(mapOf([visit('b-1'), visit('b-3', zoe)]));
    expect(screen.getByText('Ada Lane · Zoe Park')).toBeTruthy();
  });

  // The office, 2026-12-15, with Jobber's map: "show the unscheduled card as red in map".
  it('pins the Unscheduled panel’s properties red, drawn in full, and keeps the day’s pin where a property has both', () => {
    render(
      <ScheduleMap
        date="2026-11-02"
        hiddenTechnicians={NOBODY_HIDDEN}
        names={NAMES}
        rows={shownAt('b-1')}
        unscheduled={['b-1', 'b-far', 'not-placed']}
      />,
    );
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-far']);
    expect([...(seen.portfolio?.pins ?? [])].sort()).toEqual([
      ['b-1', 'todo'],
      ['b-far', 'unscheduled'],
    ]);
    expect([...(seen.portfolio?.highlighted ?? [])].sort()).toEqual(['b-1', 'b-far']);
    // Not part of anybody's day: no arrow goes to it.
    expect(screen.getByText('Ada Lane')).toBeTruthy();
    expect(seen.routesRead).toBe(0);
  });

  it("hands the map Jobber's pin for each property on the day", () => {
    render(
      mapOf([
        visit('b-1'),
        visit('b-2', { status: 'COMPLETED' }),
        visit('b-3', { technicianId: null, technicianIds: [] }),
      ]),
    );
    expect([...(seen.portfolio?.pins ?? [])].sort()).toEqual([
      ['b-1', 'todo'],
      ['b-2', 'done'],
      ['b-3', 'unassigned'],
    ]);
  });
});

describe('one person picked in the calendar (2026-12-01)', () => {
  const onClear = vi.fn();
  const day = [visit('b-1'), visit('b-2'), visit('b-3', zoe), visit('b-far', { technicianId: null, technicianIds: [] })];
  const onlyOf = (key: string, name: string, rows = day) => (
    <ScheduleMap date="2026-11-02" hiddenTechnicians={NOBODY_HIDDEN} names={NAMES} only={{ key, name, onClear }} rows={rows} />
  );

  it('pins only their stops and draws only their arrows', () => {
    render(onlyOf('tech-z', 'Zoe Park'));
    expect(seen.portfolio?.properties.map((property) => property.id)).toEqual(['b-3']);
    expect([...(seen.portfolio?.pins ?? [])]).toEqual([['b-3', 'todo']]);
    // Ada's leg from b-1 to b-2 is not drawn.
    expect(seen.sources['schedule-arrows']!.features).toHaveLength(0);
    expect(screen.queryByText(/Ada Lane/)).toBeNull();
    expect(screen.getByText('Only Zoe Park')).toBeTruthy();
  });

  it('keeps a visit they share with somebody else, as their stop alone', () => {
    render(onlyOf('tech-a', 'Ada Lane', [visit('b-1'), visit('b-3', { technicianId: 'tech-z', technicianIds: ['tech-z', 'tech-a'] })]));
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-3']);
    // One arrow, Ada's, from b-1 to b-3; Zoe has none.
    expect(seen.sources['schedule-arrows']!.features).toHaveLength(1);
    expect(screen.queryByText(/Zoe Park/)).toBeNull();
  });

  it('shows the work nobody is on, when Unassigned is the one picked', () => {
    render(onlyOf('nobody', 'Unassigned'));
    expect(seen.portfolio?.properties.map((property) => property.id)).toEqual(['b-far']);
    expect(seen.portfolio?.pins?.get('b-far')).toBe('unassigned');
  });

  it('says who, with the way back to everyone', () => {
    render(onlyOf('tech-z', 'Zoe Park'));
    fireEvent.click(screen.getByRole('button', { name: 'Show everyone' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('reads no route for it', () => {
    render(onlyOf('tech-z', 'Zoe Park'));
    expect(seen.routesRead).toBe(0);
  });
});

describe('a property the page points to (2026-12-01)', () => {
  const pointing = (buildingId: string | null, rows = shownAt('b-1', 'b-2')) => (
    <ScheduleMap date="2026-11-02" focus={{ buildingId, label: '9 Sample Way' }} hiddenTechnicians={NOBODY_HIDDEN} rows={rows} />
  );

  it('is pinned, ringed and opened even when it is not on the day shown', () => {
    render(pointing('b-far'));
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-2', 'b-far']);
    // Work nobody is on yet, so that pin.
    expect(seen.portfolio?.pins?.get('b-far')).toBe('unassigned');
    expect([...(seen.portfolio?.searched ?? [])]).toEqual(['b-far']);
    expect(seen.portfolio?.selectedPropertyId).toBe('b-far');
    expect(screen.getByRole('status').textContent).toBe('Pointing to 9 Sample Way');
  });

  it('keeps the pin a property already has on the day', () => {
    render(pointing('b-1', [visit('b-1', { status: 'COMPLETED' })]));
    expect(seen.portfolio?.pins?.get('b-1')).toBe('done');
    expect(seen.portfolio?.selectedPropertyId).toBe('b-1');
  });

  it('says so when the property has no place, and points at nothing', () => {
    render(pointing('b-unknown'));
    expect(screen.getByRole('status').textContent).toBe('9 Sample Way has no place on the map yet');
    expect(seen.portfolio?.selectedPropertyId).toBeNull();
    expect(seen.portfolio?.searched).toBeNull();
    render(pointing(null));
    expect(screen.getAllByRole('status').at(-1)?.textContent).toBe('9 Sample Way has no place on the map yet');
  });

  it('reads no route for it either', () => {
    render(pointing('b-far'));
    expect(seen.routesRead).toBe(0);
  });

  it("draws the suggested arrow, dashed, from the technician's stop it would go beside -- pinning that stop too", () => {
    render(
      <ScheduleMap
        date="2026-11-02"
        focus={{ buildingId: 'b-far', label: '9 Sample Way', fromBuildingId: 'b-3', note: 'Wednesday, December 2 · Ada Lane' }}
        hiddenTechnicians={NOBODY_HIDDEN}
        names={NAMES}
        rows={shownAt('b-1', 'b-2')}
      />,
    );
    const lines = seen.sources['schedule-arrows']!.features;
    const suggested = lines.filter((line) => line.properties.suggested === true);
    expect(suggested).toHaveLength(1);
    // From b-3 to b-far, as [longitude, latitude].
    expect(suggested[0]?.geometry.coordinates).toEqual([
      [-95.4, 29.7],
      [-95.9, 30.4],
    ]);
    // The day's own arrow is still there, and not dashed.
    expect(lines.filter((line) => line.properties.suggested === false)).toHaveLength(1);
    // The stop it starts from is on another day: pinned as the technician's work still to do.
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-2', 'b-3', 'b-far']);
    expect(seen.portfolio?.pins?.get('b-3')).toBe('todo');
    expect(screen.getByRole('status').textContent).toBe('Pointing to 9 Sample Way · Wednesday, December 2 · Ada Lane');
  });

  it('draws no suggested arrow with nowhere to start it, or nowhere to point it', () => {
    render(
      <ScheduleMap
        date="2026-11-02"
        focus={{ buildingId: 'b-far', label: '9 Sample Way', fromBuildingId: null }}
        hiddenTechnicians={NOBODY_HIDDEN}
        names={NAMES}
        rows={shownAt('b-1', 'b-2')}
      />,
    );
    expect(seen.sources['schedule-arrows']!.features.some((line) => line.properties.suggested === true)).toBe(false);
    render(
      <ScheduleMap
        date="2026-11-02"
        focus={{ buildingId: 'b-unknown', label: '9 Sample Way', fromBuildingId: 'b-3' }}
        hiddenTechnicians={NOBODY_HIDDEN}
        names={NAMES}
        rows={shownAt('b-1', 'b-2')}
      />,
    );
    expect(seen.sources['schedule-arrows']!.features.some((line) => line.properties.suggested === true)).toBe(false);
    // And the stop is not pinned for an arrow that is not drawn.
    expect(seen.portfolio?.properties.map((property) => property.id).sort()).toEqual(['b-1', 'b-2']);
  });
});

describe("a technician's day on the map", () => {
  const positions = new Map(PLACES.map((p) => [p.id, p]));
  const jobberWork = (buildingId: string, order: number, over: Partial<JobberDayRow> = {}) =>
    visit(buildingId, {
      inspectionId: null,
      status: null,
      jobberWork: true,
      jobber: { startAt: null, technician: 'Ada Lane', title: buildingId, completed: false, order } as JobberDayRow['jobber'],
      ...over,
    });

  it("is every visit the calendar shows in their column -- Jobber's work orders too, not only inspections (2026-11-30)", () => {
    // One inspection and two Jobber work orders: the day that drew one pin and no arrow.
    const runs = dayRuns([visit('b-1'), jobberWork('b-2', 1), jobberWork('b-3', 2)], positions, NAMES);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ technicianId: 'tech-a', name: 'Ada Lane' });
    expect(runs[0]?.stops).toHaveLength(3);
    expect(runArrows(runs)).toHaveLength(2);
  });

  it("is in the calendar's order: timed visits by the clock, then Anytime as the office dragged them in Jobber", () => {
    const timed = visit('b-3', { here: { startAt: '2026-11-02T15:00:00.000Z', technician: 'Ada Lane' } });
    const runs = dayRuns([jobberWork('b-2', 2), jobberWork('b-1', 1), timed], positions, NAMES);
    expect(runs[0]?.stops).toEqual([
      [29.7, -95.4],
      [29.9, -95.6],
      [29.8, -95.5],
    ]);
  });

  it('is a stop for each person on a shared visit', () => {
    const runs = dayRuns([visit('b-1', { technicianIds: ['tech-a', 'tech-z'] }), visit('b-3', zoe)], positions, NAMES);
    expect(runs.map((run) => [run.name, run.stops.length])).toEqual([
      ['Ada Lane', 1],
      ['Zoe Park', 2],
    ]);
  });

  it('leaves out a visit with no place, a cancelled one, nobody at all, and anybody the Team filter hides', () => {
    const rows = [
      visit('b-1'),
      visit('b-unknown'),
      visit(null),
      visit('b-2', { status: 'CANCELLED' }),
      visit('b-3', { technicianId: null, technicianIds: [] }),
      visit('b-far', zoe),
    ];
    expect(dayRuns(rows, positions, NAMES).map((run) => [run.technicianId, run.stops.length])).toEqual([
      ['tech-a', 1],
      ['tech-z', 1],
    ]);
    expect(dayRuns(rows, positions, NAMES, new Set(['tech-z'])).map((run) => run.technicianId)).toEqual(['tech-a']);
  });
});

describe('the card the pointer is on in the calendar (2026-12-01)', () => {
  it("marks that property's pin with the day and the time, and lets go when the pointer leaves", () => {
    const store = createHoverStore();
    const { container } = render(<ScheduleHoverContext.Provider value={store}>{mapOf()}</ScheduleHoverContext.Provider>);
    expect(container.querySelector('[data-hover-mark]')).toBeNull();

    act(() => store.set({ key: 'row-1|2026-11-02', buildingId: 'b-2', date: '2026-11-02', time: null, done: false }));
    expect(container.querySelector('[data-hover-mark]')?.getAttribute('data-hover-mark')).toBe('b-2');
    expect(screen.getByText('Mon 2 Anytime')).toBeTruthy();
    expect(screen.getByText('Mon 2 Anytime').style.background).toBe('rgb(47, 111, 30)');
    expect(container.querySelector('[data-hover-initials]')).toBeNull();

    // Jobber's "EH": with somebody on the visit, their initials are on the pin (2026-12-23).
    act(() => store.set({ key: 'row-9|2026-11-02', buildingId: 'b-2', date: '2026-11-02', time: null, done: false, person: 'Emanuel Hall' }));
    expect(container.querySelector('[data-hover-initials]')?.textContent).toBe('EH');

    act(() => store.set({ key: 'row-2|2026-11-02', buildingId: 'b-3', date: '2026-11-02', time: '9:00 AM', done: true }));
    expect(container.querySelector('[data-hover-mark]')?.getAttribute('data-hover-mark')).toBe('b-3');
    expect(screen.getByText('Mon 2 9:00 AM')).toBeTruthy();

    // An earlier card leaving does not clear the one the pointer is on now.
    act(() => store.leave('row-1|2026-11-02'));
    expect(container.querySelector('[data-hover-mark]')).not.toBeNull();
    act(() => store.leave('row-2|2026-11-02'));
    expect(container.querySelector('[data-hover-mark]')).toBeNull();
  });

  // The office, 2026-12-21: "when cursor is point to card in section unscheduled and ai ... highlight and point
  // the map icon, no need to zoom the pin, just add animation on pin".
  it('marks the pin of a waiting card with its own words and a ring that beats, and moves the map nowhere', () => {
    const store = createHoverStore();
    const { container } = render(<ScheduleHoverContext.Provider value={store}>{mapOf()}</ScheduleHoverContext.Provider>);

    act(() => store.set({ key: 'suggestion:insp-1', buildingId: 'b-2', date: '', time: null, done: false, label: 'Suggested Mon 21', waiting: true }));
    expect(container.querySelector('[data-hover-mark]')?.getAttribute('data-hover-mark')).toBe('b-2');
    expect(container.querySelector('[data-hover-beat]')).not.toBeNull();
    // Not a ring round nothing: Jobber's pin for work on no day is drawn in it (2026-12-23).
    expect(container.querySelector('[data-hover-pin] [data-visit-pin="unscheduled"]')).not.toBeNull();
    expect(screen.getByText('Suggested Mon 21')).toBeTruthy();
    // Jobber's red label for work on no day, not a white one lost among the red pins (2026-12-23).
    expect(screen.getByText('Suggested Mon 21').style.background).toBe('rgb(198, 40, 40)');
    expect(seen.routesRead).toBe(0);

    // A calendar card's mark is as it was: still, with its day and time.
    act(() => store.set({ key: 'row-1|2026-11-02', buildingId: 'b-2', date: '2026-11-02', time: null, done: false }));
    expect(container.querySelector('[data-hover-beat]')).toBeNull();
    expect(container.querySelector('[data-hover-pin]')).toBeNull();
    expect(screen.getByText('Mon 2 Anytime')).toBeTruthy();
  });

  it('marks nothing for a property with no place, and reads no route for a hover', () => {
    const store = createHoverStore();
    const { container } = render(<ScheduleHoverContext.Provider value={store}>{mapOf()}</ScheduleHoverContext.Provider>);
    act(() => store.set({ key: 'k', buildingId: 'b-unknown', date: '2026-11-02', time: null, done: false }));
    expect(container.querySelector('[data-hover-mark]')).toBeNull();
    expect(seen.routesRead).toBe(0);
  });
});

describe('going to another day (2026-12-15)', () => {
  const inView = ([latitude]: readonly [number, number]) => latitude > 29.85;

  it('leaves the map where it is looking while every stop of the day is in view, and moves it only for one that is not', () => {
    expect(allInView([[29.9, -95.6], [29.95, -95.5]], inView)).toBe(true);
    expect(allInView([[29.9, -95.6], [29.7, -95.4]], inView)).toBe(false);
    // A day with no stops has nothing out of view.
    expect(allInView([], inView)).toBe(true);
  });
});

describe('a stop that joins the day (2026-12-07)', () => {
  // The map is looking at the north-west: only the first place is in view.
  const inView = ([latitude]: readonly [number, number]) => latitude > 29.85;
  const had = new Set(['29.9,-95.6']);

  it('moves the map only when it is new and out of view', () => {
    // A filter brought back a stop the map is not showing.
    expect(joinedOutOfView(had, [[29.9, -95.6], [29.7, -95.4]], inView)).toBe(true);
    // The same stops read again, and a stop that left: nothing.
    expect(joinedOutOfView(had, [[29.9, -95.6]], inView)).toBe(false);
    expect(joinedOutOfView(had, [], inView)).toBe(false);
    // A new stop where the map is already looking: nothing.
    expect(joinedOutOfView(had, [[29.9, -95.6], [29.95, -95.7]], inView)).toBe(false);
    // A stop it already had, since scrolled out of view by whoever is looking: left alone.
    expect(joinedOutOfView(new Set(['29.7,-95.4']), [[29.7, -95.4]], inView)).toBe(false);
  });
});

describe("where a pin's label goes on the map (2026-12-07)", () => {
  it('goes over the pin, centred, where there is room for it', () => {
    expect(hoverLabelPlace({ x: 180, y: 200 }, 365)).toEqual({ under: false, side: 'centre' });
  });

  it("goes under a pin near the top, where the map's own buttons are", () => {
    // The pins of 2026-12-07 at 81px and 89px from the top of a 400px map.
    expect(hoverLabelPlace({ x: 180, y: 81 }, 365).under).toBe(true);
    expect(hoverLabelPlace({ x: 180, y: 96 }, 365).under).toBe(false);
  });

  it('starts at the pin beside a side of the map, where centred it was cut off', () => {
    // A pin 34px from the left of the map: its 85px label, centred, began 8px outside it.
    expect(hoverLabelPlace({ x: 34, y: 236 }, 365)).toEqual({ under: false, side: 'left' });
    expect(hoverLabelPlace({ x: 340, y: 236 }, 365)).toEqual({ under: false, side: 'right' });
    expect(hoverLabelPlace({ x: 20, y: 40 }, 365)).toEqual({ under: true, side: 'left' });
  });

  it('is over the pin and centred until the map can say where the pin is', () => {
    expect(hoverLabelPlace(null, 0)).toEqual({ under: false, side: 'centre' });
  });
});

describe("Jobber's arrows", () => {
  it('go straight from each stop to the next, never between two technicians', () => {
    const arrows = runArrows([
      { technicianId: 'a', name: 'Ada', stops: [[29.9, -95.6], [29.8, -95.5], [29.7, -95.4]] },
      { technicianId: 'z', name: 'Zoe', stops: [[30.4, -95.9], [30.3, -95.9]] },
    ]);
    expect(arrows.map((arrow) => [arrow.from, arrow.to])).toEqual([
      [[29.9, -95.6], [29.8, -95.5]],
      [[29.8, -95.5], [29.7, -95.4]],
      [[30.4, -95.9], [30.3, -95.9]],
    ]);
  });

  // The office, 2026-12-23, with the morning's wide lines one over another: "make it the same as jobber".
  it('have a head half way along each leg and one where it arrives, as Jobber draws them', () => {
    const heads = arrowHeads(runArrows([{ technicianId: 'a', name: 'Ada', stops: [[30, -96], [29, -95]] }]));
    expect(heads.map((head) => [head.at, head.arriving])).toEqual([
      [[29.5, -95.5], false],
      [[29, -95], true],
    ]);
    // Out to a stop and back over the same line: four heads, two each way, so the two legs are told apart.
    const back = arrowHeads(runArrows([{ technicianId: 'a', name: 'Ada', stops: [[30, -96], [29, -95], [30, -96]] }]));
    expect(back).toHaveLength(4);
    expect(new Set(back.map((head) => Math.round(head.bearing))).size).toBe(2);
  });

  it('draw nothing for one stop, or between two visits at one property', () => {
    expect(runArrows([{ technicianId: 'a', name: 'Ada', stops: [[29.9, -95.6]] }])).toEqual([]);
    const twice = runArrows([{ technicianId: 'a', name: 'Ada', stops: [[29.9, -95.6], [29.9, -95.6], [29.8, -95.5]] }]);
    expect(twice).toHaveLength(1);
    expect(twice[0]?.from).toEqual([29.9, -95.6]);
  });

  it('point the way they go: north is 0, east 90, south 180, west 270', () => {
    expect(bearing([29, -95], [30, -95])).toBeCloseTo(0, 5);
    expect(bearing([29, -95], [29, -94])).toBeCloseTo(90, 0);
    expect(bearing([30, -95], [29, -95])).toBeCloseTo(180, 5);
    expect(bearing([29, -94], [29, -95])).toBeCloseTo(270, 0);
    expect(runArrows([{ technicianId: 'a', name: 'Ada', stops: [[30, -95], [29, -95]] }])[0]?.bearing).toBeCloseTo(180, 5);
  });
});

describe("Jobber's pins", () => {
  it('is to do while a visit there is open and somebody is on it', () => {
    expect(pinsOf([visit('b-1')]).get('b-1')).toBe('todo');
    expect(pinsOf([visit('b-1', { status: 'IN_PROGRESS' })]).get('b-1')).toBe('todo');
  });

  it('is completed only once every visit there is done -- here, or in Jobber', () => {
    expect(pinsOf([visit('b-1', { status: 'COMPLETED' })]).get('b-1')).toBe('done');
    expect(pinsOf([visit('b-1', { status: 'COMPLETED' }), visit('b-1')]).get('b-1')).toBe('todo');
    const jobberWork = visit('b-1', {
      inspectionId: null,
      status: null,
      jobberWork: true,
      jobber: { completed: true } as JobberDayRow['jobber'],
    });
    expect(pinsOf([jobberWork]).get('b-1')).toBe('done');
  });

  it('is nobody assigned while a visit still to do has no one on it', () => {
    const nobody = { technicianId: null, technicianIds: [] };
    expect(pinsOf([visit('b-1', nobody)]).get('b-1')).toBe('unassigned');
    expect(pinsOf([visit('b-1'), visit('b-1', nobody)]).get('b-1')).toBe('unassigned');
    // Finished with nobody named is finished: there is nothing left to assign.
    expect(pinsOf([visit('b-1', { ...nobody, status: 'COMPLETED' })]).get('b-1')).toBe('done');
  });

  it('leaves out a cancelled visit and one with no place', () => {
    const pins = pinsOf([visit('b-1', { status: 'CANCELLED' }), visit(null)]);
    expect(pins.size).toBe(0);
  });
});

/** The office, 2026-12-15, with Jobber's map: "it shows the icon in map ... when i change the date the icon stays". */
describe('the work being typed into the small window (2026-12-15)', () => {
  const draft = { buildingId: 'b-far', label: '9 Far Rd', date: '2026-12-15', startTime: '06:45', person: 'Ada Lane' };

  it("pins the address with the form's own day, time and person, on whatever day the map shows, and lets go when the window does", () => {
    const store = createDraftStore();
    const { container } = render(<ScheduleDraftContext.Provider value={store}>{mapOf()}</ScheduleDraftContext.Provider>);
    expect(container.querySelector('[data-draft-mark]')).toBeNull();

    act(() => store.set(draft));
    expect(container.querySelector('[data-draft-mark]')?.getAttribute('data-draft-mark')).toBe('b-far');
    expect(screen.getByText('Tue 15 6:45 AM')).toBeTruthy();
    // Their initials are on the pin itself, not an empty ring.
    expect(container.querySelector('[data-draft-initials]')?.textContent).toBe('AL');
    expect(screen.getByTestId('draft-on-map').textContent).toBe('New work at 9 Far Rd · Tue 15 6:45 AM · Ada Lane');
    // Beside the day's routes, not one of its pins: nothing is saved yet.
    expect(seen.portfolio?.properties.map((property) => property.id)).not.toContain('b-far');

    // The form's day changes: the label follows it, the map's own day does not.
    act(() => store.set({ ...draft, date: '2026-12-16', startTime: null, person: null }));
    expect(screen.getByText('Wed 16 Anytime')).toBeTruthy();

    act(() => store.set(null));
    expect(container.querySelector('[data-draft-mark]')).toBeNull();
    expect(screen.queryByTestId('draft-on-map')).toBeNull();
  });

  it('says so for an address with no place on the map, and asks no provider where it is', () => {
    const store = createDraftStore();
    const { container } = render(<ScheduleDraftContext.Provider value={store}>{mapOf()}</ScheduleDraftContext.Provider>);
    act(() => store.set({ ...draft, buildingId: 'b-unknown' }));
    expect(container.querySelector('[data-draft-mark]')).toBeNull();
    expect(screen.getByTestId('draft-on-map').textContent).toBe('9 Far Rd has no place on the map yet');
    expect(seen.routesRead).toBe(0);
  });
});

// The office, 2026-12-21: "just dsiplay the location in schedule map, like the location in technician on where he is now".
describe('where each technician is now', () => {
  const NOW = new Date('2026-12-21T21:00:00.000Z').getTime();
  const position = (technicianId: string, displayName: string | null, minutesAgo: number) =>
    ({
      id: `p-${technicianId}`,
      technicianId,
      latitude: 29.76,
      longitude: -95.37,
      recordedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
      technician: displayName ? { id: technicianId, displayName } : null,
    }) as never;

  it('is "now" for a fresh position, the Texas time for an older one, and nothing for one from another day', () => {
    const people = techniciansNow(
      [position('tech-a', 'Ada Lane', 2), position('tech-z', 'Zoe Park', 45), position('tech-o', 'Old Fix', 13 * 60)],
      new Set(),
      NOW,
    );
    expect(people.map((person) => [person.name, person.when])).toEqual([
      ['Ada Lane', 'now'],
      ['Zoe Park', '2:15 PM'],
    ]);
  });

  it('leaves out anybody the Team filter hides, and a position with nobody to name', () => {
    const people = techniciansNow([position('tech-a', 'Ada Lane', 1), position('tech-z', 'Zoe Park', 1), position('tech-x', null, 1)], new Set(['tech-z']), NOW);
    expect(people.map((person) => person.technicianId)).toEqual(['tech-a']);
  });

  // The office, 2026-12-29: "the same as technician map like that walking logic".
  it('draws them as the Technician map does: standing, walking, driving, or faded once thirty minutes old', () => {
    const people = techniciansNow(
      [position('tech-a', 'Ada Lane', 1), position('tech-w', 'Wes Hill', 1), position('tech-d', 'Dee Ross', 1), position('tech-z', 'Zoe Park', 45)],
      new Set(),
      NOW,
    );
    const moving = (state: 'ON_FOOT' | 'DRIVING', speedMetersPerSecond: number) => ({ state, speedMetersPerSecond, headingDegrees: 90, live: true }) as never;
    const marks = nowMarks(people, [], new Map([['tech-w', moving('ON_FOOT', 1.2)], ['tech-d', moving('DRIVING', 15)]]), NOW);
    expect(marks.map((mark) => [mark.status, mark.label])).toEqual([
      ['LIVE_STILL', 'Ada · not moving'],
      ['LIVE_STILL', 'Wes · on foot'],
      ['LIVE_DRIVING', 'Dee · 54 km/h'],
      ['OFFLINE', 'Zoe · last seen 2:15 PM'],
    ]);
  });

  it('marks them on the map by first name with how they are moving, says so above it, and reads no routes for it', () => {
    seen.live = [
      { id: 'p-1', technicianId: 'tech-a', latitude: 29.76, longitude: -95.37, recordedAt: new Date().toISOString(), technician: { id: 'tech-a', displayName: 'Ada Lane' } },
    ];
    const { container } = render(mapOf());
    const mark = container.querySelector('[data-status="LIVE_STILL"]');
    expect(mark?.getAttribute('title')).toBe('Ada Lane');
    expect(mark?.textContent).toContain('Ada · not moving');
    expect(screen.getByTestId('now-on-map').textContent).toContain('Where the technician is now');
    expect(seen.routesRead).toBe(0);
  });

  // The office, 2026-12-29, with the Technician map's panel, lines and Re-center on screen: "when icon is click do this".
  it('opens the Technician map on the person whose mark is clicked, and still reads no routes here', () => {
    went.to = [];
    seen.live = [
      { id: 'p-1', technicianId: 'tech-a', latitude: 29.76, longitude: -95.37, recordedAt: new Date().toISOString(), technician: { id: 'tech-a', displayName: 'Ada Lane' } },
    ];
    const { container } = render(mapOf());
    fireEvent.click(container.querySelector('[data-status="LIVE_STILL"]')!);
    expect(went.to).toEqual(['/map?technician=tech-a']);
    expect(seen.routesRead).toBe(0);
  });

  it('draws nobody, and says nothing, when no position is held', () => {
    const { container } = render(mapOf());
    expect(container.querySelector('[data-status]')).toBeNull();
    expect(screen.queryByTestId('now-on-map')).toBeNull();
  });
});

// The office, 2026-12-29, with "Pick up Materials" at a supply store: "when i highlight in jobber it shows the address of the home depot ... in inspection not".
describe('a task at a place that is no property here', () => {
  const task = (over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) =>
    ({
      key: 'item:jobber-task:t-1',
      inspectionId: null,
      jobberVisitId: null,
      property: 'Pick up Materials',
      buildingId: null,
      inspectionType: null,
      status: 'SCHEDULED',
      technicianId: 'tech-a',
      here: { startAt: null, technician: 'Ada Lane' },
      jobber: null,
      state: 'MATCHES',
      differences: [],
      item: {
        id: 'jobber-task:t-1',
        kind: 'TASK',
        title: 'Pick up Materials',
        completed: false,
        address: '18251 Gulf Freeway, Webster, Texas 77598',
        place: { latitude: 29.5572, longitude: -95.153 },
        team: [{ technicianId: 'tech-a', name: 'Ada Lane' }],
        ...over,
      },
      ...row,
    }) as unknown as JobberDayRow;
  const positions = new Map(PLACES.map((each) => [each.id, each]));

  it('has a pin where the sync placed its address, named with the address', () => {
    expect(taskPins([task()])).toEqual([
      { id: 'task-place:jobber-task:t-1', latitude: 29.5572, longitude: -95.153, kind: 'todo', title: 'Pick up Materials · 18251 Gulf Freeway, Webster, Texas 77598' },
    ]);
    expect(taskPins([task({ completed: true })])[0]!.kind).toBe('done');
  });

  it('has none with no place, or at a property, which is pinned as the property', () => {
    expect(taskPins([task({ place: null })])).toEqual([]);
    expect(taskPins([task({}, { buildingId: 'b-1' })])).toEqual([]);
  });

  it('is a stop of its technician’s day, and is not listed as missing from the map', () => {
    expect(dayRuns([task()], positions)[0]!.stops).toEqual([[29.5572, -95.153]]);
    expect(notOnMap([task()], positions)).toEqual([]);
    expect(notOnMap([task({ place: null })], positions)).toHaveLength(1);
  });

  it('is drawn on the map, and no route is read for it', () => {
    const { container } = render(mapOf([task()]));
    expect(container.querySelector('[data-task-pin="task-place:jobber-task:t-1"]')?.getAttribute('title')).toContain('18251 Gulf Freeway');
    expect(seen.routesRead).toBe(0);
  });
});

// The office, 2026-12-29: "when the store or property is loaded in the box, can it be highlited in map also?"
describe('a supply store picked for a task being made', () => {
  it('is marked where the store is, though it is no property the map holds', async () => {
    const { createDraftStore, ScheduleDraftContext } = await import('@/lib/schedule-draft');
    const drafts = createDraftStore();
    drafts.set({
      buildingId: 'store:s-1',
      label: 'The Home Depot, 18251 Gulf Freeway',
      date: '2026-11-02',
      startTime: null,
      person: 'Ada Lane',
      place: { latitude: 29.5572, longitude: -95.153 },
    });
    const { container } = render(<ScheduleDraftContext.Provider value={drafts}>{mapOf()}</ScheduleDraftContext.Provider>);
    expect(container.querySelector('[data-draft-mark="store:s-1"]')).not.toBeNull();
    expect(screen.getByTestId('draft-on-map').textContent).toContain('New work at The Home Depot, 18251 Gulf Freeway');
    expect(seen.routesRead).toBe(0);
  });

  it('says it has no place only when it has none: a property the map does not hold', async () => {
    const { createDraftStore, ScheduleDraftContext } = await import('@/lib/schedule-draft');
    const drafts = createDraftStore();
    drafts.set({ buildingId: 'b-unknown', label: '9 Far Rd', date: '2026-11-02', startTime: null, person: null });
    render(<ScheduleDraftContext.Provider value={drafts}>{mapOf()}</ScheduleDraftContext.Provider>);
    expect(screen.getByTestId('draft-on-map').textContent).toBe('9 Far Rd has no place on the map yet');
  });
});
