import { DriveTimeSource, InspectionType, PlanOriginKind, TbpPlanStatus, TbpStopStatus } from '@prisma/client';
import { OFFICE, plannedVisitDaysOfQuarter, workingDaysOfQuarter } from '@texasrenters/shared';

import type { TechnicianSkillsService } from '../src/admin/technician-skills.service';
import type { PrismaService } from '../src/common/prisma.service';
import type { GoogleRoutesClient } from '../src/routing/google-routes.client';
import type { MapboxDirectionsClient } from '../src/routing/mapbox-directions.client';
import type { OsrmClient } from '../src/routing/osrm.client';
import { QuarterPlannerService, routingSettings } from '../src/planning/quarter-planner.service';

interface StopRow {
  id: string;
  sequence: number;
  latitude: number | null;
  longitude: number | null;
  inspectionType?: InspectionType;
  previousTechnicianId?: string | null;
  /** `YYYY-MM-DD`, as a coordinator or an earlier run left it. */
  scheduledOn?: string | null;
  assignedTechnicianId?: string | null;
  scheduleOverriddenAt?: Date | null;
  technicianOverriddenAt?: Date | null;
  onSiteMinutes?: number | null;
  onSiteMinutesOverriddenAt?: Date | null;
  /** As the tenant report writes it. */
  zone?: string | null;
  /** `YYYY-MM-DD`, the day of its visit last quarter. */
  previousVisitOn?: string | null;
  /** Set once the visit has been published: it is an inspection somebody is sent to. */
  inspectionId?: string | null;
  /** The property: what a group template names. */
  buildingId?: string | null;
  /** Where the office says it is, when its address was never found. */
  placedByOffice?: Point;
}

/** A group template as the database holds one: each group's buildings in order. */
interface TemplateRow {
  id: string;
  name: string;
  revision: number;
  archivedAt?: Date | null;
  /** `target` is how many properties the office drew the group to hold: its size, when not said. */
  groups: { id?: string; name: string; color?: string; target?: number; buildingIds: string[] }[];
}

interface Point {
  latitude: number;
  longitude: number;
}

/** Houston-ish coordinates, so distances are realistic rather than degenerate. */
const stop = (id: string, sequence: number, offset = 0, extra: Partial<StopRow> = {}): StopRow => ({
  id,
  sequence,
  latitude: 29.76 + offset * 0.01,
  longitude: -95.37,
  ...extra,
});

/**
 * Every working day of Q4 2026 except the first, as closed days.
 *
 * The routing tests need several stops on *one* day, and the planner
 * deliberately spreads a quarter across all of its working days -- so with
 * sixty-odd of them two stops land weeks apart. Closing the office for the rest
 * of the quarter is the honest way to say "one working day".
 */
const onlyTheFirstWorkingDay = () => workingDaysOfQuarter({ year: 2026, quarter: 4 }).slice(1);

const PLAN = {
  id: 'plan-1',
  status: TbpPlanStatus.DRAFT as TbpPlanStatus,
  quarterYear: 2026,
  quarterNumber: 4,
  occupiedVisitMinutes: 30,
  hvacVisitMinutes: 45,
  maxOnSiteMinutes: 360,
  maxDriveMinutes: 90,
  minStopsPerDay: 9,
  maxStopsPerDay: 12,
  maxLegMinutes: 20,
  holidays: [] as string[],
  excludedZones: [] as string[],
  startsOn: null as Date | null,
  crewTechnicianIds: [] as string[],
  // `NOT NULL DEFAULT false` in the database, so a plan always has an answer.
  jobberUnassigned: false,
};

/** The plan's settings as routing takes them. */
const SETTINGS = {
  occupiedVisitMinutes: 30,
  hvacVisitMinutes: 45,
  maxOnSiteMinutes: 360,
  maxDriveMinutes: 90,
  minStopsPerDay: 9,
  maxStopsPerDay: 12,
  maxLegMinutes: 20,
  holidays: [] as string[],
  excludedZones: [] as string[],
  startsOn: null as string | null,
  technicianIds: [] as string[],
  jobberUnassigned: false,
  groupTemplateId: null as string | null,
};

const Q4 = { year: 2026, quarter: 4 as const };

/**
 * Road times are opt-in now, and every test below this line was written when
 * they were the default. Turning them on here keeps each one asking what it
 * was written to ask; the ordinary estimate path gets its own block at the end.
 */
beforeEach(() => {
  process.env.PLANNING_ROAD_DRIVE_TIMES = 'true';
});

afterEach(() => {
  delete process.env.PLANNING_ROAD_DRIVE_TIMES;
});

const build = (
  stops: StopRow[],
  options: {
    plan?: Partial<typeof PLAN>;
    /**
     * Planning profiles. On the benefit-package crew in the order given, unless
     * `tbpZoneOrder` says otherwise -- null is not on the crew.
     */
    technicians?: {
      technicianId: string;
      isPlannable: boolean;
      tbpZoneOrder?: number | null;
      handlesMoveOuts?: boolean;
      /** An account that has left: never sent out. */
      isActive?: boolean;
    }[];
    /** Move-outs and move-ins booked in the quarter, as the inspections query answers. */
    booked?: { id: string; scheduledAt: string; latitude: number | null; kind?: 'MOVE_OUT' | 'MOVE_IN'; assignedTo?: string }[];
    /** A day's move-outs and move-ins recorded by an earlier layout, for measuring it again. */
    anchorRows?: { inspectionId: string; onSiteMinutes: number; latitude: number; kind?: 'MOVE_OUT' | 'MOVE_IN' }[];
    qualified?: string[];
    qualifiedFor?: Partial<Record<InspectionType, string[]>>;
    /** Seconds between two points, as Google would say. Null: Google is not configured. */
    googleSeconds?: ((from: Point, to: Point) => number) | null;
    osrmDurations?: number[][] | null;
    /**
     * Seconds between two points, as Mapbox would say. Null -- the default --
     * is a deployment with no Mapbox token, which is what every case written
     * before it needs: Mapbox is asked first, so one that answered would
     * quietly take the measurement away from the router under test.
     */
    mapboxSeconds?: ((from: Point, to: Point) => number) | null;
    /** The organization's group templates. */
    templates?: TemplateRow[];
  } = {},
) => {
  const technicians = options.technicians ?? [{ technicianId: 'tech-1', isPlannable: true }];
  const qualified = options.qualified ?? technicians.map((row) => row.technicianId);
  const profiles = technicians.map((row, index) => ({
    tbpZoneOrder: index + 1,
    ...row,
  }));

  const dayCreate = jest.fn().mockResolvedValue({});
  const dayUpsert = jest.fn().mockResolvedValue({});
  const stopUpdate = jest.fn().mockResolvedValue({});
  const stopUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
  const dayDeleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const planUpdate = jest.fn().mockResolvedValue({});
  const anchorCreate = jest.fn().mockResolvedValue({});
  const anchorUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const anchorDeleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const inspectionFindMany = jest.fn().mockResolvedValue(
    (options.booked ?? []).map((row) => ({
      id: row.id,
      inspectionType: row.kind ?? InspectionType.MOVE_OUT,
      scheduledAt: new Date(`${row.scheduledAt}T00:00:00.000Z`),
      propertywareBuilding: row.latitude === null ? null : { latitude: row.latitude, longitude: -95.37 },
      assignments: row.assignedTo ? [{ technicianId: row.assignedTo }] : [],
    })),
  );

  const client = {
    tbpQuarterPlan: {
      findFirst: jest.fn().mockResolvedValue({ ...PLAN, ...options.plan }),
      update: planUpdate,
    },
    tbpQuarterPlanStop: {
      findMany: jest.fn().mockResolvedValue(
        stops.map((row) => ({
          id: row.id,
          sequence: row.sequence,
          zone: row.zone === undefined ? '1' : row.zone,
          inspectionType: row.inspectionType ?? InspectionType.OCCUPIED,
          previousTechnicianId: row.previousTechnicianId ?? null,
          previousVisitOn: row.previousVisitOn ? new Date(`${row.previousVisitOn}T00:00:00.000Z`) : null,
          scheduledOn: row.scheduledOn ? new Date(`${row.scheduledOn}T00:00:00.000Z`) : null,
          assignedTechnicianId: row.assignedTechnicianId ?? null,
          inspectionId: row.inspectionId ?? null,
          scheduleOverriddenAt: row.scheduleOverriddenAt ?? null,
          technicianOverriddenAt: row.technicianOverriddenAt ?? null,
          onSiteMinutes: row.onSiteMinutes ?? null,
          onSiteMinutesOverriddenAt: row.onSiteMinutesOverriddenAt ?? null,
          propertywareBuildingId: row.buildingId ?? null,
          propertywareBuilding: row.placedByOffice
            ? { latitude: null, longitude: null, geofence: row.placedByOffice }
            : row.latitude === null
              ? null
              : { latitude: row.latitude, longitude: row.longitude },
        })),
      ),
      updateMany: stopUpdateMany,
      update: stopUpdate,
      count: jest.fn().mockResolvedValue(0),
    },
    technicianPlanningProfile: {
      // As the database would answer: the profiles of the technicians a plan chose, or
      // the crew query -- plannable, on the crew, in order.
      findMany: jest.fn(({ where }: { where: { technicianId?: { in: string[] } } }) =>
        Promise.resolve(
          where.technicianId
            ? profiles.filter((row) => where.technicianId!.in.includes(row.technicianId))
            : profiles
                .filter((row) => row.isPlannable && row.tbpZoneOrder !== null)
                .sort((left, right) => left.tbpZoneOrder! - right.tbpZoneOrder!),
        ),
      ),
      findFirst: jest.fn(({ where }: { where: { technicianId?: string; handlesMoveOuts?: boolean } }) =>
        Promise.resolve(
          where.handlesMoveOuts
            ? (profiles
                .filter((row) => row.isPlannable && row.handlesMoveOuts)
                .sort((left, right) => (left.tbpZoneOrder ?? 99) - (right.tbpZoneOrder ?? 99))[0] ?? null)
            : (profiles.find((row) => row.technicianId === where.technicianId) ?? null),
        ),
      ),
    },
    // No day measured before, unless a case says so.
    tbpQuarterPlanDay: { deleteMany: dayDeleteMany, create: dayCreate, upsert: dayUpsert, findMany: jest.fn().mockResolvedValue([]) },
    tbpQuarterPlanAnchor: {
      deleteMany: anchorDeleteMany,
      create: anchorCreate,
      updateMany: anchorUpdateMany,
      findMany: jest.fn().mockResolvedValue(
        (options.anchorRows ?? []).map((row) => ({
          inspectionId: row.inspectionId,
          onSiteMinutes: row.onSiteMinutes,
          inspection: { inspectionType: row.kind ?? InspectionType.MOVE_OUT, propertywareBuilding: { latitude: row.latitude, longitude: -95.37 } },
        })),
      ),
    },
    inspection: { findMany: inspectionFindMany },
    tbpGroupTemplate: {
      findFirst: jest.fn(({ where }: { where: { id?: string } }) => {
        const template = (options.templates ?? []).find((row) => row.id === where.id);
        return Promise.resolve(
          template
            ? {
                id: template.id,
                name: template.name,
                revision: template.revision,
                archivedAt: template.archivedAt ?? null,
                groups: template.groups.map((group, index) => ({
                  id: group.id ?? `group-${index + 1}`,
                  position: index + 1,
                  name: group.name,
                  color: group.color ?? '#7f77dd',
                  target: group.target ?? group.buildingIds.length,
                  members: group.buildingIds.map((buildingId) => ({ buildingId })),
                })),
              }
            : null,
        );
      }),
    },
    userProfile: {
      findMany: jest.fn(({ where }: { where: { id?: { in: string[] }; isActive?: boolean } }) =>
        Promise.resolve(
          technicians
            .filter((row) => !where.id || where.id.in.includes(row.technicianId))
            .filter((row) => where.isActive === undefined || (row.isActive ?? true) === where.isActive)
            .map((row) => ({ id: row.technicianId, displayName: `Name of ${row.technicianId}` })),
        ),
      ),
    },
  };

  const prisma = {
    ...client,
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(client),
  } as unknown as PrismaService;

  const skills = {
    qualificationCalendar: jest.fn((_org: string, type: InspectionType, dates: Date[]) =>
      Promise.resolve(
        new Map(
          dates.map((date) => [
            date.toISOString().slice(0, 10),
            (options.qualifiedFor?.[type] ?? qualified).map((technicianId) => ({
              technicianId,
              displayName: technicianId,
              preferredHeld: 0,
              preferredTotal: 0,
            })),
          ]),
        ),
      ),
    ),
  } as unknown as TechnicianSkillsService;

  const seconds = options.googleSeconds;
  const google = {
    matrix: jest.fn((points: Point[]) =>
      Promise.resolve(
        seconds
          ? {
              durations: points.map((from) => points.map((to) => (from === to ? 0 : seconds(from, to)))),
              distances: points.map((from) => points.map((to) => (from === to ? 0 : seconds(from, to) * 10))),
            }
          : null,
      ),
    ),
  } as unknown as GoogleRoutesClient;
  const osrm = {
    durations: jest.fn().mockResolvedValue(options.osrmDurations ?? null),
  } as unknown as OsrmClient;
  const mapboxSeconds = options.mapboxSeconds ?? null;
  const mapbox = {
    matrix: jest.fn(async (points: Point[]) =>
      mapboxSeconds
        ? {
            durations: points.map((from) => points.map((to) => mapboxSeconds(from, to))),
            distances: points.map((from) => points.map((to) => mapboxSeconds(from, to) * 15)),
          }
        : null,
    ),
  } as unknown as MapboxDirectionsClient;

  return {
    service: new QuarterPlannerService(prisma, skills, google, osrm, mapbox),
    dayCreate,
    dayUpsert,
    dayFindMany: client.tbpQuarterPlanDay.findMany,
    anchorFindMany: client.tbpQuarterPlanAnchor.findMany,
    mapbox,
    stopFindMany: client.tbpQuarterPlanStop.findMany,
    stopUpdate,
    stopUpdateMany,
    dayDeleteMany,
    planUpdate,
    anchorCreate,
    anchorUpdateMany,
    anchorDeleteMany,
    inspectionFindMany,
    google,
    osrm,
    skills,
    profileFindMany: client.technicianPlanningProfile.findMany,
  };
};

