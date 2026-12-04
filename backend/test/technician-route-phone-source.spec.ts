import { ROUTE_TIMING_SOURCES, type RouteTimingSource } from '@texasrenters/shared';

import { TechnicianController } from '../src/technician/technician.controller';

/**
 * Which router timed the day, as an installed phone reads it.
 *
 * Phones built through 1.4.1 parse `source` against these two words alone and
 * refuse the **whole route** over any other. The day route is drawn by Mapbox
 * first, and `MAPBOX_FREE_FLOW` reached the phones as it was: from 2026-11-06
 * no technician had a day route, 834 refusals in the Error log by 2026-12-04.
 *
 * Every member of `ROUTE_TIMING_SOURCES` is run through, so a router added in
 * `shared/` is checked here the day it is added.
 */
const INSTALLED_PHONES_ACCEPT = ['GOOGLE_TRAFFIC', 'OSRM_FREE_FLOW'];

const request = { user: { organizationId: 'org-1', id: 'tech-1' } } as never;

const routeFor = (source: RouteTimingSource | null) =>
  new TechnicianController(
    {} as never,
    {} as never,
    {} as never,
    {
      planDay: jest.fn().mockResolvedValue({
        technicianId: 'tech-1',
        originKind: 'LIVE',
        stops: [{ inspectionId: 'insp-1' }],
        source,
      }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  ).technicianRoute(request);

describe('the router that timed the day, as an installed phone reads it', () => {
  it.each(ROUTE_TIMING_SOURCES)('names %s with a word every installed phone accepts', async (source) => {
    const route = await routeFor(source);

    expect(INSTALLED_PHONES_ACCEPT).toContain(route.source);
    expect(route.stops).toHaveLength(1);
  });

  /**
   * Mapbox is asked for `driving`, not `driving-traffic`: free-flow, as OSRM
   * is, so the phone's "Estimate. Does not account for traffic." stays true.
   */
  it('calls Mapbox free-flow, never traffic', async () => {
    expect((await routeFor('MAPBOX_FREE_FLOW')).source).toBe('OSRM_FREE_FLOW');
  });

  it('passes Google and OSRM through as they are', async () => {
    expect((await routeFor('GOOGLE_TRAFFIC')).source).toBe('GOOGLE_TRAFFIC');
    expect((await routeFor('OSRM_FREE_FLOW')).source).toBe('OSRM_FREE_FLOW');
  });

  it('says nothing when nothing was drawn', async () => {
    expect((await routeFor(null)).source).toBeNull();
  });
});
