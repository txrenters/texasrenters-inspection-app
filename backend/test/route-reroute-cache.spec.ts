import { MIN_OFF_ROUTE_REDRAW_MS, OFFICE } from '@texasrenters/shared';

import { FAILED_DRAW_RETRY_MS, MAX_DRAWN_ROUTES, RouteService } from '../src/routing/route.service';

/**
 * Asking Google only when the day has changed.
 *
 * Drawing a route is a billed request. The console polls a selected
 * technician's route on a timer, and every poll used to redraw it --
 * a matrix call and a route call -- whether or not anything had moved. These
 * pin down that a still day costs one draw, that a real change costs another,
 * and that a draw which failed is asked for again only after a while.
 */

const dec = (value: number) => ({ toNumber: () => value }) as never;
/** Where the handset reports from, when it does. */
const PLACE = { latitude: 29.95, longitude: -95.55 };

/** Noon in Texas. Every test here runs at this instant, whenever it really runs. */
const NOW = Date.parse('2026-09-14T17:00:00.000Z');
const DAY = new Date(NOW);
const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

function building(id: string, latitude: number, longitude: number) {
  return {
    id,
    name: `${id} address`,
    addressLine1: `${id} address`,
    city: 'Houston',
    latitude: dec(latitude),
    longitude: dec(longitude),
  };
}

interface Ping {
  latitude: number;
  longitude: number;
  recordedAt: Date;
}

/** A day whose stops, and whose technician's newest position, can change between calls. */
function day(initial: string[]) {
  const state: { stops: string[]; ping: Ping | null } = { stops: initial, ping: null };
  const prisma = {
    inspectionAssignment: {
      findMany: async () =>
        state.stops.map((id, index) => ({
          inspection: {
            id: `inspection-${id}`,
            propertywareBuilding: building(id, 29.9 + index * 0.01, -95.5),
            property: null,
          },
        })),
    },
    // Honours the range it is asked for, as the database would, so a query for
    // the wrong day finds the wrong position here too.
    technicianLocationPing: {
      findFirst: async (args: { where?: { recordedAt?: { gte?: Date; lt?: Date } } }) => {
        const ping = state.ping;
        const range = args.where?.recordedAt;
        if (!ping) return null;
        if (range?.gte && ping.recordedAt < range.gte) return null;
        if (range?.lt && ping.recordedAt >= range.lt) return null;
        return {
          latitude: dec(ping.latitude),
          longitude: dec(ping.longitude),
          recordedAt: ping.recordedAt,
        };
      },
    },
  };
  return { prisma, state };
}

type Matrix = (points: unknown[]) => Promise<{ durations: number[][]; distances: number[][] }>;

function google(draws: 'succeed' | 'fail' = 'succeed') {
  /** `elements` is what the matrix is billed by: the points asked about, squared. */
  const calls = { matrix: 0, route: 0, elements: 0 };
  const matrix: Matrix = async (points) => {
    calls.matrix += 1;
    calls.elements += points.length * points.length;
    const size = points.length;
    const grid = Array.from({ length: size }, (_, i) =>
      Array.from({ length: size }, (_, j) => (i === j ? 0 : 600)),
    );
    return { durations: grid, distances: grid };
  };
  const client = {
    configured: true,
    matrix,
    route: async (points: unknown[]) => {
      calls.route += 1;
      if (draws === 'fail') return null;
      const legs = points.slice(1).map(() => ({ durationSeconds: 600, distanceMeters: 5000 }));
      return {
        durationSeconds: legs.length * 600,
        distanceMeters: legs.length * 5000,
        legs,
        geometry: [
          [-95.55, 29.95],
          [-95.5, 29.9],
        ],
      };
    },
  };
  return { client, calls };
}

/**
 * OSRM as production has it: not configured. Each method answers null
 * immediately, exactly as the real client does without `OSRM_URL`, so a failed
 * Google draw falls through to nothing rather than to a network call.
 */
const osrmUnused = {
  configured: false,
  durations: async () => null,
  route: async () => null,
  snappable: async () => null,
} as never;

