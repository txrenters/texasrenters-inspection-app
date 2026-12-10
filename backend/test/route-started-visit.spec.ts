import { OFFICE } from '@texasrenters/shared';

import { RouteService } from '../src/routing/route.service';

/**
 * A route that starts from the visit its technician pressed Start on, and
 * what that costs (the technician map audit, 2026-12-09).
 *
 * A phone that gives no location has no live position, so its technician's
 * route was drawn and timed from the office all day -- for somebody at their
 * fifth property. Pressing Start says where they are. These pin down that the
 * route then starts there, that every stop stands where the map's disc does,
 * and that the extra billed draws are one per Start and never one per poll.
 */

const dec = (value: number) => ({ toNumber: () => value }) as never;

/** 3:27 PM in Texas, a Tuesday. */
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const DAY = new Date(NOW);
const MINUTE = 60_000;

let clock = NOW;
beforeEach(() => {
  clock = NOW;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  jest.restoreAllMocks();
});

interface Visit {
  id: string;
  status: 'SCHEDULED' | 'IN_PROGRESS' | 'TECHNICIAN_SUBMITTED' | 'COMPLETED';
  startedAt: Date | null;
  submittedAt: Date | null;
  /** Completed in Jobber, with nothing pressed in the app. */
  completedAt?: Date | null;
  latitude: number;
  longitude: number;
  /** The centre the office corrected, when it has. */
  geofence?: { latitude: number; longitude: number } | null;
}

const visit = (id: string, index: number, over: Partial<Visit> = {}): Visit => ({
  id,
  status: 'SCHEDULED',
  startedAt: null,
  submittedAt: null,
  latitude: 29.7 + index * 0.01,
  longitude: -95.5,
  ...over,
});

interface Ping {
  latitude: number;
  longitude: number;
  recordedAt: Date;
}

function day(visits: Visit[]) {
  const state: { visits: Visit[]; ping: Ping | null } = { visits, ping: null };
  const prisma = {
    inspectionAssignment: {
      findMany: async () =>
        state.visits.map((each) => ({
          inspection: {
            id: each.id,
            status: each.status,
            startedAt: each.startedAt,
            submittedAt: each.submittedAt,
            completedAt: each.completedAt ?? null,
            propertywareBuilding: {
              id: `building-${each.id}`,
              name: `${each.id} address`,
              addressLine1: `${each.id} address`,
              city: 'Houston',
              latitude: dec(each.latitude),
              longitude: dec(each.longitude),
              geofence: each.geofence
                ? { latitude: dec(each.geofence.latitude), longitude: dec(each.geofence.longitude) }
                : null,
            },
            property: null,
          },
        })),
    },
    technicianLocationPing: {
      findFirst: async () =>
        state.ping
          ? {
              latitude: dec(state.ping.latitude),
              longitude: dec(state.ping.longitude),
              recordedAt: state.ping.recordedAt,
            }
          : null,
    },
  };
  return { prisma, state };
}

/** A router that counts what it is asked for, as the bill does: per element. */
function router() {
  const calls = { matrix: 0, route: 0, elements: 0 };
  const client = {
    configured: true,
    matrix: async (points: unknown[]) => {
      calls.matrix += 1;
      calls.elements += points.length * points.length;
      const grid = Array.from({ length: points.length }, (_, i) =>
        Array.from({ length: points.length }, (_, j) => (i === j ? 0 : 600)),
      );
      return { durations: grid, distances: grid };
    },
    route: async (points: { latitude: number; longitude: number }[]) => {
      calls.route += 1;
      const legs = points.slice(1).map(() => ({ durationSeconds: 600, distanceMeters: 5000 }));
      return {
        durationSeconds: legs.length * 600,
        distanceMeters: legs.length * 5000,
        legs,
        geometry: points.map((point) => [point.longitude, point.latitude]),
      };
    },
  };
  return { client, calls };
}

const osrmUnused = {
  configured: false,
  durations: async () => null,
  route: async () => null,
  snappable: async () => null,
} as never;

const serviceFor = (prisma: unknown, client: unknown) =>
  new RouteService(prisma as never, osrmUnused, client as never, {} as never);

/** The map, the day's timeline and the phone, each asking every fifteen seconds. */
async function everybodyAsksFor(service: RouteService, minutes: number) {
  for (let asked = 0; asked < minutes * 4; asked += 1) {
    clock += 15_000;
    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', DAY);
    await service.planDay('org', 'tech', DAY, { follow: false });
  }
}

