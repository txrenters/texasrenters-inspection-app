import { Reflector } from '@nestjs/core';

import { AdminController } from '../src/admin/admin.controller';
import {
  ANY_PERMISSIONS_METADATA_KEY,
  PERMISSIONS_METADATA_KEY,
  PermissionsGuard,
} from '../src/common/auth';
import { TechnicianController } from '../src/technician/technician.controller';
import { TechnicianTimelineService } from '../src/technician/technician-timeline.service';

/**
 * Where a technician is, for a phone that gives no location (the technician
 * map audit, 2026-12-09).
 *
 * On 2026-12-08 the one technician with the app open had never sent a
 * position: her iPhone did not allow it. The map had no "here now" for her,
 * and every arrival after it was counted from the office. She had pressed
 * Start at her fifth property twenty-four minutes before.
 */

const dec = (value: number) => ({ toNumber: () => value }) as never;

/** 3:27 PM in Texas. */
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const MINUTE = 60_000;
const later = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  jest.restoreAllMocks();
});

const A = { latitude: 29.7604, longitude: -95.3698 };
const B = { latitude: 29.7684, longitude: -95.3698 };

function assignment(
  id: string,
  building: string,
  at: { latitude: number; longitude: number },
  over: {
    status?: string;
    startedAt?: Date | null;
    submittedAt?: Date | null;
    completedAt?: Date | null;
    geofence?: { latitude: number; longitude: number } | null;
  } = {},
) {
  return {
    inspection: {
      id,
      status: over.status ?? 'SCHEDULED',
      startedAt: over.startedAt ?? null,
      submittedAt: over.submittedAt ?? null,
      completedAt: over.completedAt ?? null,
      propertywareBuildingId: building,
      propertywareBuilding: {
        id: building,
        name: `${building} address`,
        latitude: dec(at.latitude),
        longitude: dec(at.longitude),
        geofence: over.geofence
          ? { latitude: dec(over.geofence.latitude), longitude: dec(over.geofence.longitude) }
          : null,
      },
    },
  };
}

const stop = (inspectionId: string, at: { latitude: number; longitude: number }) => ({
  inspectionId,
  propertyId: inspectionId,
  propertyName: inspectionId,
  addressLine1: inspectionId,
  city: 'Houston',
  ...at,
});

/** Drawn from the visit she started: A where she stands, B fifty-six minutes on. */
const ROUTE = {
  technicianId: 'tech',
  origin: { ...A, recordedAt: later(-24) },
  originKind: 'STARTED_VISIT',
  stops: [stop('inspection-a', A), stop('inspection-b', B)],
  legs: [
    { fromStopId: null, toStopId: 'inspection-a', distanceMeters: 0, durationSeconds: 0 },
    {
      fromStopId: 'inspection-a',
      toStopId: 'inspection-b',
      distanceMeters: 60_000,
      durationSeconds: 56 * 60,
    },
  ],
  totalDistanceMeters: 60_000,
  totalDurationSeconds: 56 * 60,
  unroutable: [],
  geometry: [
    [A.latitude, A.longitude],
    [B.latitude, B.longitude],
  ],
  originOutsideServiceArea: false,
  airTravel: null,
  source: 'MAPBOX_FREE_FLOW',
};

const USER = { id: 'dispatcher', organizationId: 'org' } as never;

function timelineOver(
  assignments: unknown[],
  pings: { latitude: unknown; longitude: unknown; recordedAt: Date }[] = [],
) {
  const prisma = {
    inspectionAssignment: { findMany: async () => assignments },
    technicianLocationPing: { findMany: async () => pings },
  };
  return new TechnicianTimelineService(prisma as never, { planDay: async () => ROUTE } as never);
}