/** Every planned day of Q4 2026 but these, as closed days: the only days left to plan on. */
const onlyOn = (...dates: string[]) =>
  plannedVisitDaysOfQuarter({ year: 2026, quarter: 4 }).filter((date) => !dates.includes(date));

const updateFor = (stopUpdate: jest.Mock, id: string) =>
  stopUpdate.mock.calls.find((call) => call[0].where.id === id)?.[0].data as Record<string, unknown> | undefined;

/** Five minutes between any two stops. */
const fiveMinutes = () => 300;

/** After a coordinator moves a visit or changes its length, from its window. */
describe('measuring days again after a coordinator’s change', () => {
  const onDay = (id: string, sequence: number, offset: number) => ({
    id,
    sequence,
    zone: '1',
    inspectionType: InspectionType.OCCUPIED,
    onSiteMinutes: 45,
    propertywareBuilding: { latitude: 29.76 + offset * 0.01, longitude: -95.37 },
  });

  it('measures the day a visit joined from the visits on it now, and removes the day it left empty', async () => {
    const { service, stopFindMany, dayUpsert, dayDeleteMany, stopUpdate } = build([], { googleSeconds: fiveMinutes });
    stopFindMany.mockResolvedValueOnce([onDay('s1', 1, 0), onDay('s2', 2, 1)]).mockResolvedValueOnce([]);

    await service.measureDays('org-1', 'plan-1', [
      { date: '2026-10-02', technicianId: 'tech-1' },
      { date: '2026-10-01', technicianId: 'tech-2' },
    ]);

    expect(dayUpsert).toHaveBeenCalledTimes(1);
    const upsert = dayUpsert.mock.calls[0][0];
    expect(upsert.where).toEqual({
      planId_technicianId_date: { planId: 'plan-1', technicianId: 'tech-1', date: new Date('2026-10-02T00:00:00.000Z') },
    });
    expect(upsert.create).toMatchObject({ organizationId: 'org-1', stopCount: 2, onSiteMinutes: 90, totalDriveSeconds: 300 });
    expect(upsert.update).toMatchObject({ stopCount: 2, onSiteMinutes: 90, totalDriveSeconds: 300 });
    expect([updateFor(stopUpdate, 's1')?.positionInDay, updateFor(stopUpdate, 's2')?.positionInDay].sort()).toEqual([1, 2]);
    expect(dayDeleteMany).toHaveBeenCalledWith({
      where: { planId: 'plan-1', organizationId: 'org-1', technicianId: 'tech-2', date: new Date('2026-10-01T00:00:00.000Z') },
    });
  });

  it('measures a day with the move-out it is built around, and keeps it with no visit left', async () => {
    const { service, stopFindMany, dayUpsert, dayDeleteMany, anchorUpdateMany } = build([], {
      googleSeconds: fiveMinutes,
      anchorRows: [{ inspectionId: 'move-out-1', onSiteMinutes: 60, latitude: 29.8 }],
    });
    stopFindMany.mockResolvedValueOnce([onDay('s1', 1, 0)]).mockResolvedValueOnce([]);

    await service.measureDays('org-1', 'plan-1', [
      { date: '2026-10-02', technicianId: 'tech-1' },
      { date: '2026-10-05', technicianId: 'tech-1' },
    ]);

    expect(dayUpsert.mock.calls[0][0].create).toMatchObject({ stopCount: 1, onSiteMinutes: 105, totalDriveSeconds: 300 });
    expect(anchorUpdateMany).toHaveBeenCalledWith({
      where: { planId: 'plan-1', inspectionId: 'move-out-1' },
      data: expect.objectContaining({ positionInDay: expect.any(Number) }),
    });
    // The second day has no visit left, but its move-out is still there.
    expect(dayDeleteMany).not.toHaveBeenCalled();
  });

  it('routes a measured day from the office', async () => {
    const { service, stopFindMany, dayUpsert } = build([], { googleSeconds: fiveMinutes });
    stopFindMany.mockResolvedValueOnce([onDay('s1', 1, 0)]);

    await service.measureDays('org-1', 'plan-1', [{ date: '2026-10-02', technicianId: 'tech-1' }]);

    // One property: nothing to drive between, and the drive from the office shown apart.
    expect(dayUpsert.mock.calls[0][0].create).toMatchObject({
      originKind: PlanOriginKind.OFFICE,
      homeDriveSeconds: 300,
      totalDriveSeconds: 0,
    });
  });
});

describe('routing a draft quarter', () => {
  it('gives every stop a day, a technician and a position', async () => {
    const { service, stopUpdate } = build([stop('s1', 1), stop('s2', 2, 1), stop('s3', 3, 2)]);

    const summary = await service.route('org-1', 'plan-1');

    expect(summary.placed).toBe(3);
    expect(summary.unplaced).toEqual([]);
    for (const id of ['s1', 's2', 's3'])
      expect(updateFor(stopUpdate, id)).toMatchObject({ assignedTechnicianId: expect.any(String), scheduledOn: expect.any(Date) });
    // Three visits are one day, never three of one: nine a day comes first (2026-09-17).
    expect(['s1', 's2', 's3'].map((id) => updateFor(stopUpdate, id)?.positionInDay).sort()).toEqual([1, 2, 3]);
  });

  /**
   * A property that never geocoded cannot be routed, but it must not vanish.
   * `NO_COORDINATES` on the stop is what turns "this tenancy disappeared" into
   * "this address needs geocoding", which somebody can act on.
   */
  it('blocks a stop with no coordinates rather than dropping it', async () => {
    const ungeocoded: StopRow = { id: 's2', sequence: 2, latitude: null, longitude: null };
    const { service, stopUpdateMany } = build([stop('s1', 1), ungeocoded, stop('s3', 3, 2)]);

    const summary = await service.route('org-1', 'plan-1');

    expect(summary.placed).toBe(2);
    expect(stopUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['s2'] } },
        data: expect.objectContaining({ status: TbpStopStatus.BLOCKED, blockedCode: 'NO_COORDINATES' }),
      }),
    );
  });

  /** The other half (2026-12-28): given a position on its page, the next build has a day for it. */
  it('routes a stop whose only position is the one the office gave', async () => {
    const placed: StopRow = {
      id: 's2',
      sequence: 2,
      latitude: null,
      longitude: null,
      placedByOffice: { latitude: 29.77, longitude: -95.37 },
    };
    const { service, stopUpdate } = build([stop('s1', 1), placed, stop('s3', 3, 2)]);

    const summary = await service.route('org-1', 'plan-1');

    expect(summary.placed).toBe(3);
    expect(summary.unplaced).toEqual([]);
    expect(updateFor(stopUpdate, 's2')).toMatchObject({
      assignedTechnicianId: expect.any(String),
      scheduledOn: expect.any(Date),
    });
  });

/**
 * A quarter built without a zone.
 *
 * The office works zones 1 to 4 and arranges zone 5 by hand. Until now that
 * meant building the quarter with it and deleting the visits afterwards, which
 * a rebuild undid. Measured on their own Q4: zone 5 is 34 of the 431 visits and
 * takes four days of the quarter to reach.
 */