describe('redrawing a route', () => {
  it('draws once for a day that has not changed', async () => {
    const { prisma } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', DAY);

    // Three polls, one draw.
    expect(calls.route).toBe(1);
    expect(calls.matrix).toBe(1);
  });

  it('draws again when a stop is finished', async () => {
    const { prisma, state } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    await service.planDay('org', 'tech', DAY);
    state.stops = ['b'];
    await service.planDay('org', 'tech', DAY);

    expect(calls.route).toBe(2);
  });

  it('asks again for a draw that failed only once FAILED_DRAW_RETRY_MS has passed', async () => {
    /**
     * A day that will not draw -- here Mapbox times the stops and then has no
     * road to one of them -- used to be asked for again on every poll. The
     * console polls a selected technician every 30 seconds: an hour of that
     * on a nine-stop day was 120 matrices of 100 elements and 120 directions
     * requests, for the same empty answer each time.
     */
    const stops = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    const { prisma } = day(stops);
    const calls = { elements: 0, directions: 0 };
    const mapbox = {
      configured: true,
      matrix: async (points: unknown[]) => {
        calls.elements += points.length * points.length;
        const grid = points.map((_, i) => points.map((__, j) => (i === j ? 0 : 600)));
        return { durations: grid, distances: grid };
      },
      route: async () => {
        calls.directions += 1;
        return null;
      },
    };
    const service = new RouteService(
      prisma as never,
      osrmUnused,
      { configured: false } as never,
      mapbox as never,
    );

    for (let poll = 0; poll < 120; poll += 1) {
      jest.spyOn(Date, 'now').mockReturnValue(NOW + poll * 30_000);
      const route = await service.planDay('org', 'tech', DAY);
      expect(route.legs).toEqual([]);
      // Still the whole day, ordered, for the panel to list.
      expect(route.stops).toHaveLength(stops.length);
    }

    // Once at 0, 15, 30 and 45 minutes: four draws of ten points, not 120.
    expect(FAILED_DRAW_RETRY_MS).toBe(15 * MINUTE);
    expect(calls.directions).toBe(4);
    expect(calls.elements).toBe(4 * 100);
  });

  it('asks again at once when the day a draw failed for changes', async () => {
    const { prisma, state } = day(['a', 'b']);
    const { client, calls } = google('fail');
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(1);

    // A stop finished: a different day, so a different question.
    state.stops = ['b'];
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(2);

    // The handset came online: the day starts somewhere else now.
    state.ping = { ...PLACE, recordedAt: new Date(NOW - MINUTE) };
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(3);
  });

  it('draws the route once the router recovers, and keeps that one', async () => {
    const { prisma } = day(['a', 'b']);
    let recovered = false;
    const { client, calls } = google();
    const route = client.route;
    client.route = async (points: unknown[]) => (recovered ? route(points) : (calls.route++, null));
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    expect((await service.planDay('org', 'tech', DAY)).legs).toEqual([]);
    recovered = true;

    // Within the window the failure stands...
    jest.spyOn(Date, 'now').mockReturnValue(NOW + FAILED_DRAW_RETRY_MS - 1);
    expect((await service.planDay('org', 'tech', DAY)).legs).toEqual([]);
    expect(calls.route).toBe(1);

    // ...and past it the day draws, and is reused like any drawn route.
    jest.spyOn(Date, 'now').mockReturnValue(NOW + FAILED_DRAW_RETRY_MS);
    expect((await service.planDay('org', 'tech', DAY)).legs.length).toBeGreaterThan(0);
    jest.spyOn(Date, 'now').mockReturnValue(NOW + FAILED_DRAW_RETRY_MS + MINUTE);
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(2);
  });

  it('keeps separate days separate', async () => {
    const { prisma } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', new Date(NOW + DAY_MS));

    expect(calls.route).toBe(2);
  });

  it('starts at the office and says so', async () => {
    const { prisma } = day(['a']);
    const { client } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    const route = await service.planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('OFFICE');
    expect(route.origin).toMatchObject({ latitude: OFFICE.latitude, longitude: OFFICE.longitude, recordedAt: null });
  });

  it('reuses a route drawn as context however old, until the day changes', async () => {
    /**
     * Everybody's dashed route on the technician map. Following each of them
     * live would cost a matrix and a drive per technician every time one took
     * another road; as context it is redrawn only when their stops do.
     */
    const { prisma, state } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    state.ping = { ...PLACE, recordedAt: new Date(NOW - MINUTE) };
    await service.planDay('org', 'tech', DAY, { follow: false });

    // Twenty minutes on and a kilometre off the line: a followed route redraws.
    const later = NOW + 20 * MINUTE;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    state.ping = { latitude: PLACE.latitude + 0.01, longitude: PLACE.longitude, recordedAt: new Date(later - MINUTE) };
    const reused = await service.planDay('org', 'tech', DAY, { follow: false });

    expect(calls.route).toBe(1);
    expect(reused.legs.length).toBeGreaterThan(0);

    state.stops = ['b'];
    await service.planDay('org', 'tech', DAY, { follow: false });
    expect(calls.route).toBe(2);

    // The same day, followed, redraws for the position -- once the line drawn
    // a moment ago for the changed stops is two minutes old.
    state.ping = { latitude: PLACE.latitude + 0.03, longitude: PLACE.longitude, recordedAt: new Date(later - MINUTE) };
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(2);

    const afterTheFloor = later + MIN_OFF_ROUTE_REDRAW_MS;
    jest.spyOn(Date, 'now').mockReturnValue(afterTheFloor);
    state.ping = { latitude: PLACE.latitude + 0.03, longitude: PLACE.longitude, recordedAt: new Date(afterTheFloor - 5_000) };
    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(3);
  });

  it('redraws at most once every two minutes for a technician who stays off the line all hour', async () => {
    /**
     * The expensive case, at its real size. Nine stops left and a technician
     * working them in another order than the one drawn: every new line heads
     * for a stop they are not driving to, so they are off it again at once.
     * For an hour the console asks for the route every fifteen seconds (its
     * own re-ask while somebody is off the line), and the day's timeline and
     * the technician's phone ask on top -- three callers a tick, 723 asks.
     *
     * Each redraw is a matrix of (9 + 1) squared = 100 billed elements and a
     * billed drive. Without a floor that was 723 redraws and 72,300 elements,
     * more than twice the whole day's allowance (`DAILY_MATRIX_ELEMENTS`,
     * 30,000) from one technician in one hour. With it: one to begin with and
     * one every two minutes.
     */
    const { prisma, state } = day(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    const HOUR = 60 * MINUTE;
    let asks = 0;
    for (let elapsed = 0; elapsed <= HOUR; elapsed += 15_000) {
      const now = NOW + elapsed;
      jest.spyOn(Date, 'now').mockReturnValue(now);
      // Three kilometres from the drawn line, and reported five seconds ago.
      state.ping = { latitude: PLACE.latitude + 0.03, longitude: PLACE.longitude, recordedAt: new Date(now - 5_000) };
      for (const caller of ['console route', 'timeline', 'phone']) {
        void caller;
        expect((await service.planDay('org', 'tech', DAY)).originKind).toBe('LIVE');
        asks += 1;
      }
    }

    expect(asks).toBe(723);
    expect(calls.route).toBe(31);
    expect(calls.matrix).toBe(31);
    expect(calls.elements).toBe(31 * 100);
    expect(HOUR / MIN_OFF_ROUTE_REDRAW_MS + 1).toBe(31);
  });

  it('keeps the live route while the handset is quiet', async () => {
    /**
     * Recalculated while somebody is online and sending, and not otherwise. A
     * phone that stops reporting says nothing new about where they are headed.
     */
    const { prisma, state } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    state.ping = { ...PLACE, recordedAt: new Date(NOW - MINUTE) };
    expect((await service.planDay('org', 'tech', DAY)).originKind).toBe('LIVE');

    state.ping = { ...PLACE, recordedAt: new Date(NOW - 20 * MINUTE) };
    const quiet = await service.planDay('org', 'tech', DAY);

    expect(quiet.originKind).toBe('LAST_KNOWN');
    expect(calls.route).toBe(1);
  });
});

describe('which day a route belongs to', () => {
  it('does not start an earlier day from where somebody is now', async () => {
    const { prisma, state } = day(['a', 'b']);
    const { client } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);
    state.ping = { latitude: 29.7, longitude: -95.3, recordedAt: new Date(NOW - MINUTE) };

    const today = await service.planDay('org', 'tech', DAY);
    const earlier = await service.planDay('org', 'tech', new Date(NOW - 2 * DAY_MS));

    // The same position starts today's route, and has no business in the past.
    expect(today.originKind).toBe('LIVE');
    expect(earlier.originKind).toBe('OFFICE');
  });
});