describe('the day of a technician whose phone gives no location', () => {
  it('puts them at the visit they pressed Start on, and counts the day from there', async () => {
    const { projection, totals } = await timelineOver([
      assignment('inspection-a', 'building-a', A, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 24 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toMatchObject({
      placeId: 'building-a',
      inspectionIds: ['inspection-a'],
      arrivedAt: later(-24),
      source: 'APP',
      onSiteSeconds: 24 * 60,
      remainingSeconds: 16 * 60,
    });
    // Sixteen minutes left there and fifty-six to drive: 4:39 PM.
    expect(projection.arrivals).toEqual([
      { inspectionId: 'inspection-b', arriveAt: later(72), driveSeconds: 56 * 60 },
    ]);
    // Nothing was measured by GPS, and nothing is claimed to have been.
    expect(totals.shiftSeconds).toBe(0);
  });

  it('has nobody anywhere before a visit is started', async () => {
    const { projection } = await timelineOver([
      assignment('inspection-a', 'building-a', A),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toBeNull();
  });

  it('does not read a visit started on another day as today\'s', async () => {
    const { projection } = await timelineOver([
      assignment('inspection-a', 'building-a', A, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 26 * 60 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toBeNull();
  });

  it('does not read a visit already handed in as under way', async () => {
    const { projection } = await timelineOver([
      assignment('inspection-a', 'building-a', A, {
        status: 'TECHNICIAN_SUBMITTED',
        startedAt: new Date(NOW - 60 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toBeNull();
  });
});

describe('a Start left behind by a visit finished elsewhere since', () => {
  // On production a Start at 9:56 never handed in kept a technician "here now"
  // with 3 h 41 on site, after a work order 74 km away was completed at 12:51.
  const C = { latitude: 30.2, longitude: -95.6 };

  it('does not keep them at the Start once a visit at another property is finished after it', async () => {
    const { projection } = await timelineOver([
      assignment('inspection-a', 'building-a', A, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 221 * MINUTE),
      }),
      assignment('work-order-c', 'building-c', C, {
        status: 'COMPLETED',
        completedAt: new Date(NOW - 46 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toBeNull();
  });

  it('keeps them at the Start when the visit finished since is at the same property', async () => {
    const { projection } = await timelineOver([
      assignment('inspection-a', 'building-a', A, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 24 * MINUTE),
      }),
      assignment('inspection-a2', 'building-a', A, {
        status: 'TECHNICIAN_SUBMITTED',
        startedAt: new Date(NOW - 30 * MINUTE),
        submittedAt: new Date(NOW - 5 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toMatchObject({ placeId: 'building-a', source: 'APP' });
  });

  it('keeps them at a Start newer than the last visit finished', async () => {
    const { projection } = await timelineOver([
      assignment('work-order-c', 'building-c', C, {
        status: 'COMPLETED',
        completedAt: new Date(NOW - 60 * MINUTE),
      }),
      assignment('inspection-a', 'building-a', A, {
        status: 'IN_PROGRESS',
        startedAt: new Date(NOW - 24 * MINUTE),
      }),
      assignment('inspection-b', 'building-b', B),
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(projection.current).toMatchObject({ placeId: 'building-a', source: 'APP' });
  });
});

describe('where a visit is measured from', () => {
  it('is the centre the office corrected, as the map draws the property', async () => {
    // The geocoder's pin is 1.3 km from where the office put the property.
    // The phone reports from the corrected centre: that is the visit.
    const corrected = { latitude: 29.772, longitude: -95.3698 };
    const fix = (iso: string) => ({
      latitude: dec(corrected.latitude),
      longitude: dec(corrected.longitude),
      recordedAt: new Date(iso),
    });
    const { stops, untimedInspectionIds } = await timelineOver(
      [
        assignment('inspection-a', 'building-a', A, { geofence: corrected }),
        assignment('inspection-b', 'building-b', B),
      ],
      [fix('2026-12-08T20:00:00.000Z'), fix('2026-12-08T20:30:00.000Z')],
    ).dayFor(USER, 'tech', new Date(NOW));

    expect(stops.find((each) => each.buildingId === 'building-a')?.onSiteSeconds).toBe(30 * 60);
    expect(untimedInspectionIds).toEqual([]);
  });

  it('still names a stop with no coordinate as one it cannot time', async () => {
    const unplaced = assignment('inspection-b', 'building-b', B);
    unplaced.inspection.propertywareBuilding.latitude = null as never;
    unplaced.inspection.propertywareBuilding.longitude = null as never;

    const { untimedInspectionIds } = await timelineOver([
      assignment('inspection-a', 'building-a', A),
      unplaced,
    ]).dayFor(USER, 'tech', new Date(NOW));

    expect(untimedInspectionIds).toEqual(['inspection-b']);
  });
});

describe('the route, as a phone reads a start at a started visit', () => {
  const request = { user: { organizationId: 'org-1', id: 'tech-1' } } as never;
  const controllerReturning = (originKind: string | null) =>
    new TechnicianController(
      {} as never,
      {} as never,
      {} as never,
      { planDay: jest.fn().mockResolvedValue({ technicianId: 'tech-1', originKind, stops: [] }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

  it('calls it LAST_KNOWN, which every installed phone knows', async () => {
    // A phone built before 1.4.1 throws on a kind it does not name and drops
    // the whole route, the day's suggested order with it.
    expect((await controllerReturning('STARTED_VISIT').technicianRoute(request)).originKind).toBe(
      'LAST_KNOWN',
    );
  });

  it('leaves the other kinds, and a route with none, as they were', async () => {
    expect((await controllerReturning('OFFICE').technicianRoute(request)).originKind).toBe('HOME');
    expect((await controllerReturning('LIVE').technicianRoute(request)).originKind).toBe('LIVE');
    expect((await controllerReturning(null).technicianRoute(request)).originKind).toBeNull();
  });
});

describe('who may read the map\'s roster', () => {
  const handler = AdminController.prototype.mapAssignments;
  const guard = new PermissionsGuard(new Reflector());
  const asking = (permissions: string[]) =>
    ({
      getHandler: () => handler,
      getClass: () => AdminController,
      switchToHttp: () => ({ getRequest: () => ({ user: { permissions, mustChangePassword: false } }) }),
    }) as never;

  it('is behind either technicians key, and no other', () => {
    expect(Reflect.getMetadata(ANY_PERMISSIONS_METADATA_KEY, handler)).toEqual([
      'technicians:read',
      'technicians:locate',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, handler)).toBeUndefined();
  });

  it('answers a role that may locate technicians, which is all the technician map asks for', () => {
    expect(guard.canActivate(asking(['technicians:locate']))).toBe(true);
    expect(guard.canActivate(asking(['technicians:read']))).toBe(true);
  });

  it('refuses a role with neither', () => {
    expect(() => guard.canActivate(asking(['inspections:read', 'properties:read']))).toThrow();
  });
});