describe('zones left out of a build', () => {
  it('holds back the excluded zone and routes the rest', async () => {
    const { service, stopUpdateMany } = build(
      [
        stop('s1', 1, 0, { zone: '1' }),
        stop('s2', 2, 1, { zone: '1' }),
        stop('s3', 3, 2, { zone: '5' }),
      ],
      { googleSeconds: fiveMinutes },
    );

    const summary = await service.route('org-1', 'plan-1', {
      excludedZones: ['5'],
      holidays: onlyTheFirstWorkingDay(),
    });

    expect(summary.placed).toBe(2);
    // Held back and said so, which is a different thing from a visit the
    // planner could not place.
    expect(stopUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['s3'] } },
        data: expect.objectContaining({ status: TbpStopStatus.BLOCKED, blockedCode: 'ZONE_EXCLUDED' }),
      }),
    );
  });

  /** "Zone 5" and "5" are the same zone; the data holds both spellings. */
  it('reads a zone however it is written', async () => {
    const { service } = build([stop('s1', 1, 0, { zone: 'Zone 5' })], {});

    const summary = await service.route('org-1', 'plan-1', {
      excludedZones: ['5'],
      holidays: onlyTheFirstWorkingDay(),
    });

    expect(summary.placed).toBe(0);
  });

  it('refuses a zone that is not a number, rather than quietly ignoring it', async () => {
    const { service } = build([stop('s1', 1)], {});

    await expect(service.route('org-1', 'plan-1', { excludedZones: ['north'] })).rejects.toMatchObject({
      code: 'INVALID_PLAN_SETTINGS',
    });
  });
});

  /**
   * The office (2026-09-20), on a quarter whose publish had failed: "I should
   * be able to rebuild it". A published stop is an inspection and a Jobber
   * visit, and routing only ever lays out PLANNED stops, so what a rebuild can
   * reach is exactly the visits nobody has been sent to.
   */
  it('routes a published quarter again, for the visits it has not created', async () => {
    const { service, dayDeleteMany } = build([stop('s1', 1)], { plan: { status: TbpPlanStatus.PUBLISHED } });

    await service.route('org-1', 'plan-1');

    expect(dayDeleteMany).toHaveBeenCalled();
  });

  it('refuses to route a quarter that is publishing or cancelled', async () => {
    const { service, dayDeleteMany } = build([stop('s1', 1)], { plan: { status: TbpPlanStatus.PUBLISHING } });

    await expect(service.route('org-1', 'plan-1')).rejects.toMatchObject({ code: 'PLAN_NOT_DRAFT' });
    expect(dayDeleteMany).not.toHaveBeenCalled();
  });

  /**
   * Google first, OSRM second, straight-line last — ordered by how much each
   * can honestly claim.
   */
  it('prefers Google, and records that the numbers are traffic-aware', async () => {
    const { service, dayCreate, osrm } = build([stop('s1', 1), stop('s2', 2, 1)], { googleSeconds: fiveMinutes });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.durationSource).toBe(DriveTimeSource.GOOGLE_TRAFFIC_AWARE);
    expect(day.totalDriveSeconds).toBe(300);
    expect(day.totalDriveMeters).toBe(3000);
    expect(osrm.durations).not.toHaveBeenCalled();
  });

  /**
   * Every day starts at the office (2026-10-22), whoever drives it: the matrix
   * holds the office and the day's stops, and the drive counted is between the
   * stops only -- the drive from the office is shown apart.
   */
  it('measures a day from the office, counting only the drive between its stops', async () => {
    const { service, google, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1), stop('s3', 3, 2)], {
      googleSeconds: fiveMinutes,
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const points = (google.matrix as jest.Mock).mock.calls[0][0] as Point[];
    expect(points).toHaveLength(4);
    expect(points[0]).toEqual(OFFICE);
    const day = dayCreate.mock.calls[0][0].data;
    expect(day.totalDriveSeconds).toBe(600);
    expect(day.homeDriveSeconds).toBe(300);
    expect(day.originKind).toBe(PlanOriginKind.OFFICE);
  });

  /**
   * The quarter is measured on real roads again, and without a Google account.
   *
   * The office was rebuilding Q4 against straight-line estimates, because the
   * Google billing had lapsed and the planner had nothing else to ask. Mapbox
   * is asked first now and needs no flag: it is free-flow road time, which is
   * what the office asked for, and it is reproducible -- a quarter rebuilt
   * twice comes back the same, where a traffic-aware one depends on which
   * afternoon it happened to be built.
   */
  it('measures on Mapbox roads, and says the numbers are free-flow', async () => {
    const { service, dayCreate, google } = build([stop('s1', 1), stop('s2', 2, 1)], {
      mapboxSeconds: (from, to) => (from === to ? 0 : 420),
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.durationSource).toBe(DriveTimeSource.MAPBOX_FREE_FLOW);
    expect(day.totalDriveSeconds).toBe(420);
    // The matrix carries distances as well, which OSRM's `/table` does not.
    expect(day.totalDriveMeters).not.toBeNull();
    // Asked first and answered, so the billable one was never troubled.
    expect(google.matrix as jest.Mock).not.toHaveBeenCalled();
  });

  it('falls back to OSRM, and says the numbers are free-flow', async () => {
    const { service, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1)], {
      // The office first, then the two stops.
      osrmDurations: [
        [0, 100, 150],
        [100, 0, 200],
        [150, 200, 0],
      ],
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.durationSource).toBe(DriveTimeSource.OSRM_FREE_FLOW);
    expect(day.totalDriveSeconds).toBe(200);
    // OSRM's /table is asked for durations only, so there is no distance to give.
    expect(day.totalDriveMeters).toBeNull();
  });

  /**
   * This asserted no duration at all, on the principle that a made-up one is
   * worse than an absent one. That was right while straight-line was an outage
   * path — and wrong once it became the ordinary one, because a day with no
   * drive time is a day the console cannot show, the capacity check cannot
   * weigh and the office cannot compare.
   *
   * What replaces it is not a guess: the estimate reads 7.5 minutes a leg
   * against Google's 7.8 on the office's own Q4 plan. And `durationSource`
   * still says HAVERSINE, so nothing downstream mistakes it for a road
   * measurement — that part of the old principle is the part worth keeping.
   */
  it('estimates a duration from the distance when nothing can route, and says so', async () => {
    const { service, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1)]);

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.durationSource).toBe(DriveTimeSource.HAVERSINE);
    expect(day.totalDriveSeconds).toBeGreaterThan(0);
    expect(day.totalDriveMeters).toBeGreaterThan(0);
    expect(summary.durationSource).toBe(DriveTimeSource.HAVERSINE);
  });

  /**
   * Re-routing has to be safe to run more than once, and a coordinator's own
   * choice of day or technician is a decision — not something an automation
   * gets to reverse on its next pass.
   */
  /**
   * The office (2026-09-20), on a quarter where 321 visits were already
   * inspections: the day card read "1 visit" and the map drew eleven. Routing
   * could not see a published visit at all, so it laid fresh ones over a day
   * that was already booked and then counted only the new ones.
   */
  it('leaves a published visit on its day, and does not lay new visits over it', async () => {
    const published: StopRow = {
      ...stop('s1', 1),
      scheduledOn: '2026-10-01',
      assignedTechnicianId: 'tech-1',
      inspectionId: 'insp-1',
    };
    const { service, stopUpdate, dayCreate } = build([published, stop('s2', 2, 1)], {
      technicians: [
        { technicianId: 'tech-1', isPlannable: true },
        { technicianId: 'tech-2', isPlannable: true, tbpZoneOrder: null },
      ],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-02') });

    expect(summary.unplaced).toEqual([]);
    // It keeps the day it was published on.
    expect(updateFor(stopUpdate, 's1')).toMatchObject({
      scheduledOn: new Date('2026-10-01T00:00:00.000Z'),
      assignedTechnicianId: 'tech-1',
    });
    // And its day is counted as the one visit it holds, not as empty.
    const its = dayCreate.mock.calls
      .map((call) => call[0].data)
      .find((day: { date: Date; technicianId: string }) => day.technicianId === 'tech-1' && day.date.toISOString().startsWith('2026-10-01'));
    expect(its).toMatchObject({ stopCount: 1 });
    // The other visit went somewhere else rather than on top of it.
    expect(updateFor(stopUpdate, 's2')!.scheduledOn).not.toEqual(new Date('2026-10-01T00:00:00.000Z'));
  });

  /**
   * A visit a coordinator placed by hand stays on the day and with the
   * technician they chose (the office, 2026-09-16) -- even a day the planner
   * would not use, with somebody off the crew -- and its day is counted there.
   */
  it('keeps a visit a coordinator placed on their day and technician, and counts its day there', async () => {
    const placed: StopRow = {
      ...stop('s1', 1),
      scheduledOn: '2026-10-02',
      assignedTechnicianId: 'tech-2',
      scheduleOverriddenAt: new Date('2026-09-16'),
      technicianOverriddenAt: new Date('2026-09-16'),
    };
    const { service, stopUpdate, dayCreate } = build([placed, stop('s2', 2, 1)], {
      technicians: [
        { technicianId: 'tech-1', isPlannable: true },
        { technicianId: 'tech-2', isPlannable: true, tbpZoneOrder: null },
      ],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01') });

    expect(summary.unplaced).toEqual([]);
    expect(updateFor(stopUpdate, 's1')).toMatchObject({
      scheduledOn: new Date('2026-10-02T00:00:00.000Z'),
      assignedTechnicianId: 'tech-2',
      positionInDay: 1,
    });
    expect(updateFor(stopUpdate, 's2')).toMatchObject({
      scheduledOn: new Date('2026-10-01T00:00:00.000Z'),
      assignedTechnicianId: 'tech-1',
    });
    const days = dayCreate.mock.calls.map((call) => call[0].data);
    expect(days).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ technicianId: 'tech-2', date: new Date('2026-10-02T00:00:00.000Z'), stopCount: 1 }),
        expect.objectContaining({ technicianId: 'tech-1', date: new Date('2026-10-01T00:00:00.000Z'), stopCount: 1 }),
      ]),
    );
  });

  /** A coordinator's own day is theirs to see, however long its drive. */
  it('keeps a coordinator’s own day whole, however long its drive', async () => {
    const byHand = (id: string, sequence: number, offset: number): StopRow => ({
      ...stop(id, sequence, offset),
      scheduledOn: '2026-10-01',
      assignedTechnicianId: 'tech-1',
      scheduleOverriddenAt: new Date('2026-09-16'),
      technicianOverriddenAt: new Date('2026-09-16'),
    });
    const { service, dayCreate } = build([byHand('a', 1, 0), byHand('b', 2, 30)], {
      googleSeconds: () => 3600,
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01') });

    expect(summary.unplaced).toEqual([]);
    expect(dayCreate.mock.calls[0][0].data).toMatchObject({ stopCount: 2, totalDriveSeconds: 3600 });
  });

  /** The office (2026-09-17): nine to twelve visits every day. */
  it('lays visits due the same fortnight out as one full day, not one a day', async () => {
    const stops = Array.from({ length: 10 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.1));
    const { service, dayCreate } = build(stops, { googleSeconds: fiveMinutes });

    const summary = await service.route('org-1', 'plan-1', {
      holidays: onlyOn('2026-10-01', '2026-10-02', '2026-10-06', '2026-10-07', '2026-10-08'),
    });

    expect(summary.placed).toBe(10);
    expect(dayCreate).toHaveBeenCalledTimes(1);
    expect(dayCreate.mock.calls[0][0].data).toMatchObject({ stopCount: 10, totalDriveSeconds: 9 * 300 });
  });

  it('counts a visit at the length a coordinator set, and leaves it when lengths are reset by kind', async () => {
    const longer: StopRow = { ...stop('s1', 1), onSiteMinutes: 90, onSiteMinutesOverriddenAt: new Date('2026-09-16') };
    const { service, dayCreate, stopUpdateMany } = build([longer]);

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01') });

    expect(dayCreate.mock.calls[0][0].data.onSiteMinutes).toBe(90);
    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { planId: 'plan-1', organizationId: 'org-1', inspectionType: InspectionType.OCCUPIED, onSiteMinutesOverriddenAt: null },
      data: { onSiteMinutes: 30 },
    });
  });

  /**
   * Cleared before writing, so a re-route never leaves a day from the previous
   * run beside the new ones -- and a stop this run cannot place does not keep
   * the day the last run gave it, which publish would book.
   */
  it('clears the previous forecast, and every stop’s old day, before writing a new one', async () => {
    const { service, dayDeleteMany, stopUpdateMany } = build([stop('s1', 1)]);

    await service.route('org-1', 'plan-1');

    expect(dayDeleteMany).toHaveBeenCalledWith({ where: { planId: 'plan-1' } });
    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { planId: 'plan-1', organizationId: 'org-1', status: TbpStopStatus.PLANNED, scheduleOverriddenAt: null },
      data: { scheduledOn: null },
    });
  });

  it('puts back to planning the stops a previous run could not place, and the ones a publish could not create', async () => {
    const { service, stopUpdateMany } = build([stop('s1', 1)]);

    await service.route('org-1', 'plan-1');

    // A visit a publish refused -- no approved areas, no unit -- is laid out again.
    expect(stopUpdateMany.mock.calls[0][0]).toEqual({
      where: { planId: 'plan-1', organizationId: 'org-1', status: TbpStopStatus.FAILED, inspectionId: null },
      data: { status: TbpStopStatus.PLANNED, blockedCode: null, blockedMessage: null },
    });
    expect(stopUpdateMany.mock.calls[1][0]).toEqual({
      where: {
        planId: 'plan-1',
        organizationId: 'org-1',
        status: TbpStopStatus.BLOCKED,
        blockedCode: { in: ['NO_COORDINATES', 'NOT_PLACED'] },
      },
      data: { status: TbpStopStatus.PLANNED, blockedCode: null, blockedMessage: null },
    });
  });

  it('places nothing when nobody is qualified, and blocks the stop with the reason', async () => {
    const { service, stopUpdateMany } = build([stop('s1', 1)], { qualified: [] });

    const summary = await service.route('org-1', 'plan-1');

    expect(summary.placed).toBe(0);
    expect(summary.unplaced).toEqual([{ stopId: 's1', reason: 'NO_QUALIFIED_TECHNICIAN' }]);
    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] }, planId: 'plan-1' },
      data: expect.objectContaining({ status: TbpStopStatus.BLOCKED, blockedCode: 'NOT_PLACED' }),
    });
  });
});

/**
 * The office (2026-09-17): move-outs are Moses's, and "we should be doing TBPs
 * around those". On a day he has one, his visits are the ones nearest it -- and
 * (2026-09-18) three fewer for each move-out or move-in the day has.
 */
describe('days built around move-outs and move-ins', () => {
  const CREW = [
    { technicianId: 'moses', isPlannable: true, tbpZoneOrder: 1, handlesMoveOuts: true },
    { technicianId: 'kevin', isPlannable: true, tbpZoneOrder: 2 },
  ];
  /** Moses's zone near the office, and Kevin's some twenty kilometres north, where the move-out is. */
  const stops = [
    ...Array.from({ length: 9 }, (_, index) => stop(`near-${index + 1}`, index + 1, index * 0.01, { zone: '1' })),
    ...Array.from({ length: 12 }, (_, index) => stop(`north-${index + 1}`, 10 + index, 20 + index * 0.01, { zone: '2' })),
  ];

  it('gives the move-out’s day to whoever it is assigned to, with the visits nearest it', async () => {
    const { service, stopUpdate, anchorCreate, dayCreate, inspectionFindMany } = build(stops, {
      technicians: CREW,
      booked: [{ id: 'move-out-1', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'moses' }],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(inspectionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          inspectionType: { in: [InspectionType.MOVE_OUT, InspectionType.MOVE_IN] },
          status: { not: 'CANCELLED' },
        }),
      }),
    );
    expect(summary.anchored).toBe(1);
    expect(anchorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        inspectionId: 'move-out-1',
        technicianId: 'moses',
        date: new Date('2026-10-01T00:00:00.000Z'),
        onSiteMinutes: 60,
        positionInDay: expect.any(Number),
      }),
    });
    // Kevin's zone that day, because that is where the move-out is.
    const mosesOnTheFirst = stops.filter((row) => {
      const update = updateFor(stopUpdate, row.id);
      return update?.assignedTechnicianId === 'moses' && (update.scheduledOn as Date).toISOString().startsWith('2026-10-01');
    });
    // Six to nine besides the move-out: three fewer than a day without one.
    expect(mosesOnTheFirst.length).toBeGreaterThanOrEqual(6);
    expect(mosesOnTheFirst.length).toBeLessThanOrEqual(9);
    expect(mosesOnTheFirst.every((row) => row.id.startsWith('north'))).toBe(true);
    const day = dayCreate.mock.calls.map((call) => call[0].data).find((data) => data.technicianId === 'moses' && data.date.toISOString().startsWith('2026-10-01'));
    // The visits, and the move-out's hour on top of their time on site.
    expect(day).toMatchObject({ stopCount: mosesOnTheFirst.length, onSiteMinutes: mosesOnTheFirst.length * 30 + 60 });
  });

  /**
   * Production (2026-10-01): of 48 weekday move-outs in Q3 and Q4 2026, 14 were
   * the crew's. Most were Beatriz's and Amy's, off the crew -- and the one
   * technician marked as handling move-outs had his days trimmed for all of them.
   */
  it('builds nobody’s day around a move-out assigned to somebody off the crew, or to nobody', async () => {
    const { service, anchorCreate } = build(stops, {
      technicians: CREW,
      booked: [
        { id: 'beatriz-move-out', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'beatriz' },
        { id: 'nobodys-move-out', scheduledAt: '2026-10-01', latitude: 29.96 },
      ],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(anchorCreate).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ anchored: 0, anchorsSkipped: [] });
  });

  it('builds the day of whoever the move-out is assigned to, not of the one marked as handling them', async () => {
    const { service, anchorCreate } = build(stops, {
      technicians: CREW,
      booked: [{ id: 'kevins-move-out', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'kevin' }],
    });

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(anchorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ inspectionId: 'kevins-move-out', technicianId: 'kevin' }),
    });
  });

  /**
   * A quarter sent out to nobody has day groups, not people: nobody can say
   * whose day a move-out is until the office hands the days out in Jobber.
   */
  it('builds no day around a move-out on a quarter sent out unassigned', async () => {
    const { service, anchorCreate } = build(stops, {
      technicians: CREW,
      booked: [{ id: 'move-out-1', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'moses' }],
    });

    const summary = await service.route('org-1', 'plan-1', {
      holidays: onlyOn('2026-10-01', '2026-10-02'),
      jobberUnassigned: true,
      technicianIds: [],
    });

    expect(anchorCreate).not.toHaveBeenCalled();
    expect(summary.anchored).toBe(0);
  });

  it('builds a crew member’s day around a move-in booked for them, not one booked for somebody off the crew', async () => {
    const { service, anchorCreate } = build(stops, {
      technicians: CREW,
      booked: [
        { id: 'kevins-move-in', kind: 'MOVE_IN', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'kevin' },
        // Amy takes the move-ins and has no benefit-package days: not the plan's.
        { id: 'amys-move-in', kind: 'MOVE_IN', scheduledAt: '2026-10-01', latitude: 29.96, assignedTo: 'amy' },
      ],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(summary.anchored).toBe(1);
    expect(anchorCreate).toHaveBeenCalledTimes(1);
    expect(anchorCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ inspectionId: 'kevins-move-in', technicianId: 'kevin', onSiteMinutes: 60 }),
    });
  });

  it('says which move-outs no day could be built around, and why', async () => {
    const { service, anchorCreate } = build(stops, {
      technicians: CREW,
      booked: [
        { id: 'no-location', scheduledAt: '2026-10-01', latitude: null, assignedTo: 'moses' },
        // A Monday from the second week, kept for rescheduled visits.
        { id: 'kept-free-monday', scheduledAt: '2026-10-05', latitude: 29.96, assignedTo: 'moses' },
      ],
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(anchorCreate).not.toHaveBeenCalled();
    expect(summary.anchorsSkipped).toEqual([
      { inspectionId: 'no-location', reason: 'NO_LOCATION' },
      { inspectionId: 'kept-free-monday', reason: 'NOT_A_PLANNED_DAY' },
    ]);
  });

  it('clears the move-outs of the last layout before recording this one’s', async () => {
    const { service, anchorDeleteMany } = build(stops, { technicians: CREW });

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(anchorDeleteMany).toHaveBeenCalledWith({ where: { planId: 'plan-1' } });
  });
});

