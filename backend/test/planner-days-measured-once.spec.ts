import { InspectionType, TbpStopStatus } from '@prisma/client';

import type { TechnicianSkillsService } from '../src/admin/technician-skills.service';
import type { AuthenticatedUser } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import type { AdminService } from '../src/admin/admin.service';
import { PlanDayMoveService } from '../src/planning/plan-day-move.service';
import { QuarterPlannerService } from '../src/planning/quarter-planner.service';
import type { TbpStopEditService } from '../src/planning/tbp-stop-edit.service';
import type { GoogleRoutesClient } from '../src/routing/google-routes.client';
import type { MapboxDirectionsClient } from '../src/routing/mapbox-directions.client';
import type { OsrmClient } from '../src/routing/osrm.client';

/**
 * What a planner edit buys from Mapbox (the project review, 2026-12-18).
 *
 * Mapbox bills the matrix per element, n squared for n points: a hundred for a
 * nine-stop day measured from the office. A visit moved on the map measured
 * its two days twice -- once by the edit, once by the move, the first pair
 * written over at once -- so one drag bought four matrices. Optimize route
 * measured every day it was given each time it was pressed, and for a quarter
 * that is every day from today on. Only Rebuild kept a day's measurement when
 * the day came out as before.
 *
 * Now a day is measured when its stops changed and not otherwise. The
 * database here remembers what was written, so the second pass reads what the
 * first one stored, as production does. Everything invented.
 */

type Stop = {
  id: string;
  sequence: number;
  zone: string;
  status: TbpStopStatus;
  inspectionType: InspectionType;
  onSiteMinutes: number;
  scheduledOn: Date;
  assignedTechnicianId: string;
  positionInDay: number | null;
  driveSecondsForecast: number | null;
  propertywareBuilding: { latitude: number; longitude: number };
};
type Day = Record<string, unknown> & { id: string; date: Date; technicianId: string };

const at = (date: string) => new Date(`${date}T00:00:00.000Z`);
const sameDay = (value: Date, filter: unknown) =>
  filter instanceof Date
    ? value.getTime() === filter.getTime()
    : filter && typeof filter === 'object' && 'in' in filter
      ? (filter as { in: Date[] }).in.some((date) => date.getTime() === value.getTime())
      : true;

/** A quarter: `days` technician-days of `perDay` stops each, every stop at its own place. */
function quarter(days: number, perDay: number) {
  const stops: Stop[] = [];
  const refs: { date: string; technicianId: string }[] = [];
  for (let day = 0; day < days; day += 1) {
    const date = new Date(Date.UTC(2099, 0, 5 + day)).toISOString().slice(0, 10);
    refs.push({ date, technicianId: 'tech-1' });
    for (let stop = 0; stop < perDay; stop += 1)
      stops.push({
        id: `d${day}-s${stop}`,
        sequence: day * perDay + stop,
        zone: '1',
        status: TbpStopStatus.PLANNED,
        inspectionType: InspectionType.OCCUPIED,
        onSiteMinutes: 30,
        scheduledOn: at(date),
        assignedTechnicianId: 'tech-1',
        positionInDay: null,
        driveSecondsForecast: null,
        propertywareBuilding: { latitude: 29.5 + day * 0.01 + stop * 0.001, longitude: -95.4 - stop * 0.002 },
      });
  }
  return { stops, refs };
}

