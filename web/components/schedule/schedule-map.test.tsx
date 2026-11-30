import type { JobberDayRow, PropertyPosition } from '@texasrenters/shared';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { bearing, dayRuns, pinsOf, runArrows, ScheduleMap } from './schedule-map';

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
    searched?: ReadonlySet<string> | null;
    selectedPropertyId?: string | null;
  },
  routesRead: 0,
  /** The map's camera, when a test watches where it is moved; null draws no camera at all. */
  map: null as null | Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('@/components/console-map', () => ({
  ConsoleMap: ({ portfolio, children }: { portfolio: NonNullable<(typeof seen)['portfolio']>; children?: ReactNode }) => {
    seen.portfolio = portfolio;
    return <div>the map{children}</div>;
  },
}));
vi.mock('react-map-gl/mapbox', () => ({
  Layer: () => null,
  Marker: () => null,
  Source: () => null,
  useMap: () => ({ current: seen.map }),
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
  // The technician map's road routes: this map must never read them.
  useTechnicianRoutes: () => {
    seen.routesRead += 1;
    return [];
  },
}));

beforeEach(() => {
  seen.portfolio = null;
  seen.routesRead = 0;
  seen.map = null;
});

/** A camera to watch: where the map is flown, and when the whole day is framed. */
const watchCamera = () => {
  const map = {
    addImage: vi.fn(),
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    getZoom: vi.fn(() => 9),
    hasImage: vi.fn(() => true),
    off: vi.fn(),
    on: vi.fn(),
  };
  seen.map = map;
  return map;
};

/** A visit as far as the map reads it: where it is, who is on it, and where it stands. */
const visit = (buildingId: string | null, over: Partial<JobberDayRow> = {}) =>
  ({
    key: `row-${buildingId}-${Math.random()}`,
    buildingId,
    inspectionId: 'insp',
    status: 'SCHEDULED',
    technicianId: 'tech-a',
    technicianIds: ['tech-a'],
    jobber: null,
    ...over,
  }) as unknown as JobberDayRow;
const shownAt = (...buildingIds: (string | null)[]) => buildingIds.map((buildingId) => visit(buildingId));
const NOBODY_HIDDEN: ReadonlySet<string> = new Set();
const mapOf = (rows = shownAt('b-1', 'b-2', 'b-3'), hidden = NOBODY_HIDDEN) => (
  <ScheduleMap date="2026-11-02" hiddenTechnicians={hidden} rows={rows} />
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

  it("follows the calendar's Team filter: nobody hidden there is named or drawn (2026-11-26)", () => {
    render(mapOf(shownAt('b-1', 'b-2'), new Set(['tech-z'])));
    expect(screen.getByText('Ada Lane')).toBeTruthy();
    expect(screen.queryByText(/Zoe Park/)).toBeNull();
  });

  it('reads no route and says nothing of roads: the arrows are drawn from places it already has', () => {
    render(mapOf());
    expect(seen.routesRead).toBe(0);
    expect(screen.queryByText(/From the office/)).toBeNull();
    expect(screen.getByText('Ada Lane · Zoe Park')).toBeTruthy();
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

  it('is where the map goes when the same click opens the map -- the day is not framed over it (v2.5.277, 2026-11-30)', () => {
    // "Show on the map" with the map off: the map mounts with the property
    // pointed and the day's stops at once. The frame is an instant jump, so it
    // would cut the flight short and leave the window off the top edge.
    const camera = watchCamera();
    render(pointing('b-far'));
    expect(camera.flyTo).toHaveBeenCalledTimes(1);
    expect(camera.flyTo.mock.calls[0]?.[0]).toMatchObject({ center: [-95.9, 30.4], zoom: 12 });
    expect(camera.fitBounds).not.toHaveBeenCalled();
  });

  it('keeps the map there when it is let go: the day is not framed again', () => {
    const camera = watchCamera();
    const { rerender } = render(pointing('b-far'));
    rerender(mapOf(shownAt('b-1', 'b-2')));
    expect(camera.fitBounds).not.toHaveBeenCalled();
  });

  it("leaves the day framed when nothing is pointed to", () => {
    const camera = watchCamera();
    render(mapOf());
    expect(camera.fitBounds).toHaveBeenCalledTimes(1);
    expect(camera.flyTo).not.toHaveBeenCalled();
  });
});

describe("a technician's day on the map", () => {
  const positions = new Map(PLACES.map((p) => [p.id, p]));

  it('is their stops with a place, in the order of the day', () => {
    expect(dayRuns(DAY, positions)).toEqual([
      { technicianId: 'tech-a', name: 'Ada Lane', stops: [[29.9, -95.6], [29.8, -95.5]] },
      { technicianId: 'tech-z', name: 'Zoe Park', stops: [[29.7, -95.4]] },
    ]);
  });

  it('leaves out a stop with no place, and a technician with none at all', () => {
    const runs = dayRuns(
      [...DAY, { technicianId: 'tech-x', displayName: 'Nobody placed', stops: [{ buildingId: 'b-unknown' }] }],
      positions,
    );
    expect(runs.map((run) => [run.technicianId, run.stops.length])).toEqual([
      ['tech-a', 2],
      ['tech-z', 1],
    ]);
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