/**
 * The office (2026-09-20): "if a technician can finish the visits as early as
 * possible that's good, if they can finish it in a month then that's good, we
 * don't realy need to fill out all the month on each quarter". Until then each
 * visit was held to the month of the quarter it had last quarter (2026-09-18),
 * which spread eighteen visits over three months.
 */
describe('the quarter finished as early as the crew can', () => {
  it('fills the first planned days and leaves the rest of the quarter empty', async () => {
    const stops = [
      ...Array.from({ length: 9 }, (_, index) => stop(`july-${index + 1}`, index + 1, index * 0.01, { previousVisitOn: '2026-07-14' })),
      ...Array.from({ length: 9 }, (_, index) => stop(`sept-${index + 1}`, 10 + index, index * 0.01, { previousVisitOn: '2026-09-02' })),
    ];
    const { service, stopUpdate } = build(stops);

    const summary = await service.route('org-1', 'plan-1', {});

    expect(summary.unplaced).toEqual([]);
    const dayOf = (id: string) => (updateFor(stopUpdate, id)!.scheduledOn as Date).toISOString().slice(0, 10);
    expect(new Set(stops.map((row) => dayOf(row.id)))).toEqual(new Set(['2026-10-01', '2026-10-02']));
  });
});

describe('the office’s limits on a planned day', () => {
  it('keeps the settings it was routed with on the plan', async () => {
    const { service, planUpdate } = build([stop('s1', 1)]);

    const summary = await service.route('org-1', 'plan-1', { hvacVisitMinutes: 60, holidays: ['2026-11-26'] });

    expect(planUpdate.mock.calls[0][0]).toEqual({
      where: { id: 'plan-1' },
      data: {
        occupiedVisitMinutes: 30,
        hvacVisitMinutes: 60,
        maxOnSiteMinutes: 360,
        maxDriveMinutes: 90,
        minStopsPerDay: 9,
        maxStopsPerDay: 12,
        maxLegMinutes: 20,
        holidays: ['2026-11-26'],
        excludedZones: [],
        startsOn: null,
        crewTechnicianIds: [],
        // Written back on every route, so the plan's answer survives a re-layout
        // that does not mention it.
        jobberUnassigned: false,
        // The planner's own grouping, as every plan before group templates had.
        groupTemplateId: null,
        groupTemplateRevision: null,
        groupDates: [],
      },
    });
    expect(summary.settings.hvacVisitMinutes).toBe(60);
    expect(summary.template).toBeNull();
  });

  it('counts each visit by its own length on the day', async () => {
    const { service, dayCreate } = build(
      [stop('s1', 1), stop('s2', 2, 1, { inspectionType: InspectionType.HVAC })],
      { googleSeconds: fiveMinutes },
    );

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(dayCreate.mock.calls[0][0].data).toMatchObject({ onSiteMinutes: 75, hvacStopCount: 1, stopCount: 2 });
  });

  /**
   * The days are laid out on an estimate and then measured. Google says s3 is a
   * hundred minutes from the rest, where the estimate put it a few: the day keeps
   * it, and shows the drive for the office to see, rather than leave it for a
   * day of its own or for a person.
   */
  it('keeps a day whole however long Google measures its drive', async () => {
    const outlier = stop('s3', 3, 2);
    const slow = (from: Point, to: Point) =>
      from.latitude === outlier.latitude || to.latitude === outlier.latitude ? 6000 : 300;
    const { service, stopUpdate, stopUpdateMany, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1), outlier, stop('s4', 4, 3)], {
      googleSeconds: slow,
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(summary.unplaced).toEqual([]);
    const dayOf = (id: string) => (updateFor(stopUpdate, id)?.scheduledOn as Date).toISOString().slice(0, 10);
    expect(['s2', 's3', 's4'].map(dayOf)).toEqual([dayOf('s1'), dayOf('s1'), dayOf('s1')]);
    expect(dayCreate).toHaveBeenCalledTimes(1);
    expect(dayCreate.mock.calls[0][0].data.totalDriveSeconds).toBeGreaterThan(90 * 60);
    expect(stopUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ blockedCode: 'NOT_PLACED' }) }),
    );
  });

  it('refuses settings nobody meant', async () => {
    const { service } = build([stop('s1', 1)]);

    await expect(service.route('org-1', 'plan-1', { maxDriveMinutes: 900 })).rejects.toMatchObject({
      code: 'INVALID_PLAN_SETTINGS',
    });
    await expect(service.route('org-1', 'plan-1', { maxLegMinutes: 2 })).rejects.toMatchObject({
      code: 'INVALID_PLAN_SETTINGS',
    });
    expect(() => routingSettings(SETTINGS, { holidays: ['next tuesday'] }, Q4)).toThrow('YYYY-MM-DD');
    expect(() => routingSettings(SETTINGS, { minStopsPerDay: 13 }, Q4)).toThrow('minStopsPerDay must not be more than maxStopsPerDay');
    expect(() => routingSettings(SETTINGS, { maxStopsPerDay: 25 }, Q4)).toThrow('maxStopsPerDay must be a whole number from 1 to 24');
  });
});

describe('who a planned day goes to', () => {
  /**
   * `isPlannable` is a coordinator saying "not this quarter" — long leave, a
   * supervisor who only covers. Distinct from deactivating the account, which
   * would also take away their handset.
   */
  it('leaves out a technician marked unplannable', async () => {
    const { service, stopUpdate } = build([stop('s1', 1), stop('s2', 2, 1)], {
      technicians: [
        { technicianId: 'tech-away', isPlannable: false },
        { technicianId: 'tech-here', isPlannable: true },
      ],
      qualified: ['tech-away', 'tech-here'],
    });

    await service.route('org-1', 'plan-1');

    const assigned = stopUpdate.mock.calls.map((call) => call[0].data.assignedTechnicianId);
    expect(assigned).not.toContain('tech-away');
    expect(assigned).toContain('tech-here');
  });

  /** Office staff who test the app carry the technician role; a plan books real visits. */
  it('leaves out a technician with no planning profile', async () => {
    const { service, stopUpdate } = build([stop('s1', 1)], {
      technicians: [{ technicianId: 'tech-profiled', isPlannable: true }],
      qualified: ['office-tester', 'tech-profiled'],
    });

    await service.route('org-1', 'plan-1');

    expect(updateFor(stopUpdate, 's1')?.assignedTechnicianId).toBe('tech-profiled');
  });

  it('sends an HVAC visit only to a technician qualified for HVAC', async () => {
    const { service, stopUpdate } = build([stop('s1', 1, 0, { inspectionType: InspectionType.HVAC })], {
      technicians: [
        { technicianId: 'tech-1', isPlannable: true },
        { technicianId: 'tech-hvac', isPlannable: true },
      ],
      qualifiedFor: { HVAC: ['tech-hvac'], OCCUPIED: ['tech-1', 'tech-hvac'] },
    });

    await service.route('org-1', 'plan-1');

    expect(updateFor(stopUpdate, 's1')?.assignedTechnicianId).toBe('tech-hvac');
  });

  /** The office's crew (2026-09-16) takes the visits; a plannable technician off the crew is not sent. */
  it('leaves out a technician who is not on the benefit-package crew', async () => {
    const { service, stopUpdate } = build([stop('s1', 1), stop('s2', 2, 1)], {
      technicians: [
        { technicianId: 'tech-amy', isPlannable: true, tbpZoneOrder: null },
        { technicianId: 'tech-moses', isPlannable: true, tbpZoneOrder: 1 },
      ],
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const assigned = stopUpdate.mock.calls.map((call) => call[0].data.assignedTechnicianId);
    expect(assigned).not.toContain('tech-amy');
    expect(assigned).toContain('tech-moses');
  });

  it('blocks every visit when nobody is on the crew, saying to choose who goes out', async () => {
    const { service, stopUpdateMany } = build([stop('s1', 1)], {
      technicians: [{ technicianId: 'tech-1', isPlannable: true, tbpZoneOrder: null }],
    });

    const summary = await service.route('org-1', 'plan-1');

    expect(summary.unplaced).toEqual([{ stopId: 's1', reason: 'NO_QUALIFIED_TECHNICIAN' }]);
    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] }, planId: 'plan-1' },
      data: expect.objectContaining({ blockedMessage: expect.stringContaining('Choose who goes out when you rebuild') }),
    });
  });

  /** Between routes from the office that drive the same, the day starts at the property nearer the office. */
  it('starts the day at the end nearer the office', async () => {
    // Laid out the far one first; the same drive the other way starts beside the office.
    const beside = { latitude: OFFICE.latitude, longitude: OFFICE.longitude + 0.002 };
    const { service, stopUpdate } = build([stop('far', 1, 0), stop('beside', 2, 3, beside)], {
      googleSeconds: fiveMinutes,
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(updateFor(stopUpdate, 'beside')?.positionInDay).toBe(1);
    expect(updateFor(stopUpdate, 'far')?.positionInDay).toBe(2);
  });
});

/**
 * The office (2026-09-19): "before generating ... it should ask for the
 * technicians ... with check box we can select who", and "schedule 15 days
 * before the start of quarter ... for the q4 we can start as early as september".
 */