function build(stops: Stop[]) {
  const dayRows = new Map<string, Day>();
  const dayKey = (date: Date, technicianId: string) => `${date.toISOString().slice(0, 10)}|${technicianId}`;
  const client = {
    tbpQuarterPlan: { findFirst: jest.fn().mockResolvedValue({ maxLegMinutes: 20 }) },
    tbpQuarterPlanStop: {
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          stops
            .filter(
              (stop) =>
                sameDay(stop.scheduledOn, where.scheduledOn) &&
                (!where.assignedTechnicianId || stop.assignedTechnicianId === where.assignedTechnicianId) &&
                (!where.status || (where.status as { in: TbpStopStatus[] }).in.includes(stop.status)) &&
                (!where.positionInDay || stop.positionInDay !== null),
            )
            .sort((left, right) => left.sequence - right.sequence),
        ),
      ),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<Stop> }) => {
        Object.assign(stops.find((stop) => stop.id === where.id)!, data);
        return Promise.resolve({});
      }),
    },
    tbpQuarterPlanAnchor: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    tbpQuarterPlanDay: {
      findUnique: jest.fn(({ where }: { where: { planId_technicianId_date: { technicianId: string; date: Date } } }) =>
        Promise.resolve(dayRows.get(dayKey(where.planId_technicianId_date.date, where.planId_technicianId_date.technicianId)) ?? null),
      ),
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          [...dayRows.values()]
            .filter((day) => sameDay(day.date, where.date) && (!where.measuredFor || day.measuredFor))
            .sort((left, right) => left.date.getTime() - right.date.getTime()),
        ),
      ),
      upsert: jest.fn(
        ({ where, create, update }: { where: { planId_technicianId_date: { technicianId: string; date: Date } }; create: Day; update: Day }) => {
          const key = dayKey(where.planId_technicianId_date.date, where.planId_technicianId_date.technicianId);
          const row = dayRows.has(key) ? { ...dayRows.get(key)!, ...update } : { ...create, id: `day-${key}` };
          dayRows.set(key, row);
          return Promise.resolve({ id: row.id });
        },
      ),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = { ...client, $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(client) } as unknown as PrismaService;
  /** Mapbox, answering any points; `elements` is what it would bill. */
  let elements = 0;
  const matrix = jest.fn(async (points: { latitude: number; longitude: number }[]) => {
    elements += points.length * points.length;
    const durations = points.map((from) =>
      points.map((to) => Math.round((Math.abs(from.latitude - to.latitude) + Math.abs(from.longitude - to.longitude)) * 20_000)),
    );
    return { durations, distances: durations.map((row) => row.map((seconds) => seconds * 15)) };
  });
  const service = new QuarterPlannerService(
    prisma,
    {} as TechnicianSkillsService,
    { matrix: jest.fn().mockResolvedValue(null) } as unknown as GoogleRoutesClient,
    { durations: jest.fn().mockResolvedValue(null) } as unknown as OsrmClient,
    { matrix } as unknown as MapboxDirectionsClient,
  );
  const orderOf = (date: string) =>
    stops
      .filter((stop) => stop.scheduledOn.getTime() === at(date).getTime())
      .sort((left, right) => left.positionInDay! - right.positionInDay!)
      .map((stop) => `${stop.id}:${stop.driveSecondsForecast}`);
  return { service, matrix, dayRows, orderOf, billed: () => elements };
}

describe('Optimize route measures a day only when its stops changed', () => {
  it('buys nothing the second time it is asked for the same day', async () => {
    const { stops, refs } = quarter(1, 9);
    const { service, matrix, orderOf } = build(stops);

    const [first] = await service.optimizeDays('org-1', 'plan-1', refs);
    expect(matrix).toHaveBeenCalledTimes(1);
    const order = orderOf(refs[0]!.date);

    const [second] = await service.optimizeDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(1);
    // The same day, said the same way: its order, each drive, and its totals.
    expect(orderOf(refs[0]!.date)).toEqual(order);
    expect(second).toMatchObject({
      changed: false,
      driveSecondsBefore: first!.driveSecondsAfter,
      driveSecondsAfter: first!.driveSecondsAfter,
      homeDriveSecondsAfter: first!.homeDriveSecondsAfter,
    });
  });

  it('a whole quarter asked for twice is bought once: 60 days of 9 stops, 6,000 elements and then none', async () => {
    const { stops, refs } = quarter(60, 9);
    const { service, matrix, billed } = build(stops);

    await service.optimizeDays('org-1', 'plan-1', refs);
    expect(matrix).toHaveBeenCalledTimes(60);
    // The office and nine stops: ten points, a hundred elements a day.
    expect(billed()).toBe(6_000);

    await service.optimizeDays('org-1', 'plan-1', refs);
    await service.optimizeDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(60);
    expect(billed()).toBe(6_000);
  });

  it('measures only the two days a visit moved between, of a quarter of 60', async () => {
    const { stops, refs } = quarter(60, 9);
    const { service, matrix, billed } = build(stops);
    await service.optimizeDays('org-1', 'plan-1', refs);
    matrix.mockClear();
    const before = billed();

    // One visit leaves the third day for the tenth.
    const moved = stops.find((stop) => stop.id === 'd2-s4')!;
    moved.scheduledOn = at(refs[9]!.date);
    await service.optimizeDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(2);
    // Nine points and eleven: 81 + 121.
    expect(billed() - before).toBe(202);
  });

  it('measures a day again when a property on it was placed somewhere else', async () => {
    const { stops, refs } = quarter(1, 5);
    const { service, matrix } = build(stops);
    await service.optimizeDays('org-1', 'plan-1', refs);

    stops[2]!.propertywareBuilding = { latitude: 29.9, longitude: -95.1 };
    await service.optimizeDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(2);
  });

  it('does not take a build’s measurement for its own: the build keeps to twenty minutes a leg, and this does not', async () => {
    const { stops, refs } = quarter(1, 5);
    const { service, matrix } = build(stops);

    await service.measureDays('org-1', 'plan-1', refs);
    await service.optimizeDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(2);
  });
});