describe('a route for a phone that gives no location', () => {
  it('starts from the office until a visit is started', async () => {
    const { prisma } = day([visit('a', 0), visit('b', 1)]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('OFFICE');
    expect(route.origin).toMatchObject(OFFICE);
  });

  it('starts from the visit they pressed Start on', async () => {
    const startedAt = new Date(NOW - 24 * MINUTE);
    const { prisma } = day([
      visit('a', 0, { status: 'IN_PROGRESS', startedAt }),
      visit('b', 1),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('STARTED_VISIT');
    expect(route.origin).toEqual({
      latitude: 29.7,
      longitude: -95.5,
      recordedAt: startedAt.toISOString(),
    });
  });

  it('starts from the newest, for somebody who left one open and started the next', async () => {
    const { prisma } = day([
      visit('a', 0, { status: 'IN_PROGRESS', startedAt: new Date(NOW - 90 * MINUTE) }),
      visit('b', 1, { status: 'IN_PROGRESS', startedAt: new Date(NOW - 10 * MINUTE) }),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.origin).toMatchObject({ latitude: 29.71, longitude: -95.5 });
  });

  it('does not start from a visit started on another day', async () => {
    const { prisma } = day([
      visit('a', 0, { status: 'IN_PROGRESS', startedAt: new Date(NOW - 26 * 60 * MINUTE) }),
      visit('b', 1),
    ]);
    const { client } = router();

    expect((await serviceFor(prisma, client).planDay('org', 'tech', DAY)).originKind).toBe('OFFICE');
  });

  it('prefers a live position to the visit they started', async () => {
    const { prisma, state } = day([
      visit('a', 0, { status: 'IN_PROGRESS', startedAt: new Date(NOW - 24 * MINUTE) }),
      visit('b', 1),
    ]);
    state.ping = { latitude: 29.95, longitude: -95.55, recordedAt: new Date(NOW - MINUTE) };
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('LIVE');
    expect(route.origin).toMatchObject({ latitude: 29.95, longitude: -95.55 });
  });
});

describe('a route for somebody who finished a visit since', () => {
  // On production a work order was completed in Jobber 74 km from a visit
  // started at 9:56 and never handed in; the route still ran from the Start.
  it('starts from the visit finished after a Start left open elsewhere', async () => {
    const completedAt = new Date(NOW - 46 * MINUTE);
    const { prisma } = day([
      visit('a', 0, { status: 'IN_PROGRESS', startedAt: new Date(NOW - 221 * MINUTE) }),
      visit('b', 1, { status: 'COMPLETED', completedAt }),
      visit('c', 2),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('FINISHED_VISIT');
    expect(route.origin).toEqual({ latitude: 29.71, longitude: -95.5, recordedAt: completedAt.toISOString() });
  });

  it('starts from the visit they handed in, not the office, on a day with no position', async () => {
    const submittedAt = new Date(NOW - 11 * MINUTE);
    const { prisma } = day([
      visit('a', 0, { status: 'TECHNICIAN_SUBMITTED', startedAt: new Date(NOW - 60 * MINUTE), submittedAt }),
      visit('b', 1),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('FINISHED_VISIT');
    expect(route.origin).toMatchObject({ latitude: 29.7, longitude: -95.5 });
  });

  it('starts from the newest finished, and not from one finished on another day', async () => {
    const { prisma } = day([
      visit('a', 0, { status: 'COMPLETED', completedAt: new Date(NOW - 26 * 60 * MINUTE) }),
      visit('b', 1, { status: 'COMPLETED', completedAt: new Date(NOW - 90 * MINUTE) }),
      visit('c', 2, { status: 'COMPLETED', completedAt: new Date(NOW - 30 * MINUTE) }),
      visit('d', 3),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.origin).toMatchObject({ latitude: 29.72, longitude: -95.5 });
  });

  it('prefers a position newer than the finish', async () => {
    const { prisma, state } = day([
      visit('a', 0, { status: 'COMPLETED', completedAt: new Date(NOW - 46 * MINUTE) }),
      visit('b', 1),
    ]);
    state.ping = { latitude: 29.95, longitude: -95.55, recordedAt: new Date(NOW - 20 * MINUTE) };
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.originKind).toBe('LAST_KNOWN');
  });
});

describe('what the finished-visit start costs', () => {
  it('draws once per finish, the draw the stop leaving the list always cost', async () => {
    const { prisma, state } = day([visit('a', 0), visit('b', 1), visit('c', 2)]);
    const { client, calls } = router();
    const service = serviceFor(prisma, client);

    await everybodyAsksFor(service, 10);
    expect(calls.matrix).toBe(1);

    // Completed in Jobber, nothing pressed in the app: one draw, from there.
    state.visits[0] = { ...state.visits[0]!, status: 'COMPLETED', completedAt: new Date(clock) };
    await everybodyAsksFor(service, 60);
    expect(calls.matrix).toBe(2);
    expect((await service.planDay('org', 'tech', DAY)).originKind).toBe('FINISHED_VISIT');
  });
});

describe('what the started-visit start costs', () => {
  it('draws once per Start, however long and however often it is asked for', async () => {
    const { prisma, state } = day([visit('a', 0), visit('b', 1), visit('c', 2)]);
    const { client, calls } = router();
    const service = serviceFor(prisma, client);

    await everybodyAsksFor(service, 10);
    expect(calls.route).toBe(1);

    state.visits[0] = { ...state.visits[0]!, status: 'IN_PROGRESS', startedAt: new Date(clock) };
    // Forty minutes on site: 480 asks, one draw.
    await everybodyAsksFor(service, 40);
    expect(calls.route).toBe(2);
    expect(calls.matrix).toBe(2);
  });

  it('adds no draw for a live technician who presses Start and goes quiet indoors', async () => {
    const { prisma, state } = day([visit('a', 0), visit('b', 1)]);
    // On the line the router will draw, at the first property's door.
    state.ping = { latitude: 29.7, longitude: -95.5, recordedAt: new Date(clock - 30_000) };
    const { client, calls } = router();
    const service = serviceFor(prisma, client);

    await service.planDay('org', 'tech', DAY);
    expect(calls.route).toBe(1);

    // Start, and no position for the next half hour: the phone has not moved.
    state.visits[0] = { ...state.visits[0]!, status: 'IN_PROGRESS', startedAt: new Date(clock) };
    for (let asked = 0; asked < 120; asked += 1) {
      clock += 15_000;
      const route = await service.planDay('org', 'tech', DAY, { follow: false });
      // The answer still says where they are by the newest thing known.
      if (asked === 119) expect(route.originKind).toBe('STARTED_VISIT');
    }
    expect(calls.route).toBe(1);
  });

  it('costs a nine-visit day with no positions eighteen draws and 768 matrix elements', async () => {
    /**
     * The whole day, as the bill counts it. Nine visits, a phone that never
     * sends a position, and three readers asking every fifteen seconds from
     * before the first Start to after the last Submit: 6,480 asks.
     *
     * One draw before anything is started, one for each Start, one for each
     * Submit that leaves something to drive to. Without the started-visit
     * start the same day is nine draws and 384 elements, every one of them
     * from the office.
     */
    const visits = Array.from({ length: 9 }, (_, index) => visit(`v${index + 1}`, index));
    const { prisma, state } = day(visits);
    const { client, calls } = router();
    const service = serviceFor(prisma, client);
    let asks = 0;
    const ask = async (minutes: number) => {
      await everybodyAsksFor(service, minutes);
      asks += minutes * 4 * 3;
    };

    await ask(10);
    for (let index = 0; index < visits.length; index += 1) {
      state.visits[index] = {
        ...state.visits[index]!,
        status: 'IN_PROGRESS',
        startedAt: new Date(clock),
      };
      await ask(40);
      state.visits[index] = {
        ...state.visits[index]!,
        status: 'TECHNICIAN_SUBMITTED',
        submittedAt: new Date(clock),
      };
      await ask(20);
    }

    expect(asks).toBe(6_600);
    expect(calls.matrix).toBe(18);
    expect(calls.elements).toBe(768);
    // Eighteen drives for those draws, and the nine this day always asked for:
    // the grey line through the finished visits, once for each Submit.
    expect(calls.route).toBe(18 + 9);
  });
});

describe('where a stop stands', () => {
  it('is the centre the office corrected, as the map draws the property', async () => {
    const { prisma } = day([
      visit('a', 0, { geofence: { latitude: 29.7031, longitude: -95.5042 } }),
      visit('b', 1),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);
    const byId = new Map(route.stops.map((stop) => [stop.inspectionId, stop]));

    expect(byId.get('a')).toMatchObject({ latitude: 29.7031, longitude: -95.5042 });
    // No correction: the geocoder's pin, as before.
    expect(byId.get('b')).toMatchObject({ latitude: 29.71, longitude: -95.5 });
  });

  it('starts the route from the corrected centre of a started visit', async () => {
    const { prisma } = day([
      visit('a', 0, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 5 * MINUTE),
        geofence: { latitude: 29.7031, longitude: -95.5042 },
      }),
      visit('b', 1),
    ]);
    const { client } = router();

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.origin).toMatchObject({ latitude: 29.7031, longitude: -95.5042 });
  });

  it('still carries a stop that was never placed, rather than dropping it', async () => {
    const { prisma } = day([visit('a', 0), visit('b', 1)]);
    const { client } = router();
    const original = prisma.inspectionAssignment.findMany;
    prisma.inspectionAssignment.findMany = async () => {
      const rows = await original();
      rows[1]!.inspection.propertywareBuilding.latitude = null as never;
      rows[1]!.inspection.propertywareBuilding.longitude = null as never;
      return rows;
    };

    const route = await serviceFor(prisma, client).planDay('org', 'tech', DAY);

    expect(route.stops.map((stop) => stop.inspectionId)).toEqual(['a']);
    expect(route.unroutable).toEqual([
      { inspectionId: 'b', propertyName: 'b address', reason: 'NO_COORDINATES' },
    ]);
  });
});