describe('the crew and the start chosen for a plan', () => {
  const PEOPLE = [
    { technicianId: 'moses', isPlannable: true, tbpZoneOrder: 1 },
    { technicianId: 'kevin', isPlannable: true, tbpZoneOrder: 2 },
    { technicianId: 'emanuel', isPlannable: true, tbpZoneOrder: 3 },
    { technicianId: 'amy', isPlannable: true, tbpZoneOrder: null },
    { technicianId: 'gone', isPlannable: true, tbpZoneOrder: null, isActive: false },
  ];
  const twentySeven = () => Array.from({ length: 27 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.01));
  const assignedTo = (dayCreate: jest.Mock) => [...new Set(dayCreate.mock.calls.map((call) => call[0].data.technicianId as string))].sort();

  it('sends out only the technicians chosen, whoever is on the crew', async () => {
    const { service, dayCreate, planUpdate } = build(twentySeven(), { technicians: PEOPLE });

    const summary = await service.route('org-1', 'plan-1', { technicianIds: ['amy', 'kevin'] });

    expect(assignedTo(dayCreate)).toEqual(['amy', 'kevin']);
    expect(summary.unplaced).toEqual([]);
    // Kept on the plan, so the next rebuild starts from the same choice.
    expect(planUpdate.mock.calls[0][0].data.crewTechnicianIds).toEqual(['amy', 'kevin']);
  });

  it('sends the crew on the planning profiles when nobody was chosen', async () => {
    const { service, dayCreate } = build(twentySeven(), { technicians: PEOPLE });

    await service.route('org-1', 'plan-1');

    expect(assignedTo(dayCreate)).toEqual(['emanuel', 'kevin', 'moses']);
  });

  it('keeps the plan’s chosen crew on a rebuild that does not say', async () => {
    const { service, dayCreate } = build(twentySeven(), { technicians: PEOPLE, plan: { crewTechnicianIds: ['moses'] } });

    await service.route('org-1', 'plan-1');

    expect(assignedTo(dayCreate)).toEqual(['moses']);
  });

  it('refuses a technician who is not an active one, before anything is written', async () => {
    const { service, planUpdate, dayCreate } = build(twentySeven(), { technicians: PEOPLE });

    await expect(service.route('org-1', 'plan-1', { technicianIds: ['kevin', 'gone'] })).rejects.toMatchObject({
      code: 'NOT_A_TECHNICIAN',
    });
    expect(planUpdate).not.toHaveBeenCalled();
    expect(dayCreate).not.toHaveBeenCalled();
  });

  it('starts the plan on a day of its own before the quarter, with the first month’s visits', async () => {
    const stops = Array.from({ length: 9 }, (_, index) => stop(`july${index + 1}`, index + 1, index * 0.01, { previousVisitOn: '2026-07-08' }));
    const { service, stopUpdate, planUpdate } = build(stops, { technicians: PEOPLE.slice(0, 1) });

    await service.route('org-1', 'plan-1', { startsOn: '2026-09-21' });

    expect(new Set(stops.map((row) => (updateFor(stopUpdate, row.id)!.scheduledOn as Date).toISOString().slice(0, 10)))).toEqual(
      new Set(['2026-09-21']),
    );
    expect(planUpdate.mock.calls[0][0].data.startsOn).toEqual(new Date('2026-09-21T00:00:00.000Z'));
  });

  it('builds a plan started early around the move-outs on its days', async () => {
    const { service, inspectionFindMany } = build([stop('s1', 1)], {
      technicians: [{ technicianId: 'moses', isPlannable: true, handlesMoveOuts: true }],
    });

    await service.route('org-1', 'plan-1', { startsOn: '2026-09-21' });

    expect(inspectionFindMany.mock.calls[0][0].where.scheduledAt).toEqual({
      gte: new Date('2026-09-21T00:00:00.000Z'),
      lt: new Date('2027-01-01T00:00:00.000Z'),
    });
  });

  /** The office, 2026-12-19: "we should have a full control to the date". Fifteen days either side until then. */
  it('starts on whatever day the office names, weeks into the quarter', async () => {
    const { service, stopUpdate, planUpdate } = build([stop('s1', 1)]);

    await service.route('org-1', 'plan-1', { startsOn: '2026-11-18' });

    expect(updateFor(stopUpdate, 's1')!.scheduledOn).toEqual(new Date('2026-11-18T00:00:00.000Z'));
    expect(planUpdate.mock.calls[0][0].data.startsOn).toEqual(new Date('2026-11-18T00:00:00.000Z'));
    expect(routingSettings(SETTINGS, { startsOn: '2026-07-01' }, Q4).startsOn).toBe('2026-07-01');
    expect(routingSettings(SETTINGS, { startsOn: '2026-12-31' }, Q4).startsOn).toBe('2026-12-31');
    expect(routingSettings(SETTINGS, { startsOn: '2026-10-01' }, Q4).startsOn).toBeNull();
  });

  it('refuses a start before the quarter before it, or after its own last day', async () => {
    const { service, planUpdate } = build([stop('s1', 1)]);

    await expect(service.route('org-1', 'plan-1', { startsOn: '2026-06-30' })).rejects.toMatchObject({ code: 'INVALID_PLAN_START' });
    await expect(service.route('org-1', 'plan-1', { startsOn: '2027-01-01' })).rejects.toMatchObject({ code: 'INVALID_PLAN_START' });
    expect(planUpdate).not.toHaveBeenCalled();
  });

  /** A day before the plan's first is no day of the plan: left pinned there, the visit would be published on it. */
  it('lays out again a visit placed by hand on a day before the new start, and no other', async () => {
    const placed = (id: string, sequence: number, scheduledOn: string, inspectionId?: string): StopRow => ({
      ...stop(id, sequence),
      scheduledOn,
      assignedTechnicianId: 'moses',
      scheduleOverriddenAt: new Date('2026-09-16'),
      technicianOverriddenAt: new Date('2026-09-16'),
      ...(inspectionId ? { inspectionId } : {}),
    });
    const { service, stopUpdate, stopUpdateMany } = build(
      [placed('before', 1, '2026-10-06'), placed('after', 2, '2026-10-15'), placed('booked', 3, '2026-10-07', 'inspection-1')],
      { technicians: PEOPLE.slice(0, 1) },
    );

    await service.route('org-1', 'plan-1', { startsOn: '2026-10-13' });

    expect((updateFor(stopUpdate, 'before')!.scheduledOn as Date).toISOString().slice(0, 10) >= '2026-10-13').toBe(true);
    expect(updateFor(stopUpdate, 'after')!.scheduledOn).toEqual(new Date('2026-10-15T00:00:00.000Z'));
    expect(updateFor(stopUpdate, 'booked')!.scheduledOn).toEqual(new Date('2026-10-07T00:00:00.000Z'));
    // No longer a person's choice, so the next rebuild is free to move it too.
    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['before'] }, planId: 'plan-1', organizationId: 'org-1', inspectionId: null },
      data: { scheduleOverriddenAt: null, technicianOverriddenAt: null },
    });
  });

  it('never lays a day out before today', async () => {
    const { service, dayCreate } = build(twentySeven(), { technicians: PEOPLE.slice(0, 1) });

    await service.route('org-1', 'plan-1', {}, { today: '2026-10-07' });

    const dates = dayCreate.mock.calls.map((call) => (call[0].data.date as Date).toISOString().slice(0, 10));
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every((date) => date >= '2026-10-07')).toBe(true);
  });
});

/**
 * The office (2026-09-19): "I don't want to see a grouping that from one
 * property to other property that will get more than 20mins of drive time."
 */
describe('no drive over twenty minutes between two properties', () => {
  // The office by name: it rounds to the latitude of C.
  const place = (point: Point) => (point.latitude === OFFICE.latitude ? 'office' : point.latitude.toFixed(2));
  // A beside the office. A to B is quick, B to C twenty-two minutes and A to C nineteen:
  // the shortest way, A-B-C, has the long drive, and B-A-C does not. C is a little
  // further from the office than B, so C-A-B is not as short as B-A-C.
  const table: Record<string, number> = {
    'office>29.76': 60, 'office>29.77': 1500, 'office>29.78': 1600,
    '29.76>29.77': 100, '29.77>29.76': 100,
    '29.77>29.78': 1320, '29.78>29.77': 1320,
    '29.76>29.78': 1140, '29.78>29.76': 1140,
  };
  const google = (from: Point, to: Point) => table[`${place(from)}>${place(to)}`] ?? 3600;
  const order = (stopUpdate: jest.Mock) =>
    ['A', 'B', 'C'].sort((left, right) => (updateFor(stopUpdate, left)!.positionInDay as number) - (updateFor(stopUpdate, right)!.positionInDay as number));

  it('orders a day the way round that keeps every drive between properties within the limit', async () => {
    const { service, stopUpdate } = build([stop('A', 1, 0), stop('B', 2, 1), stop('C', 3, 2)], {
      googleSeconds: google,
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(order(stopUpdate)).toEqual(['B', 'A', 'C']);
    expect(updateFor(stopUpdate, 'C')!.driveSecondsForecast).toBe(1140);
  });

  it('drives the shortest way when the plan allows longer drives', async () => {
    const { service, stopUpdate } = build([stop('A', 1, 0), stop('B', 2, 1), stop('C', 3, 2)], {
      googleSeconds: google,
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay(), maxLegMinutes: 30 });

    expect(order(stopUpdate)).toEqual(['A', 'B', 'C']);
  });
});

/**
 * The office's rules: Moses, Kevin and Emanuel each have one zone a day and all
 * move one zone on each planned day (2026-10-03; a zone a week from 2026-09-16);
 * Mondays from the quarter's second week are kept for rescheduled visits.
 */
describe('zones, days and Mondays', () => {
  const CREW = [
    { technicianId: 'moses', isPlannable: true, tbpZoneOrder: 1 },
    { technicianId: 'kevin', isPlannable: true, tbpZoneOrder: 2 },
    { technicianId: 'emanuel', isPlannable: true, tbpZoneOrder: 3 },
  ];

  /** Eighteen visits a zone are two days of nine, so each zone has a day on both days. */
  const twoZones = () => {
    const zone = (name: string, offset: number) =>
      Array.from({ length: 18 }, (_, index) => stop(`z${name}-${index + 1}`, 0, offset + index * 0.01, { zone: name }));
    return [...zone('1', 0), ...zone('2', 5)].map((row, index) => ({ ...row, sequence: index + 1 }));
  };
  const ownersOf = (stops: ReturnType<typeof twoZones>, stopUpdate: jest.Mock) =>
    [
      ...new Set(
        stops.map((row) => {
          const update = updateFor(stopUpdate, row.id);
          return `zone ${row.zone} on ${(update?.scheduledOn as Date).toISOString().slice(0, 10)}: ${String(update?.assignedTechnicianId)}`;
        }),
      ),
    ].sort();

  it('starts each crew member in their zone for the day, and moves everyone one zone on each planned day', async () => {
    // Friday 2 October is the planned day after Thursday 1 October.
    const stops = twoZones();
    const { service, stopUpdate } = build(stops, { technicians: CREW.slice(0, 2) });

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    // Two zones and two people: the first day Moses has 1 and Kevin 2, and the
    // day after the other way round.
    expect(ownersOf(stops, stopUpdate)).toEqual([
      'zone 1 on 2026-10-01: moses',
      'zone 1 on 2026-10-02: kevin',
      'zone 2 on 2026-10-01: kevin',
      'zone 2 on 2026-10-02: moses',
    ]);
  });

  it('counts the turns from the quarter’s first planned day when it is rebuilt part way through', async () => {
    // Today, Friday 2 October, is the quarter's second planned day: its turn is
    // the second, as on the day it was first built, and not the first again.
    // Tuesday 6 October is the next planned day: Monday the 5th is kept.
    const stops = twoZones();
    const { service, stopUpdate } = build(stops, { technicians: CREW.slice(0, 2) });

    await service.route(
      'org-1',
      'plan-1',
      { holidays: onlyOn('2026-10-01', '2026-10-02', '2026-10-06') },
      { today: '2026-10-02' },
    );

    expect(ownersOf(stops, stopUpdate)).toEqual([
      'zone 1 on 2026-10-02: kevin',
      'zone 1 on 2026-10-06: moses',
      'zone 2 on 2026-10-02: moses',
      'zone 2 on 2026-10-06: kevin',
    ]);
  });

  /** The office (2026-09-18): "all 3 should have schedules per day". */
  it('gives the whole crew a day on each planned day, not only whoever has a zone that week', async () => {
    // One zone and three people: two of them have no zone of their own.
    const stops = Array.from({ length: 36 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.01));
    const { service, dayCreate } = build(stops, { technicians: CREW });

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    const firstDay = dayCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data) => (data.date as Date).toISOString().startsWith('2026-10-01'));
    expect(firstDay.map((data) => data.technicianId).sort()).toEqual(['emanuel', 'kevin', 'moses']);
    // Twelve each: the properties are on top of each other, and six hours of half-hour visits is twelve.
    expect(firstDay.map((data) => data.stopCount)).toEqual([12, 12, 12]);
  });

  it('plans no visit on a Monday from the second week on', async () => {
    const stops = Array.from({ length: 40 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.001));
    const { service, dayCreate } = build(stops, { technicians: CREW });

    await service.route('org-1', 'plan-1');

    const dates = dayCreate.mock.calls.map((call) => (call[0].data.date as Date).toISOString().slice(0, 10));
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.filter((date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 1)).toEqual([]);
  });

  it('puts a visit with no zone in the zone nearest it', async () => {
    const { service, stopUpdate } = build(
      [
        stop('south', 1, 0, { zone: '1' }),
        stop('north', 2, 20, { zone: '2' }),
        stop('unzoned', 3, 19.5, { zone: 'Not Set' }),
      ],
      { technicians: CREW },
    );

    await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01') });

    expect(updateFor(stopUpdate, 'unzoned')?.assignedTechnicianId).toBe('kevin');
  });

  it('tells the console the crew and the zones it goes round', async () => {
    const { service } = build(
      [stop('a', 1, 0, { zone: '1' }), stop('b', 2, 5, { zone: 'Zone 2' }), stop('c', 3, 180, { zone: '5' })],
      { technicians: CREW },
    );

    const rotation = await service.rotation('org-1', 'plan-1');

    expect(rotation.crew.map((member) => member.displayName)).toEqual(['Name of moses', 'Name of kevin', 'Name of emanuel']);
    expect(rotation.zones).toEqual(['1', '2']);
    expect(rotation.outOfReach).toEqual(['5']);
    // Which zone a day is in is the day's own: the zones turn daily, so a week has none.
    expect(rotation).not.toHaveProperty('weeks');
  });

  /** Zone 5 is some 200 km from the office (2026-09-18): "a 3-day trip for one person". */
  it('lays a zone too far for a day’s drive out as a trip for the first of the crew free for it', async () => {
    // Fourteen visits: two days of the trip.
    const far = Array.from({ length: 14 }, (_, index) => stop(`far-${index + 1}`, 10 + index, 180 + index * 0.01, { zone: '5' }));
    const { service, stopUpdate, dayCreate } = build([stop('near', 1, 1, { zone: '1' }), ...far], {
      technicians: CREW,
      googleSeconds: fiveMinutes,
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-01', '2026-10-02') });

    expect(summary.unplaced).toEqual([]);
    // Everybody sets out from the office, so the crew's order decides: Moses goes, on the two days in a row.
    const trip = far.map((row) => {
      const update = updateFor(stopUpdate, row.id);
      return `${(update?.scheduledOn as Date).toISOString().slice(0, 10)} ${String(update?.assignedTechnicianId)}`;
    });
    expect([...new Set(trip)].sort()).toEqual(['2026-10-01 moses', '2026-10-02 moses']);
    // Driven down from the office the first day; the second starts where the trip is.
    const mosesDays = dayCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data) => data.technicianId === 'moses')
      .sort((left, right) => (left.date as Date).getTime() - (right.date as Date).getTime());
    expect(mosesDays.map((data) => data.originKind)).toEqual([PlanOriginKind.OFFICE, PlanOriginKind.FIRST_STOP]);
    expect(updateFor(stopUpdate, 'near')?.assignedTechnicianId).not.toBe('moses');
  });
});

