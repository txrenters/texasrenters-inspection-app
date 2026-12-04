import { ROUTE_TIMING_SOURCES, type TechnicianRoute } from '@texasrenters/shared';

import { routeTimingNote } from '../src/lib/route-timing';
import { navigationLegSchema } from '../src/repositories/api/navigation-schema';
import { technicianRouteSchema } from '../src/repositories/api/technician-route-schema';
import { houstonNavigationLeg } from '../src/repositories/mock/nav-fixtures';

/**
 * Every router the server can name, read by this build.
 *
 * `MAPBOX_FREE_FLOW` was added to `RouteTimingSource` in `shared/` and the
 * server began timing the day route with it. The phone's schema named the other
 * two, so it refused the whole route over that one word: from 2026-11-06 no
 * technician had a day route on the phone, 834 refusals in the Error log by
 * 2026-12-04, and nothing on screen to say why.
 *
 * These iterate `ROUTE_TIMING_SOURCES` itself rather than a list written here,
 * so a router added in `shared/` is parsed by these tests the day it is added
 * -- nobody has to remember to come back.
 */

/** A route exactly as `RouteService.planDay` builds it, every field present. */
const serverRoute = (source: TechnicianRoute['source']): TechnicianRoute => ({
  technicianId: 'tech-1',
  origin: { latitude: 29.7633, longitude: -95.3633, recordedAt: null },
  originKind: 'OFFICE',
  stops: [
    {
      inspectionId: 'insp-1',
      propertyId: 'prop-1',
      propertyName: '12 Kirby',
      addressLine1: '12 Kirby Dr',
      city: 'Houston',
      latitude: 29.7205,
      longitude: -95.396,
    },
  ],
  legs: [{ fromStopId: null, toStopId: 'insp-1', distanceMeters: 6_100, durationSeconds: 720 }],
  totalDistanceMeters: 6_100,
  totalDurationSeconds: 720,
  unroutable: [],
  originOutsideServiceArea: false,
  airTravel: null,
  geometry: [
    [29.7633, -95.3633],
    [29.7205, -95.396],
  ],
  history: { stops: [], geometry: [] },
  source,
});

describe('the day route, timed by every router the server can name', () => {
  it('knows the router that broke it', () => {
    expect(ROUTE_TIMING_SOURCES).toContain('MAPBOX_FREE_FLOW');
  });

  it.each(ROUTE_TIMING_SOURCES)('reads a route timed by %s, stops and all', (source) => {
    const parsed = technicianRouteSchema.safeParse(serverRoute(source));

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.source).toBe(source);
    expect(parsed.data.stops).toHaveLength(1);
    expect(parsed.data.legs).toHaveLength(1);
  });

  it.each(ROUTE_TIMING_SOURCES)('has a caption for drive times from %s', (source) => {
    expect(routeTimingNote(source)).toEqual(expect.any(String));
  });

  it('says Mapbox times do not include traffic, as OSRM’s do not', () => {
    expect(routeTimingNote('MAPBOX_FREE_FLOW')).toBe(routeTimingNote('OSRM_FREE_FLOW'));
    expect(routeTimingNote('MAPBOX_FREE_FLOW')).toMatch(/does not account for traffic/i);
  });

  /** The next router added after this build ships. */
  it('keeps the route over a router this build does not know, and says nothing about it', () => {
    const parsed = technicianRouteSchema.parse({ ...serverRoute(null), source: 'HERE_TRAFFIC' });

    expect(parsed.source).toBeNull();
    expect(parsed.stops).toHaveLength(1);
    expect(routeTimingNote(parsed.source)).toBeNull();
  });

  it('still reads a route with nothing drawn, or from a server that never said', () => {
    expect(technicianRouteSchema.parse(serverRoute(null)).source).toBeNull();
    const older: Record<string, unknown> = { ...serverRoute(null) };
    delete older.source;
    expect(technicianRouteSchema.parse(older).source).toBeUndefined();
  });
});

describe('a navigation leg, timed by every router the server can name', () => {
  it.each(ROUTE_TIMING_SOURCES)('reads a leg timed by %s', (source) => {
    const parsed = navigationLegSchema.parse({ ...houstonNavigationLeg, source });

    expect(parsed?.source).toBe(source);
    expect(parsed?.steps.length).toBe(houstonNavigationLeg.steps.length);
  });

  it('keeps the turns over a router this build does not know', () => {
    const parsed = navigationLegSchema.parse({ ...houstonNavigationLeg, source: 'HERE_TRAFFIC' });

    expect(parsed?.source).toBeNull();
    expect(parsed?.steps.length).toBe(houstonNavigationLeg.steps.length);
  });
});
