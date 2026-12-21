import type { Inspection } from '../src/domain/models';
import { mapProviderWordmark } from '../src/navigation/map/MapAttribution';
import { tilesForViewport } from '../src/navigation/map/tile-math';
import type { DayRouteStop } from '../src/repositories/contracts';
import {
  NEXT_VISIT_MAP_HEIGHT,
  NEXT_VISIT_ZOOM,
  settledCard,
  upcomingVisits,
  visitPlace,
} from '../src/utils/next-visit';

/**
 * Home's map of the next visit (the office, 2026-12-21: "that map only points
 * to the new visit that technician's assigned thats it", then "make sure no
 * cost"), and then: "in upcoming can we make it like swipe to right if there is
 * multiple visit? then the map responses to it".
 *
 * Pinned here: which visits are swiped through, where each is on the map, which
 * card a swipe settles on, and how many tiles the map can ask Google for, since
 * each tile is a billed request.
 */

const visit = (
  id: string,
  place: { latitude?: number; longitude?: number } = {},
  status = 'SCHEDULED',
) =>
  ({
    id,
    status,
    property: {
      id: `property-${id}`,
      address: `${id} Demo Street`,
      cityStateZip: 'Houston, TX',
      imageTone: 'navy',
      ...place,
    },
  }) as unknown as Inspection;

const stop = (inspectionId: string, latitude: number, longitude: number): DayRouteStop => ({
  inspectionId,
  propertyId: `property-${inspectionId}`,
  propertyName: inspectionId,
  addressLine1: `${inspectionId} Demo Street`,
  city: 'Houston',
  latitude,
  longitude,
});

describe('the visits Home swipes through', () => {
  it('puts the job already started first, then what is assigned, in the order given', () => {
    const started = [visit('s', {}, 'IN_PROGRESS')];
    const assigned = [visit('a'), visit('b')];
    expect(upcomingVisits(started, assigned).map((one) => one.id)).toEqual(['s', 'a', 'b']);
  });

  it('shows a job once, even when both lists hold it', () => {
    expect(upcomingVisits([visit('a')], [visit('a'), visit('b')]).map((one) => one.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('is empty with nothing assigned', () => {
    expect(upcomingVisits([], [])).toEqual([]);
  });
});

describe('where a visit is on the map', () => {
  it('is where its own property says', () => {
    expect(visitPlace(visit('a', { latitude: 29.76, longitude: -95.37 }))).toEqual({
      latitude: 29.76,
      longitude: -95.37,
    });
  });

  it('is the day’s stop for it, from a server that does not send the property’s place', () => {
    const route = { stops: [stop('b', 29.5, -95.1), stop('a', 29.55, -95.06)] };
    expect(visitPlace(visit('a'), route)).toEqual({ latitude: 29.55, longitude: -95.06 });
  });

  it('is nowhere when neither says, rather than another visit’s place', () => {
    const route = { stops: [stop('b', 29.5, -95.1)] };
    expect(visitPlace(visit('a'), route)).toBeNull();
    expect(visitPlace(visit('a'))).toBeNull();
    expect(visitPlace(null)).toBeNull();
  });

  it('does not take 0,0 or half a pair for a place', () => {
    expect(visitPlace(visit('a', { latitude: 0, longitude: 0 }))).toBeNull();
    expect(visitPlace(visit('a', { latitude: 29.76 }))).toBeNull();
    expect(visitPlace(visit('a', { latitude: Number.NaN, longitude: -95.37 }))).toBeNull();
  });
});

describe('which card a swipe came to rest on', () => {
  // A 322-point card and its 10-point gap.
  const INTERVAL = 332;

  it('is the card nearest where the scroll stopped', () => {
    expect(settledCard(0, INTERVAL, 5)).toBe(0);
    expect(settledCard(332, INTERVAL, 5)).toBe(1);
    expect(settledCard(700, INTERVAL, 5)).toBe(2);
  });

  it('never leaves the list, however far the scroll overshoots', () => {
    expect(settledCard(-80, INTERVAL, 5)).toBe(0);
    expect(settledCard(99_999, INTERVAL, 5)).toBe(4);
    expect(settledCard(332, INTERVAL, 0)).toBe(0);
    expect(settledCard(Number.NaN, INTERVAL, 5)).toBe(0);
  });
});

describe('whose name is on the map', () => {
  it('is the provider whose tiles are under it, read from the line the server sends', () => {
    expect(mapProviderWordmark('© Mapbox © OpenStreetMap')).toBe('mapbox');
    expect(mapProviderWordmark('Map data ©2026 Google')).toBe('Google');
    expect(mapProviderWordmark(null)).toBe('Google');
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
    const moving = tilesForViewport([29.5512, -95.0631], NEXT_VISIT_ZOOM, WIDEST, NEXT_VISIT_MAP_HEIGHT, 0)
      .tiles.length;

    expect(moving).toBeGreaterThanOrEqual(still * 3);
  });

  /**
   * A whole company's busy day with nothing kept on any phone: twenty
   * technicians, each swiping through all eighteen of their visits, every
   * visit's map drawn fresh. It has to fit the backend's day (`DAILY_MAP_TILES`,
   * 3,000) with room to spare, and a month of such days has to fit what Google
   * gives free (100,000).
   */
  it('fits twenty technicians swiping through eighteen visits each inside the backend’s ceilings', () => {
    let asked = 0;
    for (let technician = 0; technician < 20; technician += 1)
      for (let seen = 0; seen < 18; seen += 1)
        asked += tilesFor(29.4 + technician * 0.031 + seen * 0.0043, -95.7 + seen * 0.037).length;

    expect(asked).toBeLessThanOrEqual(20 * 18 * 6);
    expect(asked).toBeLessThan(3_000);
    expect(asked * 31).toBeLessThan(100_000);
  });

  it('asks for the same tiles each time Home opens on the same visit', () => {
    const keys = () => tilesFor(29.5512, -95.0631).map((tile) => tile.key);
    expect(keys()).toEqual(keys());
  });
});
