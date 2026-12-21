import { tilesForViewport } from '../src/navigation/map/tile-math';
import type { DayRouteStop } from '../src/repositories/contracts';
import { NEXT_VISIT_MAP_HEIGHT, NEXT_VISIT_ZOOM, nextVisitStop } from '../src/utils/next-visit';

/**
 * Home's map of the next visit (the office, 2026-12-21: "that map only points
 * to the new visit that technician's assigned thats it", then "make sure no
 * cost").
 *
 * Two things are pinned: which visit the one pin is on, and how many tiles the
 * map can ask Google for, since each tile is a billed request.
 */

const stop = (inspectionId: string, latitude: number, longitude: number): DayRouteStop => ({
  inspectionId,
  propertyId: `property-${inspectionId}`,
  propertyName: inspectionId,
  addressLine1: `${inspectionId} Sandy Shore Dr`,
  city: 'League City',
  latitude,
  longitude,
});

describe('which visit the map points at', () => {
  const stops = [stop('a', 29.55, -95.06), stop('b', 29.56, -95.07), stop('c', 29.57, -95.08)];

  it('is the first stop of the day’s order', () => {
    expect(nextVisitStop({ stops })?.inspectionId).toBe('a');
  });

  it('is the job already started, wherever it is in the order', () => {
    expect(nextVisitStop({ stops }, ['c'])?.inspectionId).toBe('c');
  });

  it('is the first stop when the started job is not among the day’s stops', () => {
    expect(nextVisitStop({ stops }, ['somewhere-else'])?.inspectionId).toBe('a');
  });

  it('is nothing on a day with no stops, or before the route has been read', () => {
    expect(nextVisitStop({ stops: [] })).toBeNull();
    expect(nextVisitStop(undefined)).toBeNull();
    expect(nextVisitStop(null)).toBeNull();
  });

  it('passes over a stop with no place on a map', () => {
    const unplaced = [stop('nowhere', 0, 0), stop('nan', Number.NaN, -95.06), stop('real', 29.55, -95.06)];
    expect(nextVisitStop({ stops: unplaced })?.inspectionId).toBe('real');
  });
});

describe('how many tiles the map asks for', () => {
  /** The widest phone the app is used on, less Home's margins. */
  const WIDEST = 430 - 40;
  const tilesFor = (latitude: number, longitude: number, width = WIDEST) =>
    tilesForViewport([latitude, longitude], NEXT_VISIT_ZOOM, width, NEXT_VISIT_MAP_HEIGHT, 0, 0).tiles;

  it('is at most six for one visit, on the widest phone', () => {
    // Across the service area, a fine step so tile corners are landed on too.
    let most = 0;
    for (let latitude = 29.3; latitude <= 30.2; latitude += 0.0137)
      for (let longitude = -95.9; longitude <= -94.9; longitude += 0.0171)
        most = Math.max(most, tilesFor(latitude, longitude).length);

    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(6);
  });

  it('is a third of what the moving map’s extra ring would ask for', () => {
    const still = tilesFor(29.5512, -95.0631).length;
    const moving = tilesForViewport([29.5512, -95.0631], NEXT_VISIT_ZOOM, WIDEST, NEXT_VISIT_MAP_HEIGHT, 0).tiles
      .length;

    expect(moving).toBeGreaterThanOrEqual(still * 3);
  });

  /**
   * A whole company's busy day with nothing kept on any phone: twenty
   * technicians, eighteen visits each, every visit's map drawn fresh. It has to
   * fit the backend's day (`DAILY_MAP_TILES`, 3,000) with room to spare, and a
   * month of such days has to fit what Google gives free (100,000).
   */
  it('fits a day of twenty technicians on eighteen visits each inside the backend’s ceilings', () => {
    let asked = 0;
    for (let technician = 0; technician < 20; technician += 1)
      for (let visit = 0; visit < 18; visit += 1)
        asked += tilesFor(29.4 + technician * 0.031 + visit * 0.0043, -95.7 + visit * 0.037).length;

    expect(asked).toBeLessThanOrEqual(20 * 18 * 6);
    expect(asked).toBeLessThan(3_000);
    expect(asked * 31).toBeLessThan(100_000);
  });

  it('asks for the same tiles each time Home opens on the same visit', () => {
    const keys = () => tilesFor(29.5512, -95.0631).map((tile) => tile.key);
    expect(keys()).toEqual(keys());
  });
});