describe('two callers at once', () => {
  it('share one draw rather than each starting their own', async () => {
    // The route panel and the day summary poll on separate timers; when they
    // coincide on a day needing a redraw, that must still be one request.
    const { prisma } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    await Promise.all([
      service.planDay('org', 'tech', DAY),
      service.planDay('org', 'tech', DAY),
      service.planDay('org', 'tech', DAY),
    ]);

    expect(calls.route).toBe(1);
  });

  it('do not share a draw made for stops that have since changed', async () => {
    /**
     * The first caller's draw is still under way when a stop is finished. The
     * second caller must not be handed the old stops back -- it would remember
     * that route as drawn for the new ones, and a home route never redraws for
     * age, so the finished stop would stay on the map all day.
     */
    const { prisma, state } = day(['a', 'b']);
    const { client, calls } = google();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let underway!: () => void;
    const started = new Promise<void>((resolve) => (underway = resolve));
    const matrix = client.matrix;
    client.matrix = async (points) => {
      underway();
      await gate;
      return matrix(points);
    };
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);

    const first = service.planDay('org', 'tech', DAY);
    await started;
    state.stops = ['b'];
    const second = service.planDay('org', 'tech', DAY);
    open();

    const [, afterFinishing] = await Promise.all([first, second]);

    expect(afterFinishing.stops.map((stop) => stop.inspectionId)).toEqual(['inspection-b']);
    expect(calls.route).toBe(2);
  });
});

describe('how much is kept', () => {
  it('forgets the longest-untouched day rather than every day ever opened', async () => {
    const { prisma } = day(['a', 'b']);
    const { client, calls } = google();
    const service = new RouteService(prisma as never, osrmUnused, client as never, {} as never);
    const dayNumber = (n: number) => new Date(NOW + n * DAY_MS);

    for (let n = 1; n <= MAX_DRAWN_ROUTES + 1; n += 1)
      await service.planDay('org', 'tech', dayNumber(n));
    expect(calls.route).toBe(MAX_DRAWN_ROUTES + 1);

    // The newest is still remembered...
    await service.planDay('org', 'tech', dayNumber(MAX_DRAWN_ROUTES + 1));
    expect(calls.route).toBe(MAX_DRAWN_ROUTES + 1);

    // ...and the oldest has made room for it, so it is drawn again.
    await service.planDay('org', 'tech', dayNumber(1));
    expect(calls.route).toBe(MAX_DRAWN_ROUTES + 2);
  });
});