/**
 * The office's rules (2026-09-17): a day starts at the office (2026-10-22; it
 * was the technician's home), in the order that drives least in all. The drive
 * between the properties is shown apart from the drive from the office, and
 * neither is capped.
 */
describe('a day routed from the office', () => {
  /**
   * Drives by place, as Google would give them -- one-way roads and all, so a
   * drive and its return need not take the same time. Places are told apart by
   * latitude, the stops `stop()` puts at 29.76 upward, and the office by name:
   * it rounds to the latitude of a stop.
   */
  const drives = (table: Record<string, number>) => (from: Point, to: Point) => {
    const place = (point: Point) => (point.latitude === OFFICE.latitude ? 'office' : point.latitude.toFixed(2));
    return table[`${place(from)}>${place(to)}`] ?? 3600;
  };

  it('routes the day from the office even when the shortest path between the properties starts at the far end', async () => {
    // P is beside the office and R far from it. Between the three, R-Q-P is the
    // shortest path (10 min) and P-Q-R the slower way (20 min), so a day
    // measured from its first job alone started at R -- a 40-minute drive
    // from the office to begin a day that could start at P, one minute away.
    const { service, stopUpdate, dayCreate } = build([stop('P', 1, 0), stop('Q', 2, 1), stop('R', 3, 2)], {
      googleSeconds: drives({
        'office>29.76': 60, 'office>29.77': 1200, 'office>29.78': 2400,
        '29.76>29.77': 600, '29.77>29.78': 600, '29.76>29.78': 1200,
        '29.78>29.77': 300, '29.77>29.76': 300, '29.78>29.76': 600,
      }),
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(['P', 'Q', 'R'].map((id) => updateFor(stopUpdate, id)?.positionInDay)).toEqual([1, 2, 3]);
    const day = dayCreate.mock.calls[0][0].data;
    expect(day.originKind).toBe(PlanOriginKind.OFFICE);
    expect(day.homeDriveSeconds).toBe(60);
    // Between the properties, shown apart from the drive from the office.
    expect(day.totalDriveSeconds).toBe(1200);
  });

  it('shows the drive between the properties apart from the drive from the office', async () => {
    // X is a minute from the office and Y 30 minutes beyond it: 31 in all, 30 of them
    // between the two properties.
    const { service, stopUpdate, dayCreate } = build([stop('X', 1, 0), stop('Y', 2, 1)], {
      googleSeconds: drives({
        'office>29.76': 60, 'office>29.77': 1200,
        '29.76>29.77': 1800, '29.77>29.76': 1800,
      }),
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(summary.placed).toBe(2);
    expect(summary.unplaced).toEqual([]);
    expect(updateFor(stopUpdate, 'X')?.positionInDay).toBe(1);
    const day = dayCreate.mock.calls[0][0].data;
    expect(day.totalDriveSeconds).toBe(1800);
    expect(day.homeDriveSeconds).toBe(60);
  });

  /**
   * 2026-09-16: Google answered no drive from home for a full day, the route
   * from home came back empty, and the Rebuild failed with a 500. A day Google
   * cannot fully measure is still laid out, routed between its properties --
   * and the office is a start like any other.
   */
  it('lays a full day out even when Google answers no drive from the office', async () => {
    const stops = Array.from({ length: 9 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.1));
    const { service, dayCreate, stopUpdate } = build(stops, {
      googleSeconds: (from) => (from.latitude === OFFICE.latitude ? Number.POSITIVE_INFINITY : 300),
    });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(summary.placed).toBe(9);
    const day = dayCreate.mock.calls[0][0].data;
    expect(day).toMatchObject({ stopCount: 9, totalDriveSeconds: 8 * 300, homeDriveSeconds: null });
    const positions = stops.map((row) => updateFor(stopUpdate, row.id)?.positionInDay).sort((a, b) => Number(a) - Number(b));
    expect(positions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('measures the drive from the office to a day of one property', async () => {
    const { service, dayCreate, google } = build([stop('only', 1)], { googleSeconds: fiveMinutes });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect((google.matrix as jest.Mock).mock.calls[0][0]).toHaveLength(2);
    const day = dayCreate.mock.calls[0][0].data;
    expect(day.originKind).toBe(PlanOriginKind.OFFICE);
    expect(day.homeDriveSeconds).toBe(300);
    expect(day.homeDriveMeters).toBe(3000);
    // Nothing to drive between: the drive from the office is shown, and not counted.
    expect(day.totalDriveSeconds).toBe(0);
  });

  /** The office is one place in the code, not a coordinate on every day of the quarter. */
  it('does not copy the office onto the planned day', async () => {
    const { service, dayCreate } = build([stop('a', 1), stop('b', 2, 1)], { googleSeconds: fiveMinutes });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.originLatitude).toBeNull();
    expect(day.originLongitude).toBeNull();
  });

  /** Nobody's home is read for a plan any more: the planning profiles are asked for who is on the crew, not where they live. */
  it('reads no technician’s home to route a day', async () => {
    const { service, dayCreate, profileFindMany } = build([stop('a', 1), stop('b', 2, 1)], { googleSeconds: fiveMinutes });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.originKind).toBe(PlanOriginKind.OFFICE);
    expect(day.homeDriveSeconds).toBe(300);
    const asked = profileFindMany.mock.calls.map(([args]) => (args as { select?: Record<string, unknown> }).select);
    expect(asked.some((select) => select?.homeLatitude || select?.homeLongitude)).toBe(false);
  });
});

/**
 * The ordinary path: an average worked out from the distance.
 *
 * The office asked for this rather than live traffic, and the measurement
 * backs them — on their own Q4 plan the straight-line estimate read 7.5
 * minutes a leg where Google read 7.8, and 49 hours over the quarter where
 * Google read 44. What it buys is a quarter that can still be laid out and
 * measured when the Google account's billing has lapsed, which is where the
 * office was when this changed: every map blank and every drive time gone.
 */
describe('drive times worked out from the distance', () => {
  beforeEach(() => {
    // The default. The block above turns road times on; this is life without.
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
  });

  it('asks neither Google nor OSRM', async () => {
    const { service, google, osrm } = build([stop('s1', 1), stop('s2', 2, 1)], {
      googleSeconds: fiveMinutes,
      osrmDurations: [
        [0, 300],
        [300, 0],
      ],
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(google.matrix).not.toHaveBeenCalled();
    expect(osrm.durations).not.toHaveBeenCalled();
  });

  /** A day with no drive time is a day nothing downstream can use. */
  it('still gives the day a duration, and marks where it came from', async () => {
    const { service, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1)], { googleSeconds: fiveMinutes });

    const summary = await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    expect(day.totalDriveSeconds).toBeGreaterThan(0);
    expect(day.totalDriveMeters).toBeGreaterThan(0);
    expect(day.durationSource).toBe(DriveTimeSource.HAVERSINE);
    expect(summary.durationSource).toBe(DriveTimeSource.HAVERSINE);
  });

  /**
   * Measured with the same function that laid the day out.
   *
   * Measuring by a different rule than the one that chose the grouping is how
   * a day comes back over its own leg limit the moment it is measured — the
   * office would see a plan that breaks a rule the planner had just applied.
   */
  it('measures with the rule that chose the grouping', async () => {
    const { service, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1)], { googleSeconds: fiveMinutes });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    const day = dayCreate.mock.calls[0][0].data;
    // Three minutes of getting going plus a minute and a half a kilometre: a
    // leg is never free, and never the five minutes Google was stubbed to say.
    expect(day.totalDriveSeconds).toBeGreaterThanOrEqual(3 * 60);
    expect(day.totalDriveSeconds).not.toBe(300);
  });

  /** Turning it back on is one variable, for a quarter worth the money. */
  it('goes back to the roads when the office asks for them', async () => {
    process.env.PLANNING_ROAD_DRIVE_TIMES = 'true';
    const { service, google, dayCreate } = build([stop('s1', 1), stop('s2', 2, 1)], {
      googleSeconds: fiveMinutes,
    });

    await service.route('org-1', 'plan-1', { holidays: onlyTheFirstWorkingDay() });

    expect(google.matrix).toHaveBeenCalled();
    expect(dayCreate.mock.calls[0][0].data.durationSource).toBe(DriveTimeSource.GOOGLE_TRAFFIC_AWARE);
  });
});

/**
 * The office's own grouping (2026-09-30): made in the Group maker, saved as a
 * template, and chosen when the quarter is built. Its groups are the days.
 */
describe('a quarter built from a group template', () => {
  const TEMPLATE_ID = '6f0c1d2e-0000-4000-8000-000000000001';
  /** Ten visits on top of each other, one building each: the planner itself would make one day of them. */
  const tight = () =>
    Array.from({ length: 10 }, (_, index) => stop(`s${index + 1}`, index + 1, index * 0.05, { buildingId: `b${index + 1}` }));
  /** The office's two days of five, drawn across each other. */
  const template = (extra: Partial<TemplateRow> = {}): TemplateRow => ({
    id: TEMPLATE_ID,
    name: 'Outside in',
    revision: 3,
    groups: [
      { name: 'Odd', buildingIds: ['b1', 'b3', 'b5', 'b7', 'b9'] },
      { name: 'Even', buildingIds: ['b2', 'b4', 'b6', 'b8', 'b10'] },
    ],
    ...extra,
  });
  const dayOf = (stopUpdate: jest.Mock, id: string) => (updateFor(stopUpdate, id)?.scheduledOn as Date | undefined)?.toISOString();

  it('lays the days out as the template groups them', async () => {
    const { service, stopUpdate } = build(tight(), { templates: [template()] });

    const summary = await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    const odd = new Set(['s1', 's3', 's5', 's7', 's9'].map((id) => dayOf(stopUpdate, id)));
    const even = new Set(['s2', 's4', 's6', 's8', 's10'].map((id) => dayOf(stopUpdate, id)));
    expect(odd.size).toBe(1);
    expect(even.size).toBe(1);
    expect([...odd][0]).not.toEqual([...even][0]);
    expect(summary.days).toBe(2);
    expect(summary.template).toEqual({ id: TEMPLATE_ID, name: 'Outside in', revision: 3, days: 2, notInTemplate: 0, toMondays: 0, offDate: [] });
  });

  it('keeps the template, and the revision it was built from, on the plan', async () => {
    const { service, planUpdate } = build(tight(), { templates: [template()] });

    await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    expect(planUpdate.mock.calls[0][0].data).toMatchObject({ groupTemplateId: TEMPLATE_ID, groupTemplateRevision: 3 });
  });

  it('groups the same way on a rebuild that does not say, and the planner’s own way when told', async () => {
    const kept = build(tight(), { templates: [template()], plan: { groupTemplateId: TEMPLATE_ID } as Partial<typeof PLAN> });
    expect((await kept.service.route('org-1', 'plan-1', {})).template?.id).toBe(TEMPLATE_ID);

    const dropped = build(tight(), { templates: [template()], plan: { groupTemplateId: TEMPLATE_ID } as Partial<typeof PLAN> });
    const summary = await dropped.service.route('org-1', 'plan-1', { groupTemplateId: null });
    expect(summary.template).toBeNull();
    expect(dropped.planUpdate.mock.calls[0][0].data).toMatchObject({ groupTemplateId: null, groupTemplateRevision: null });
  });

  it('places a visit whose property is in no group, and counts it', async () => {
    const stops = [...tight(), stop('new', 11, 0.02, { buildingId: 'b-new' })];
    const { service, stopUpdate } = build(stops, { templates: [template()] });

    const summary = await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    expect(dayOf(stopUpdate, 'new')).toBeDefined();
    expect(summary.template?.notInTemplate).toBe(1);
    expect(summary.unplaced).toEqual([]);
  });

  it('puts every visit at one building in its group together', async () => {
    const stops = [...tight(), stop('s1-unit-b', 11, 0, { buildingId: 'b1' })];
    const { service, stopUpdate } = build(stops, { templates: [template()] });

    const summary = await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    expect(dayOf(stopUpdate, 's1-unit-b')).toEqual(dayOf(stopUpdate, 's1'));
    expect(summary.template?.notInTemplate).toBe(0);
  });

  /**
   * A property new since the template was saved joins a group still under the
   * size it was drawn to first (the office, 2026-10-01). With every group at its
   * size it joins the nearest anyway, rather than go out as a day of its own
   * (2026-10-15: "some group became 1 property only and we dont want that").
   */
  it('puts a new property in a group under its target first, and otherwise the nearest -- never a day of its own', async () => {
    const full = [...tight(), stop('new', 11, 0.02, { buildingId: 'b-new' })];
    const atTarget = build(full, { templates: [template()] });
    const summary = await atTarget.service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });
    const groupDays = new Set(['s1', 's2'].map((id) => dayOf(atTarget.stopUpdate, id)));
    expect(groupDays.has(dayOf(atTarget.stopUpdate, 'new'))).toBe(true);
    expect(summary.days).toBe(2);

    const roomy = template({
      groups: [
        { name: 'Odd', target: 6, buildingIds: ['b1', 'b3', 'b5', 'b7', 'b9'] },
        { name: 'Even', buildingIds: ['b2', 'b4', 'b6', 'b8', 'b10'] },
      ],
    });
    const withRoom = build(full, { templates: [roomy] });
    await withRoom.service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });
    expect(dayOf(withRoom.stopUpdate, 'new')).toEqual(dayOf(withRoom.stopUpdate, 's1'));
  });

  /**
   * A day's worth of properties in none of the template's groups, together:
   * grouped at the office's nine, not a twelve an older console sends -- and
   * the two left over join that day rather than go out as a day of two
   * (2026-10-15).
   */
  it('makes a day of a day’s worth of properties in no group, and never a day of what is left over', async () => {
    // Eleven new properties together, far from the template's groups.
    const loose = Array.from({ length: 11 }, (_, index) =>
      stop(`n${index + 1}`, 20 + index, 3 + index * 0.05, { buildingId: `n-b${index + 1}` }),
    );
    const fromTemplate = build([...tight(), ...loose], { templates: [template()] });
    await fromTemplate.service.route('org-1', 'plan-1', {
      groupTemplateId: TEMPLATE_ID,
      minStopsPerDay: 12,
      maxStopsPerDay: 12,
    });

    const days = loose.map((row) => dayOf(fromTemplate.stopUpdate, row.id));
    const perDay = new Map<string | undefined, number>();
    for (const day of days) perDay.set(day, (perDay.get(day) ?? 0) + 1);
    expect([...perDay.values()].every((count) => count > 2)).toBe(true);
  });

  /**
   * Its number, name and colour too, kept on the day (2026-10-03): the
   * template's save makes its groups again, which cuts the link and can
   * renumber them, and the day must still read as the group it was built from.
   */
  it('records the template group each day was laid out from, and none for a day the planner made', async () => {
    const stops = [...tight(), ...Array.from({ length: 9 }, (_, index) => stop(`n${index + 1}`, 20 + index, 3 + index * 0.05, { buildingId: `n-b${index + 1}` }))];
    const { service, dayCreate } = build(stops, {
      templates: [
        template({
          groups: [
            { id: 'group-odd', name: 'Odd', color: '#7f77dd', buildingIds: ['b1', 'b3', 'b5', 'b7', 'b9'] },
            { id: 'group-even', name: 'Even', color: '#1d9e75', buildingIds: ['b2', 'b4', 'b6', 'b8', 'b10'] },
          ],
        }),
      ],
    });

    await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    const recorded = dayCreate.mock.calls
      .map((call) => {
        const data = call[0].data;
        return [data.templateGroupId, data.templateGroupPosition, data.templateGroupName, data.templateGroupColor].join(' ');
      })
      .sort();
    expect(recorded).toEqual(['group-even 2 Even #1d9e75', 'group-odd 1 Odd #7f77dd', '   '].sort());
  });

  it('records no template group on a quarter the planner grouped itself', async () => {
    const { service, dayCreate } = build(tight());

    await service.route('org-1', 'plan-1', {});

    expect(dayCreate.mock.calls.every((call) => call[0].data.templateGroupId === null)).toBe(true);
    expect(dayCreate.mock.calls.every((call) => call[0].data.templateGroupPosition === null)).toBe(true);
  });

  it('refuses an archived template, and writes nothing', async () => {
    const { service, planUpdate } = build(tight(), { templates: [template({ archivedAt: new Date('2026-09-30T00:00:00Z') })] });

    await expect(service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID })).rejects.toMatchObject({
      code: 'GROUP_TEMPLATE_ARCHIVED',
    });
    expect(planUpdate).not.toHaveBeenCalled();
  });

  it('refuses a template that does not exist', async () => {
    const { service } = build(tight());

    await expect(service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID })).rejects.toMatchObject({
      code: 'GROUP_TEMPLATE_NOT_FOUND',
    });
  });

  it('refuses a template id that is not an id', () => {
    expect(() => routingSettings(SETTINGS, { groupTemplateId: 'outside-in' }, Q4)).toThrow('Choose a group template');
  });

  /**
   * The office (2026-12-24): "the first day should start from group 1 cause
   * right now I rebuilded it but it start at the top group 43". The second group
   * is the further north of the two, which is what used to put it first.
   */
  it('starts at group 1, however far north the others are', async () => {
    const stops = [
      ...Array.from({ length: 5 }, (_, index) => stop(`near${index + 1}`, 6 + index, index * 0.05, { buildingId: `near-b${index + 1}` })),
      ...Array.from({ length: 5 }, (_, index) => stop(`north${index + 1}`, 1 + index, 60 + index * 0.05, { buildingId: `north-b${index + 1}` })),
    ];
    const { service, dayCreate } = build(stops, {
      templates: [
        template({
          groups: [
            { name: 'Near', buildingIds: stops.slice(0, 5).map((row) => row.buildingId!) },
            { name: 'North', buildingIds: stops.slice(5).map((row) => row.buildingId!) },
          ],
        }),
      ],
    });

    await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID });

    const laidOut = dayCreate.mock.calls.map(([{ data }]) => [data.date.toISOString().slice(0, 10), data.templateGroupPosition]);
    expect(laidOut).toEqual([
      ['2026-10-01', 1],
      ['2026-10-02', 2],
    ]);
  });

  /**
   * The dates chosen by hand in the Rebuild dialog (the office, 2026-12-24: "a
   * calendar on the rebuild where we can manually click the dates for the groups
   * too if we have to").
   */
  describe('with dates chosen for its groups', () => {
    const [ODD, EVEN] = ['0dd00000-0000-4000-8000-000000000001', 'e0e00000-0000-4000-8000-000000000002'];
    const named = () =>
      template({
        groups: [
          { id: ODD, name: 'Odd', buildingIds: ['b1', 'b3', 'b5', 'b7', 'b9'] },
          { id: EVEN, name: 'Even', buildingIds: ['b2', 'b4', 'b6', 'b8', 'b10'] },
        ],
      });
    const laidOut = (dayCreate: jest.Mock) =>
      Object.fromEntries(
        dayCreate.mock.calls.map(([{ data }]) => [data.templateGroupName, [data.date.toISOString().slice(0, 10), data.dateChosen]]),
      );
    const route = (built: ReturnType<typeof build>, groupDates: { groupId: string; date: string }[], extra = {}, options = {}) =>
      built.service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID, groupDates, ...extra }, options);

    it('puts a group on its date, keeps the date on the plan, and marks the day', async () => {
      const built = build(tight(), { templates: [named()] });

      const summary = await route(built, [{ groupId: EVEN, date: '2026-10-01' }]);

      expect(laidOut(built.dayCreate)).toEqual({ Even: ['2026-10-01', true], Odd: ['2026-10-02', false] });
      expect(built.planUpdate.mock.calls[0][0].data.groupDates).toEqual([{ groupId: EVEN, date: '2026-10-01' }]);
      expect(summary.groupDates).toEqual([{ position: 2, date: '2026-10-01' }]);
      expect(summary.template?.offDate).toEqual([]);
    });

    it('takes a Monday kept free for rescheduled visits, chosen by hand', async () => {
      const built = build(tight(), { templates: [named()] });

      await route(built, [{ groupId: ODD, date: '2026-10-05' }]);

      expect(laidOut(built.dayCreate)).toEqual({ Odd: ['2026-10-05', true], Even: ['2026-10-01', false] });
    });

    it('keeps them for a rebuild that does not say, and clears them when told', async () => {
      const held = { groupTemplateId: TEMPLATE_ID, groupDates: [{ groupId: ODD, date: '2026-10-08' }] } as Partial<typeof PLAN>;
      const nightly = build(tight(), { templates: [named()], plan: held });
      await nightly.service.route('org-1', 'plan-1', {});
      expect(laidOut(nightly.dayCreate)).toEqual({ Even: ['2026-10-01', false], Odd: ['2026-10-08', true] });

      const cleared = build(tight(), { templates: [named()], plan: held });
      await route(cleared, []);
      expect(laidOut(cleared.dayCreate)).toEqual({ Odd: ['2026-10-01', false], Even: ['2026-10-02', false] });
      expect(cleared.planUpdate.mock.calls[0][0].data.groupDates).toEqual([]);
    });

    it('drops the plan’s own for a group the template no longer has, or a day the plan no longer has', async () => {
      const built = build(tight(), {
        templates: [named()],
        plan: {
          groupTemplateId: TEMPLATE_ID,
          groupDates: [
            { groupId: 'gone', date: '2026-10-08' },
            { groupId: EVEN, date: '2026-12-31' },
          ],
        } as Partial<typeof PLAN>,
      });

      await built.service.route('org-1', 'plan-1', {});

      expect(laidOut(built.dayCreate)).toEqual({ Odd: ['2026-10-01', false], Even: ['2026-10-02', false] });
      expect(built.planUpdate.mock.calls[0][0].data.groupDates).toEqual([]);
    });

    it('forgets them when the quarter is grouped some other way', async () => {
      const built = build(tight(), {
        templates: [named()],
        plan: { groupTemplateId: TEMPLATE_ID, groupDates: [{ groupId: ODD, date: '2026-10-08' }] } as Partial<typeof PLAN>,
      });

      await built.service.route('org-1', 'plan-1', { groupTemplateId: null });

      expect(built.planUpdate.mock.calls[0][0].data.groupDates).toEqual([]);
    });

    it('says which group could not have its date, and where it went', async () => {
      // The 1st already holds a visit somebody is booked for.
      const booked = stop('booked', 20, 0.01, {
        buildingId: 'b-booked',
        inspectionId: 'inspection-1',
        scheduledOn: '2026-10-01',
        assignedTechnicianId: 'tech-1',
      });
      const built = build([...tight(), booked], { templates: [named()] });

      const summary = await route(built, [{ groupId: EVEN, date: '2026-10-01' }]);

      expect(summary.template?.offDate).toEqual([{ position: 2, name: 'Even', chosen: '2026-10-01', date: '2026-10-06' }]);
    });

    it.each([
      ['New Year’s Eve', [{ groupId: ODD, date: '2026-12-31' }], 'Group 1 cannot go on 2026-12-31: it is New Year’s Eve.'],
      ['a weekend', [{ groupId: EVEN, date: '2026-10-03' }], 'Group 2 cannot go on 2026-10-03: it is a weekend.'],
      ['a day that is none', [{ groupId: ODD, date: '2026-11-31' }], 'Group 1 cannot go on 2026-11-31: it is not a date.'],
      ['a day after the quarter', [{ groupId: ODD, date: '2027-01-05' }], 'Group 1 cannot go on 2027-01-05: it is after the quarter.'],
      ['a day before the plan', [{ groupId: ODD, date: '2026-09-30' }], 'Group 1 cannot go on 2026-09-30: it is before the plan starts.'],
      ['a day gone by', [{ groupId: ODD, date: '2026-10-02' }], 'Group 1 cannot go on 2026-10-02: this build starts on 2026-10-06.'],
      [
        'more groups than people',
        [
          { groupId: ODD, date: '2026-10-07' },
          { groupId: EVEN, date: '2026-10-07' },
        ],
        '2026-10-07 was given more groups than the 1 technician going out: one group each in a day.',
      ],
      [
        'one group twice',
        [
          { groupId: ODD, date: '2026-10-07' },
          { groupId: ODD, date: '2026-10-08' },
        ],
        'Group 1 was given two dates.',
      ],
      ['a group of another template', [{ groupId: 'other', date: '2026-10-07' }], 'This template’s groups have changed'],
    ])('refuses %s, and changes nothing', async (_what, dates, message) => {
      const built = build(tight(), { templates: [named()] });

      await expect(route(built, dates, {}, { today: '2026-10-06' })).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining(message),
      });
      expect(built.planUpdate).not.toHaveBeenCalled();
      expect(built.dayCreate).not.toHaveBeenCalled();
    });

    it('refuses dates for a quarter grouped by the planner', async () => {
      const built = build(tight());

      await expect(
        built.service.route('org-1', 'plan-1', { groupDates: [{ groupId: ODD, date: '2026-10-07' }] }),
      ).rejects.toMatchObject({ status: 422, message: 'Dates can only be chosen for the groups of a group template.' });
    });
  });

  /**
   * A move-out's day keeps its group whole (the office, 2026-10-15: "should
   * respect the group template we create not make an own rule"). Only what its
   * six hours cannot hold goes to the Monday after -- the day already kept for
   * rescheduled visits -- with the same person (2026-10-01).
   */
  describe('a move-out day’s group', () => {
    const MOVE_OUT = { id: 'move-out-1', scheduledAt: '2026-10-07', latitude: 29.76, assignedTo: 'tech-1' };
    const scheduled = (stopUpdate: jest.Mock, id: string) => updateFor(stopUpdate, id);

    it('stays whole on the move-out’s day', async () => {
      const { service, stopUpdate } = build(tight(), { templates: [template()], booked: [MOVE_OUT] });

      const summary = await service.route('org-1', 'plan-1', {
        groupTemplateId: TEMPLATE_ID,
        holidays: onlyOn('2026-10-07', '2026-10-08'),
      });

      // The Odd group is nearest the move-out, and all of it goes with it.
      const odd = ['s1', 's3', 's5', 's7', 's9'];
      expect(new Set(odd.map((id) => dayOf(stopUpdate, id)?.slice(0, 10)))).toEqual(new Set(['2026-10-07']));
      expect(summary.template?.toMondays).toBe(0);
    });

    it('gives what its six hours cannot hold to the Monday after, with the same person, passing over a holiday Monday', async () => {
      const { service, stopUpdate } = build(tight(), { templates: [template()], booked: [MOVE_OUT] });

      // Ninety minutes a visit. Five are past six hours before any move-out, so
      // each group's fifth comes off it; neither group has time for the other's,
      // so the two make the day after the numbered groups. The move-out's hour
      // then leaves room for three.
      const summary = await service.route('org-1', 'plan-1', {
        groupTemplateId: TEMPLATE_ID,
        holidays: onlyOn('2026-10-07', '2026-10-08', '2026-10-09'),
        occupiedVisitMinutes: 90,
      });

      const odd = ['s1', 's3', 's5', 's7', 's9'];
      expect(['s1', 's3', 's5'].map((id) => dayOf(stopUpdate, id)?.slice(0, 10))).toEqual(['2026-10-07', '2026-10-07', '2026-10-07']);
      const onMonday = odd.filter((id) => dayOf(stopUpdate, id)?.startsWith('2026-10-19'));
      expect(onMonday).toEqual(['s7']);
      expect(scheduled(stopUpdate, 's7')?.assignedTechnicianId).toBe('tech-1');
      // The other group whole on the next day, and the two fifths on the one after it.
      expect(new Set(['s2', 's4', 's6', 's8'].map((id) => dayOf(stopUpdate, id)?.slice(0, 10)))).toEqual(new Set(['2026-10-08']));
      expect(['s9', 's10'].map((id) => dayOf(stopUpdate, id)?.slice(0, 10))).toEqual(['2026-10-09', '2026-10-09']);
      // Monday 12 October is Columbus Day: the next Monday kept for rescheduled visits takes them.
      expect(odd.some((id) => dayOf(stopUpdate, id)?.startsWith('2026-10-12'))).toBe(false);
      expect(summary.template?.toMondays).toBe(1);
    });

    /** The office (2026-12-24), of a move-out two hours from the last visit of its day: "Give it its own day". */
    it('is left for the next day when the move-out is further than a day’s drive from every group', async () => {
      const far = { ...MOVE_OUT, latitude: 31.6 };
      const route = async (settings: Record<string, unknown>) => {
        const built = build(tight(), { templates: [template()], booked: [far] });
        const summary = await built.service.route('org-1', 'plan-1', {
          groupTemplateId: TEMPLATE_ID,
          holidays: onlyOn('2026-10-07', '2026-10-08', '2026-10-09'),
          ...settings,
        });
        return { ...built, summary, days: new Set(tight().map((row) => dayOf(built.stopUpdate, row.id)?.slice(0, 10))) };
      };

      const { summary, days, dayCreate } = await route({});
      expect(days).toEqual(new Set(['2026-10-08', '2026-10-09']));
      expect(summary).toMatchObject({ placed: 10, unplaced: [], anchored: 1, anchorsSkipped: [] });
      const own = dayCreate.mock.calls.map(([call]) => call.data).find((day) => day.date.toISOString().startsWith('2026-10-07'));
      expect(own).toMatchObject({ stopCount: 0, onSiteMinutes: 60 });

      // The day's own drive limit is what decides it: with a longer one the move-out takes its group again.
      expect((await route({ maxDriveMinutes: 480 })).days).toEqual(new Set(['2026-10-07', '2026-10-08']));
    });

    it('leave the rest of the group on the move-out’s day', async () => {
      const { service, stopUpdate } = build(tight(), { templates: [template()], booked: [MOVE_OUT] });

      await service.route('org-1', 'plan-1', { groupTemplateId: TEMPLATE_ID, holidays: onlyOn('2026-10-07', '2026-10-08') });

      expect(['s1', 's3'].map((id) => dayOf(stopUpdate, id)?.slice(0, 10))).toEqual(['2026-10-07', '2026-10-07']);
    });

    it('join the nearest group instead when no Monday is left in the quarter', async () => {
      // 29 December: the quarter's last Monday was the day before.
      const late = { ...MOVE_OUT, scheduledAt: '2026-12-29' };
      const { service, stopUpdate } = build(tight(), { templates: [template()], booked: [late] });

      const summary = await service.route('org-1', 'plan-1', {
        groupTemplateId: TEMPLATE_ID,
        holidays: onlyOn('2026-12-29', '2026-12-30'),
      });

      const days = tight().map((row) => dayOf(stopUpdate, row.id));
      expect(days.every(Boolean)).toBe(true);
      expect(days.some((day) => new Date(day!).getUTCDay() === 1)).toBe(false);
      expect(summary.template?.toMondays).toBe(0);
    });

    it('stay in the quarter’s groups on a quarter built without a template', async () => {
      // The planner's own grouping trims nothing: a move-out's day takes the visits nearest it.
      const { service, stopUpdate } = build(tight(), { booked: [MOVE_OUT] });

      await service.route('org-1', 'plan-1', { holidays: onlyOn('2026-10-07', '2026-10-08') });

      expect(tight().some((row) => new Date(dayOf(stopUpdate, row.id) ?? '2026-10-07').getUTCDay() === 1)).toBe(false);
    });
  });
});