describe('a planned day measured after an edit', () => {
  it('buys nothing when only how long a visit takes changed, and the day still says the new time inspecting', async () => {
    const { stops, refs } = quarter(1, 6);
    const { service, matrix, dayRows, orderOf } = build(stops);
    await service.measureDays('org-1', 'plan-1', refs);
    const order = orderOf(refs[0]!.date);
    const [day] = [...dayRows.values()];
    expect(day!.onSiteMinutes).toBe(180);

    stops[0]!.onSiteMinutes = 75;
    await service.measureDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(1);
    expect(orderOf(refs[0]!.date)).toEqual(order);
    expect([...dayRows.values()][0]!.onSiteMinutes).toBe(225);
  });

  it('is measured again when a visit joined it', async () => {
    const { stops, refs } = quarter(2, 4);
    const { service, matrix } = build(stops);
    await service.measureDays('org-1', 'plan-1', refs);
    expect(matrix).toHaveBeenCalledTimes(2);

    stops.find((stop) => stop.id === 'd0-s1')!.scheduledOn = at(refs[1]!.date);
    await service.measureDays('org-1', 'plan-1', refs);

    expect(matrix).toHaveBeenCalledTimes(4);
  });
});

describe('a visit moved onto a day from the map', () => {
  const user = { id: 'user-1', organizationId: 'org-1', permissions: [] } as unknown as AuthenticatedUser;

  it('has its two days measured once, by the move, and not by the edit first', async () => {
    const prisma = {
      tbpQuarterPlanDay: { findFirst: jest.fn().mockResolvedValue({ date: at('2099-01-06'), technicianId: 'tech-1' }) },
      tbpQuarterPlanStop: {
        findFirst: jest.fn().mockResolvedValue({
          scheduledOn: at('2099-01-05'),
          assignedTechnicianId: 'tech-1',
          inspectionId: null,
          inspection: null,
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const edits = { edit: jest.fn().mockResolvedValue({}) };
    const planner = { optimizeDays: jest.fn().mockResolvedValue([]) };
    const service = new PlanDayMoveService(
      prisma,
      edits as unknown as TbpStopEditService,
      {} as AdminService,
      planner as unknown as QuarterPlannerService,
    );

    await service.move(user, 'plan-1', 'day-1', 'stop-1');

    expect(edits.edit).toHaveBeenCalledWith(
      user,
      'stop-1',
      { scheduledOn: '2099-01-06', assignedTechnicianId: 'tech-1' },
      { measureDays: false },
    );
    expect(planner.optimizeDays).toHaveBeenCalledTimes(1);
    expect(planner.optimizeDays).toHaveBeenCalledWith('org-1', 'plan-1', [
      { date: '2099-01-05', technicianId: 'tech-1' },
      { date: '2099-01-06', technicianId: 'tech-1' },
    ]);
  });
});