/**
 * The office (2026-10-15): "an option too to use all mondays if we wanted".
 * Each Monday from the plan's second week is otherwise kept free for
 * rescheduled visits -- Q4 2026's first is October 5.
 */
describe('visiting on Mondays too', () => {
  const many = () => Array.from({ length: 40 }, (_, index) => stop(`m-${index + 1}`, index + 1, index * 0.01));
  const daysOf = (stopUpdate: jest.Mock, stops: StopRow[]) =>
    new Set(stops.map((row) => (updateFor(stopUpdate, row.id)!.scheduledOn as Date).toISOString().slice(0, 10)));

  it('keeps Mondays free unless asked', async () => {
    const stops = many();
    const { service, stopUpdate } = build(stops);

    await service.route('org-1', 'plan-1', {});

    expect(daysOf(stopUpdate, stops).has('2026-10-05')).toBe(false);
  });

  it('lays visits on Mondays when asked, and keeps the answer on the plan', async () => {
    const stops = many();
    const { service, stopUpdate, planUpdate } = build(stops);

    await service.route('org-1', 'plan-1', { useMondays: true });

    expect(daysOf(stopUpdate, stops).has('2026-10-05')).toBe(true);
    expect(planUpdate.mock.calls[0][0].data).toMatchObject({ useMondays: true });
  });

  it('keeps the plan’s answer on a rebuild that does not say', async () => {
    const stops = many();
    const { service, stopUpdate, planUpdate } = build(stops, { plan: { useMondays: true } as never });

    await service.route('org-1', 'plan-1', {});

    expect(daysOf(stopUpdate, stops).has('2026-10-05')).toBe(true);
    expect(planUpdate.mock.calls[0][0].data).toMatchObject({ useMondays: true });
  });
});

/**
 * A Rebuild keeps the measurement of every day it lays out exactly as before.
 *
 * It used to measure every crew-day again: a Mapbox matrix of the office and
 * the day's stops each, a hundred elements for a nine-stop day, whether or not
 * the day had changed. The office rebuilds a quarter several times while
 * settling it, and most of its days come out the same each time.
 */
describe('rebuilding a quarter that has not changed', () => {
  // Ninety visits, one technician: eight days or so, each a matrix of the office and its stops.
  const quarter = () => Array.from({ length: 90 }, (_, index) => stop(`q-${index + 1}`, index + 1, index * 0.1));
  const mapboxSeconds = (from: Point, to: Point) =>
    from === to ? 0 : Math.round(60 + Math.abs(from.latitude - to.latitude) * 30_000);

  /** What the database holds after a build: the days it created and each visit's place in one. */
  function heldAfter(built: ReturnType<typeof build>) {
    const days = built.dayCreate.mock.calls.map((call) => call[0].data);
    const positions = new Map<string, Record<string, unknown>>();
    for (const [args] of built.stopUpdate.mock.calls as [{ where: { id: string }; data: Record<string, unknown> }][])
      positions.set(args.where.id, { id: args.where.id, ...args.data });
    return { days, positions: [...positions.values()] };
  }

  /** The next build reads what the last one wrote, as it would from the database. */
  async function readBack(built: ReturnType<typeof build>) {
    const plannable = await built.stopFindMany({ where: {} });
    const held = heldAfter(built);
    built.dayFindMany.mockResolvedValue(held.days);
    built.stopFindMany.mockImplementation(({ where }: { where: { positionInDay?: unknown } }) =>
      Promise.resolve(where.positionInDay ? held.positions : plannable),
    );
    built.dayCreate.mockClear();
    built.stopUpdate.mockClear();
    (built.mapbox.matrix as jest.Mock).mockClear();
    return held;
  }

  const elements = (mapbox: MapboxDirectionsClient) =>
    (mapbox.matrix as jest.Mock).mock.calls.reduce((total, [points]) => total + points.length ** 2, 0);

  it('asks Mapbox for nothing the second time', async () => {
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
    const built = build(quarter(), { mapboxSeconds });

    await built.service.route('org-1', 'plan-1');
    const first = heldAfter(built);
    expect(first.days.length).toBeGreaterThanOrEqual(8);
    expect(elements(built.mapbox)).toBeGreaterThanOrEqual(first.days.length * 100);

    await readBack(built);
    await built.service.route('org-1', 'plan-1');

    // The same days, measured as before, for no matrix at all.
    expect(elements(built.mapbox)).toBe(0);
    const second = heldAfter(built);
    const summary = (days: Record<string, unknown>[]) =>
      days.map((day) => [day.measuredFor, day.totalDriveSeconds, day.totalDriveMeters, day.homeDriveSeconds, day.durationSource]);
    expect(summary(second.days)).toEqual(summary(first.days));
    const order = (positions: Record<string, unknown>[]) =>
      positions.map((row) => [row.id, row.scheduledOn, row.positionInDay, row.driveSecondsForecast]).sort();
    expect(order(second.positions)).toEqual(order(first.positions));
  });

  /** A date clicked in the Rebuild calendar moves a day and leaves its road alone (2026-12-24). */
  it('asks Mapbox for nothing when a group only moves to another date', async () => {
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
    const stops = quarter().map((row) => ({ ...row, buildingId: `b-${row.id}` }));
    const template: TemplateRow = {
      id: '6f0c1d2e-0000-4000-8000-000000000001',
      name: 'Tens',
      revision: 1,
      groups: Array.from({ length: 9 }, (_, index) => ({
        id: `group-${index + 1}`,
        name: `Group ${index + 1}`,
        buildingIds: stops.slice(index * 10, index * 10 + 10).map((row) => row.buildingId),
      })),
    };
    const built = build(stops, { mapboxSeconds, templates: [template] });
    await built.service.route('org-1', 'plan-1', { groupTemplateId: template.id });
    expect(elements(built.mapbox)).toBeGreaterThan(0);

    await readBack(built);
    const summary = await built.service.route('org-1', 'plan-1', {
      groupTemplateId: template.id,
      groupDates: [{ groupId: 'group-9', date: '2026-10-01' }],
    });

    expect(heldAfter(built).days[0]).toMatchObject({ templateGroupPosition: 9, dateChosen: true });
    expect(summary.days).toBe(9);
    expect(elements(built.mapbox)).toBe(0);
  });

  it('measures again only the days a moved property changed', async () => {
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
    const stops = quarter();
    const built = build(stops, { mapboxSeconds });
    await built.service.route('org-1', 'plan-1');
    const days = heldAfter(built).days.length;

    const held = await readBack(built);
    // The office corrects one property's pin by a metre.
    const plannable = (await built.stopFindMany({ where: {} })) as { id: string; propertywareBuilding: Point }[];
    const moved = plannable.find((row) => row.id === 'q-1')!;
    moved.propertywareBuilding = { latitude: moved.propertywareBuilding.latitude + 0.00001, longitude: -95.37 };
    built.stopFindMany.mockImplementation(({ where }: { where: { positionInDay?: unknown } }) =>
      Promise.resolve(where.positionInDay ? held.positions : plannable),
    );
    await built.service.route('org-1', 'plan-1');

    // A day the move changed -- its own, and any the layout regrouped around
    // it -- is measured again; every other day is kept as it was.
    const before = new Set(held.days.map((day) => day.measuredFor));
    const after = heldAfter(built).days;
    const changed = after.filter((day) => !before.has(day.measuredFor)).length;
    expect(after).toHaveLength(days);
    expect(changed).toBeGreaterThanOrEqual(1);
    expect(changed).toBeLessThan(days);
    expect((built.mapbox.matrix as jest.Mock).mock.calls).toHaveLength(changed);
  });

  it('measures every day again when the longest leg allowed changes', async () => {
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
    const built = build(quarter(), { mapboxSeconds });
    await built.service.route('org-1', 'plan-1');
    const days = heldAfter(built).days.length;

    await readBack(built);
    await built.service.route('org-1', 'plan-1', { maxLegMinutes: 25 });

    expect((built.mapbox.matrix as jest.Mock).mock.calls).toHaveLength(heldAfter(built).days.length);
    expect(heldAfter(built).days.length).toBeGreaterThanOrEqual(days - 1);
  });

  it('measures again a day that was only estimated, so it can get road times', async () => {
    delete process.env.PLANNING_ROAD_DRIVE_TIMES;
    const built = build(quarter(), { mapboxSeconds });
    await built.service.route('org-1', 'plan-1');

    const held = await readBack(built);
    built.dayFindMany.mockImplementation(({ where }: { where: { durationSource?: { in: DriveTimeSource[] } } }) =>
      Promise.resolve(
        held.days
          .map((day) => ({ ...day, durationSource: DriveTimeSource.HAVERSINE }))
          .filter((day) => !where.durationSource || where.durationSource.in.includes(day.durationSource)),
      ),
    );
    await built.service.route('org-1', 'plan-1');

    expect((built.mapbox.matrix as jest.Mock).mock.calls).toHaveLength(held.days.length);
  });
});
