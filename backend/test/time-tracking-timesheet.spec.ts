import type { AuthenticatedUser } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { TimeTrackingService } from '../src/time-tracking/time-tracking.service';

/**
 * The timesheet and the correction.
 *
 * These turn a recorded trail into somebody's pay, so what they refuse to do
 * matters as much as what they do. The arithmetic behind them is pinned in
 * `shared/tests/time-segments.test.ts`; this is about the money, and about the
 * shape the office reads it in: one day, one row per property.
 */

const USER = {
  id: 'admin-1',
  organizationId: 'org-1',
  displayName: 'Coordinator',
  roles: [],
  permissions: [],
  principalType: 'USER',
} as unknown as AuthenticatedUser;

const DAY = '2026-10-06';
/** Ten in the morning in Texas, on that day. */
const START = Date.UTC(2026, 9, 6, 15, 0, 0);
const at = (minutes: number) => new Date(START + minutes * 60_000);

let next = 0;
const segment = (
  technicianId: string,
  category: string,
  fromMinutes: number,
  toMinutes: number,
  overrides: Record<string, unknown> = {},
) => ({
  id: `seg-${(next += 1)}`,
  technicianId,
  inspectionId: category === 'ONSITE' ? 'insp-1' : null,
  buildingId: category === 'ONSITE' ? 'b1' : null,
  category,
  startedAt: at(fromMinutes),
  endedAt: at(toMinutes),
  durationSeconds: (toMinutes - fromMinutes) * 60,
  quietSeconds: 0,
  distanceMeters: null,
  source: 'AUTOMATIC',
  adjustedAt: null,
  technician: { displayName: technicianId === 'tech-1' ? 'Moses' : 'Kevin' },
  building: category === 'ONSITE' ? { addressLine1: '1 Oak St' } : null,
  inspection: null,
  placeKind: null,
  placeName: null,
  placeAddress: null,
  placeCategory: null,
  placeLatitude: null,
  placeLongitude: null,
  ...overrides,
});

/** Another property, for the same technician. */
const ELSEWHERE = { buildingId: 'b2', inspectionId: 'insp-2', building: { addressLine1: '9 Elm Ct' } };

/** A visit as the timesheet reads it, booked on the day for tech-1 at 1 Oak St. */
const inspection = (overrides: Record<string, unknown> = {}) => ({
  id: 'insp-1',
  inspectionType: 'OCCUPIED',
  status: 'SCHEDULED',
  jobberVisitTitle: null,
  propertywareBuildingId: 'b1',
  scheduledAt: new Date(`${DAY}T00:00:00.000Z`),
  startedAt: null,
  submittedAt: null,
  assignments: [{ technicianId: 'tech-1' }],
  ...overrides,
});

const sheetHarness = (segments: unknown[], inspections: unknown[] = []) => {
  const findMany = jest.fn().mockResolvedValue(segments);
  const findInspections = jest.fn().mockResolvedValue(inspections);
  const prisma = {
    timeSegment: { findMany },
    inspection: { findMany: findInspections },
  } as unknown as PrismaService;
  return { service: new TimeTrackingService(prisma), findMany, findInspections };
};

describe('the timesheet', () => {
  it('totals each technician: on site, the drive, and the whole day', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 60),
      segment('tech-1', 'GENERAL', 60, 75),
      segment('tech-1', 'ONSITE', 75, 105, ELSEWHERE),
      segment('tech-2', 'ONSITE', 0, 120),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.totals.find((total) => total.technicianId === 'tech-1')).toMatchObject({
      onsiteSeconds: 5_400,
      drivingSeconds: 900,
      generalSeconds: 0,
      totalSeconds: 6_300,
    });
    // Sorted by who worked longest, which is the order a payroll run reads in.
    expect(sheet.totals[0]!.technicianId).toBe('tech-2');
  });

  /**
   * The office, 2026-10-06: one address showed as four rows on one day. It is
   * one visit -- the minutes outside the circle are general time, and the row
   * says how long of the visit was spent inside.
   */
  it('shows a property once a day however often the technician went in and out', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 20),
      segment('tech-1', 'GENERAL', 20, 23),
      segment('tech-1', 'ONSITE', 23, 40, { quietSeconds: 300 }),
      segment('tech-1', 'GENERAL', 40, 41),
      segment('tech-1', 'ONSITE', 41, 50),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits).toHaveLength(1);
    expect(sheet.visits[0]).toMatchObject({
      address: '1 Oak St',
      arrivedAt: at(0).toISOString(),
      leftAt: at(50).toISOString(),
      onsiteSeconds: (20 + 17 + 9) * 60,
      quietSeconds: 300,
      stays: 3,
    });
    expect(sheet.totals[0]!.drivingSeconds).toBe(4 * 60);
  });

  it('keeps two properties, and two technicians at one property, apart', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 30),
      segment('tech-1', 'ONSITE', 45, 90, ELSEWHERE),
      segment('tech-2', 'ONSITE', 0, 30),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits.map((visit) => `${visit.technician} ${visit.address}`)).toEqual([
      'Kevin 1 Oak St',
      'Moses 1 Oak St',
      'Moses 9 Elm Ct',
    ]);
  });

  /** A correction is merged against exactly these, so they must all be there. */
  it('lists every stretch behind a row', async () => {
    const first = segment('tech-1', 'ONSITE', 0, 20);
    const second = segment('tech-1', 'ONSITE', 25, 40);
    const { service } = sheetHarness([first, segment('tech-1', 'GENERAL', 20, 25), second]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.segmentIds).toEqual([first.id, second.id]);
  });

  /** Somebody paid from this is entitled to know which hours a person decided. */
  it('marks a visit with a corrected or hand-added stretch in it', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 20),
      segment('tech-1', 'ONSITE', 25, 40, { adjustedAt: at(100) }),
      segment('tech-1', 'ONSITE', 0, 30, { ...ELSEWHERE, source: 'MANUAL' }),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits.map((visit) => [visit.address, visit.adjusted, visit.addedByHand])).toEqual([
      ['1 Oak St', true, false],
      ['9 Elm Ct', false, true],
    ]);
  });

  /** A corrected stretch can run past a later one; the departure is the latest end. */
  it('takes the last departure, not the end of the last stretch to start', async () => {
    const { service } = sheetHarness([segment('tech-1', 'ONSITE', 0, 90), segment('tech-1', 'ONSITE', 30, 40)]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.leftAt).toBe(at(90).toISOString());
  });

  /** The oldest rows, from before the day was read whole, were the drive. */
  it('counts driving from older rows as the drive, and lists it as no visit', async () => {
    const { service } = sheetHarness([segment('tech-1', 'DRIVING', 0, 10), segment('tech-1', 'GENERAL', 10, 15)]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.totals[0]).toMatchObject({ drivingSeconds: 900, generalSeconds: 0 });
    expect(sheet.visits).toEqual([]);
  });

  /**
   * The office, 2026-12-10: a day with four hours of silent phone read as five
   * hours of driving. A silence is general time, and the drive is the rest.
   */
  it('counts a silence as general time, apart from the drive', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 15),
      segment('tech-1', 'DRIVING', 15, 24, { distanceMeters: 6_000 }),
      segment('tech-1', 'GENERAL', 24, 289, { quietSeconds: 265 * 60, distanceMeters: 8_000 }),
      segment('tech-1', 'ONSITE', 289, 326, ELSEWHERE),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.totals[0]).toMatchObject({
      onsiteSeconds: 52 * 60,
      drivingSeconds: 9 * 60,
      generalSeconds: 265 * 60,
      totalSeconds: 326 * 60,
    });
    expect(sheet.drives.map((drive) => [drive.kind, drive.distanceMeters])).toEqual([
      ['DRIVING', 6_000],
      ['GENERAL', 8_000],
    ]);
  });

  /**
   * A row read before the drive and the silence were split carries both, and a
   * day older than the trail cannot be read again to split it.
   */
  it('splits a row from before by the silence it carries', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 15),
      segment('tech-1', 'GENERAL', 15, 325, { quietSeconds: 283 * 60 }),
      segment('tech-1', 'ONSITE', 325, 362, ELSEWHERE),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.totals[0]).toMatchObject({ drivingSeconds: 27 * 60, generalSeconds: 283 * 60 });
    // Listed as the drive it mostly was, with its silence beside it.
    expect(sheet.drives[0]).toMatchObject({ kind: 'DRIVING', quietSeconds: 283 * 60, distanceMeters: null });
  });

  /** Rows written before a stretch had a property of its own. */
  it('falls back to the visit’s property for a row that names none', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 60, {
        buildingId: null,
        building: null,
        inspection: { propertywareBuilding: { addressLine1: '9 Elm Ct' } },
      }),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.address).toBe('9 Elm Ct');
  });

  /**
   * One Texas day, midnight to midnight there, whoever is asking. In October
   * Texas is five hours behind UTC.
   */
  it('reads one Texas day, inside the caller’s own organization', async () => {
    const { service, findMany } = sheetHarness([]);

    await service.timesheet(USER, { date: DAY, technicianId: 'tech-1' });

    expect(findMany.mock.calls[0]![0].where).toEqual({
      organizationId: 'org-1',
      technicianId: 'tech-1',
      startedAt: { gte: new Date('2026-10-06T05:00:00.000Z'), lt: new Date('2026-10-07T05:00:00.000Z') },
    });
  });

  it('refuses a day it cannot read', async () => {
    const { service } = sheetHarness([]);

    await expect(service.timesheet(USER, { date: 'last week' })).rejects.toThrow(/YYYY-MM-DD/);
  });
});

/**
 * A stop away from the properties (the office, 2026-10-17): its own figure in
 * the totals, so general time is the drive; and where it was only for the
 * people who may see a technician's position.
 */
describe('stops away from the properties', () => {
  const LOCATOR = { ...USER, permissions: ['inspections:read', 'technicians:locate'] } as unknown as AuthenticatedUser;
  const store = {
    placeKind: 'BUSINESS',
    placeName: 'The Home Depot',
    placeAddress: '1 Supply Rd, Houston',
    placeCategory: 'shop=doityourself',
    placeLatitude: 29.9,
    placeLongitude: -95.5,
  };
  const day = () => [
    segment('tech-1', 'ONSITE', 0, 60),
    segment('tech-1', 'GENERAL', 60, 70),
    segment('tech-1', 'STOP', 70, 95, store),
    segment('tech-1', 'GENERAL', 95, 105),
    segment('tech-1', 'ONSITE', 105, 135, ELSEWHERE),
  ];

  it('counts a stop on its own, apart from the drive, and in the day', async () => {
    const { service } = sheetHarness(day());

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.totals[0]).toMatchObject({
      onsiteSeconds: 90 * 60,
      drivingSeconds: 20 * 60,
      generalSeconds: 0,
      stopSeconds: 25 * 60,
      totalSeconds: 135 * 60,
    });
  });

  it('lists where and when for somebody who may see a technician’s position', async () => {
    const { service } = sheetHarness(day());

    const sheet = await service.timesheet(LOCATOR, { date: DAY });

    expect(sheet.stops).toEqual([
      {
        key: expect.any(String),
        technicianId: 'tech-1',
        technician: 'Moses',
        arrivedAt: at(70).toISOString(),
        leftAt: at(95).toISOString(),
        durationSeconds: 25 * 60,
        quietSeconds: 0,
        place: {
          kind: 'BUSINESS',
          name: 'The Home Depot',
          address: '1 Supply Rd, Houston',
          category: 'shop=doityourself',
        },
        latitude: 29.9,
        longitude: -95.5,
      },
    ]);
    // A stop is not a property: it never becomes a row of its own there.
    expect(sheet.visits).toHaveLength(2);
  });

  /** Left out rather than emptied: an empty list would say there were none. */
  it('tells nobody else where the technician stopped, only for how long', async () => {
    const { service } = sheetHarness(day());

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet).not.toHaveProperty('stops');
    expect(sheet.totals[0]!.stopSeconds).toBe(25 * 60);
  });

  it('says a stop has not been looked up yet rather than inventing a name', async () => {
    const { service } = sheetHarness([segment('tech-1', 'STOP', 0, 10, { placeLatitude: 29.9, placeLongitude: -95.5 })]);

    const sheet = await service.timesheet(LOCATOR, { date: DAY });

    expect(sheet.stops![0]!.place).toBeNull();
  });
});

/**
 * The office, 2026-11-04: "we should be able to determine the drive time".
 * Each stretch of general time, in order, with the rows it ran between.
 */
describe('the drive between places', () => {
  const LOCATOR = { ...USER, permissions: ['technicians:locate'] } as unknown as AuthenticatedUser;
  const visitKey = (building: string) => `tech-1:${building}:${DAY}`;

  it('names where each drive came from and went to: a property, a stop, the next property', async () => {
    const onsite = segment('tech-1', 'ONSITE', 0, 60);
    const toStore = segment('tech-1', 'GENERAL', 60, 72, { quietSeconds: 120 });
    const stop = segment('tech-1', 'STOP', 72, 95, { placeKind: 'BUSINESS', placeName: 'Corner Store' });
    const onward = segment('tech-1', 'GENERAL', 95, 104);
    const next = segment('tech-1', 'ONSITE', 104, 130, ELSEWHERE);
    const { service } = sheetHarness([onsite, toStore, stop, onward, next]);

    const sheet = await service.timesheet(LOCATOR, { date: DAY });

    expect(sheet.drives).toEqual([
      {
        key: toStore.id,
        technicianId: 'tech-1',
        technician: 'Moses',
        startedAt: at(60).toISOString(),
        endedAt: at(72).toISOString(),
        durationSeconds: 12 * 60,
        quietSeconds: 120,
        kind: 'DRIVING',
        distanceMeters: null,
        fromKey: visitKey('b1'),
        toKey: stop.id,
      },
      expect.objectContaining({ key: onward.id, fromKey: stop.id, toKey: visitKey('b2'), durationSeconds: 9 * 60 }),
    ]);
    // The rows they name are the rows on the sheet.
    expect(sheet.visits.map((visit) => visit.key)).toEqual([visitKey('b1'), visitKey('b2')]);
    expect(sheet.stops!.map((row) => row.key)).toEqual([stop.id]);
  });

  /** Out to the van and back is general time, but it is not a drive somewhere. */
  it('says a step out of the circle came back to the same property', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 20),
      segment('tech-1', 'GENERAL', 20, 23),
      segment('tech-1', 'ONSITE', 23, 40),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.drives).toEqual([expect.objectContaining({ fromKey: visitKey('b1'), toKey: visitKey('b1') })]);
  });

  it('keeps every technician’s drives to their own day', async () => {
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 20),
      segment('tech-1', 'GENERAL', 20, 30),
      segment('tech-2', 'ONSITE', 0, 15),
      segment('tech-2', 'GENERAL', 15, 25),
      segment('tech-2', 'ONSITE', 25, 40, ELSEWHERE),
      segment('tech-1', 'ONSITE', 30, 50, ELSEWHERE),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.drives.map(({ technicianId, fromKey, toKey }) => ({ technicianId, fromKey, toKey }))).toEqual([
      // Kevin sorts before Moses.
      { technicianId: 'tech-2', fromKey: `tech-2:b1:${DAY}`, toKey: `tech-2:b2:${DAY}` },
      { technicianId: 'tech-1', fromKey: visitKey('b1'), toKey: visitKey('b2') },
    ]);
  });

  /**
   * Somebody who may not see where a stop was learns only that the drive went
   * to one -- which the stop minutes in the totals already say.
   */
  it('gives the drives to everybody, and the stop behind them only to those who may see it', async () => {
    const stop = segment('tech-1', 'STOP', 70, 95, { placeKind: 'BUSINESS', placeName: 'Corner Store' });
    const { service } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 60),
      segment('tech-1', 'GENERAL', 60, 70),
      stop,
      segment('tech-1', 'GENERAL', 95, 100),
      segment('tech-1', 'ONSITE', 100, 120, ELSEWHERE),
    ]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.drives.map((drive) => drive.toKey)).toEqual([stop.id, visitKey('b2')]);
    expect(sheet).not.toHaveProperty('stops');
    expect(JSON.stringify(sheet)).not.toContain('Corner Store');
  });
});

describe('what each stop was for', () => {
  it('names every visit the technician had at the property that day, the filed one first', async () => {
    const { service } = sheetHarness(
      [segment('tech-1', 'ONSITE', 0, 60)],
      [
        inspection({ id: 'insp-0', inspectionType: 'HVAC' }),
        inspection({ jobberVisitTitle: '1 Oak St - Zone 4 - Q4 2026 Tenant Benefit Package' }),
      ],
    );

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobs).toEqual([
      { inspectionId: 'insp-1', type: 'OCCUPIED', benefitPackage: true, status: 'SCHEDULED' },
      { inspectionId: 'insp-0', type: 'HVAC', benefitPackage: false, status: 'SCHEDULED' },
    ]);
  });

  it('reads the office’s short "TBP" as the benefit package too', async () => {
    const { service } = sheetHarness(
      [segment('tech-1', 'ONSITE', 0, 60)],
      [inspection({ jobberVisitTitle: 'Q4 TBP Filter Change + Pest Control' })],
    );

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobs[0]!.benefitPackage).toBe(true);
  });

  /**
   * By the same rule that made the circle count: the technician's own visits
   * there, on the day. A colleague's visit, or one booked for another day,
   * is not what this technician was doing.
   */
  it('leaves out a colleague’s visit, and one on another day', async () => {
    const { service } = sheetHarness(
      [segment('tech-1', 'ONSITE', 0, 60, { inspectionId: null })],
      [
        inspection({ id: 'theirs', assignments: [{ technicianId: 'tech-2' }] }),
        inspection({ id: 'tomorrow', scheduledAt: new Date('2026-10-07T00:00:00.000Z') }),
        inspection({
          id: 'worked-today',
          scheduledAt: new Date('2026-10-05T00:00:00.000Z'),
          startedAt: at(10),
        }),
      ],
    );

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobs.map((job) => job.inspectionId)).toEqual(['worked-today']);
  });

  /** The page says "No visit booked" rather than guessing from the address. */
  it('lists no job when no visit matches', async () => {
    const { service } = sheetHarness([segment('tech-1', 'ONSITE', 0, 60, { inspectionId: null })], []);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobs).toEqual([]);
  });

  it('asks once for the whole sheet, inside the caller’s organization', async () => {
    const { service, findInspections } = sheetHarness([
      segment('tech-1', 'ONSITE', 0, 60),
      segment('tech-2', 'ONSITE', 0, 60, ELSEWHERE),
    ]);

    await service.timesheet(USER, { date: DAY });

    expect(findInspections).toHaveBeenCalledTimes(1);
    const where = findInspections.mock.calls[0]![0].where;
    expect(where.organizationId).toBe('org-1');
    expect(where.OR[0]).toMatchObject({
      propertywareBuildingId: { in: ['b1', 'b2'] },
      assignments: { some: { isCurrent: true, technicianId: { in: ['tech-1', 'tech-2'] } } },
    });
    expect(where.OR[1]).toEqual({ id: { in: ['insp-1', 'insp-2'] } });
  });

  it('does not ask at all for a day with no time at a property', async () => {
    const { service, findInspections } = sheetHarness([segment('tech-1', 'GENERAL', 0, 15)]);

    await service.timesheet(USER, { date: DAY });

    expect(findInspections).not.toHaveBeenCalled();
  });
});

describe('correcting the time at a property', () => {
  const first = segment('tech-1', 'ONSITE', 0, 20);
  const second = segment('tech-1', 'ONSITE', 25, 40);

  const correctHarness = (found: unknown[] = [first, second]) => {
    const tx = {
      timeAdjustment: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      timeSegment: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockResolvedValue({
          id: first.id,
          startedAt: at(0),
          endedAt: at(60),
          durationSeconds: 3_600,
        }),
      },
    };
    const rows = found as { technicianId: string; startedAt: Date }[];
    const audit = jest.fn().mockResolvedValue({});
    const prisma = {
      timeSegment: {
        findFirst: jest.fn().mockResolvedValue(rows[0] ?? null),
        findMany: jest.fn().mockResolvedValue(found),
      },
      auditLog: { create: audit },
      $transaction: jest.fn((run: (client: unknown) => Promise<unknown>) => run(tx)),
    } as unknown as PrismaService;
    const service = new TimeTrackingService(prisma);
    // Reading a day is exercised by its own spec; here it is the thing being
    // asked for, so it is stood in for.
    const read = jest
      .spyOn(service as unknown as { readDay: (...args: unknown[]) => Promise<unknown> }, 'readDay')
      .mockResolvedValue({});
    const again = jest.spyOn(service, 'recomputeDay').mockResolvedValue({
      day: DAY,
      technicianId: 'tech-1',
      changed: true,
      onsiteSeconds: 0,
      drivingSeconds: 0,
      generalSeconds: 0,
      stopSeconds: 0,
      fixesRead: 0,
      fixesDiscarded: 0,
    });
    return { service, tx, audit, prisma, read, again };
  };

  const correction = {
    segmentIds: [first.id, second.id],
    startedAt: at(0).toISOString(),
    endedAt: at(60).toISOString(),
    reason: 'Technician was on site; the phone was in the van.',
  };

  /** One row on the timesheet, one stretch after it is corrected. */
  it('makes every stretch behind the row one stretch, from here to here', async () => {
    const { service, tx } = correctHarness();

    await service.correctVisit(USER, correction);

    expect(tx.timeSegment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: first.id },
        data: expect.objectContaining({ startedAt: at(0), endedAt: at(60), durationSeconds: 3_600 }),
      }),
    );
    expect(tx.timeSegment.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', id: { in: [second.id] } },
    });
  });

  /** The original is kept, not overwritten. That is the whole point. */
  it('writes down what the whole visit said before, and why it changed', async () => {
    const { service, tx } = correctHarness();

    await service.correctVisit(USER, correction);

    expect(tx.timeAdjustment.create.mock.calls[0]![0].data).toMatchObject({
      segmentId: first.id,
      adminId: 'admin-1',
      beforeStartedAt: at(0),
      beforeEndedAt: at(40),
      beforeDurationSeconds: (20 + 15) * 60,
      afterDurationSeconds: 3_600,
      reason: correction.reason,
    });
  });

  /** A stretch that was corrected before keeps its history when it is merged away. */
  it('moves earlier corrections of the merged stretches onto the one that stays', async () => {
    const { service, tx } = correctHarness();

    await service.correctVisit(USER, correction);

    expect(tx.timeAdjustment.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', segmentId: { in: [second.id] } },
      data: { segmentId: first.id },
    });
  });

  /**
   * And the stretch is marked, so the next reading leaves the decision alone.
   * Without this the correction would last until the trail was next re-read.
   */
  it('marks the stretch so a later reading cannot undo the decision', async () => {
    const { service, tx } = correctHarness();

    await service.correctVisit(USER, correction);

    expect(tx.timeSegment.update.mock.calls[0]![0].data.adjustedAt).toBeInstanceOf(Date);
  });

  /**
   * A visit made longer covers minutes the trail had called general time.
   * Those rows have to give way, now, or the minutes are on the sheet twice.
   */
  it('reads the technician’s day again, as the person who made the correction', async () => {
    const { service, read, again } = correctHarness();

    await service.correctVisit(USER, correction);

    expect(read).toHaveBeenCalledWith('org-1', 'tech-1', DAY, USER);
    expect(again).not.toHaveBeenCalled();
  });

  it('reads the other day too when the correction moves the visit onto it', async () => {
    const { service, again } = correctHarness();

    await service.correctVisit(USER, {
      ...correction,
      startedAt: '2026-10-07T14:00:00.000Z',
      endedAt: '2026-10-07T15:00:00.000Z',
    });

    expect(again).toHaveBeenCalledWith('org-1', 'tech-1', '2026-10-07', USER);
  });

  it('still saves the correction when the day could not be read again', async () => {
    const { service, read } = correctHarness();
    read.mockRejectedValue(new Error('database unreachable'));

    await expect(service.correctVisit(USER, correction)).resolves.toMatchObject({
      adjusted: true,
      durationSeconds: 3_600,
    });
  });

  it('only finds stretches inside the caller’s own organization', async () => {
    const { service, prisma } = correctHarness();

    await service.correctVisit(USER, correction);

    const lookups = prisma.timeSegment as unknown as { findFirst: jest.Mock; findMany: jest.Mock };
    expect(lookups.findFirst.mock.calls[0]![0].where.organizationId).toBe('org-1');
    expect(lookups.findMany.mock.calls[0]![0].where.organizationId).toBe('org-1');
  });

  /** The sweep may have rewritten the visit since the page loaded it. */
  it('refuses when a stretch behind the row has gone, rather than correcting half a visit', async () => {
    const { service, tx } = correctHarness([first]);

    await expect(service.correctVisit(USER, correction)).rejects.toThrow(/Refresh the page/);
    expect(tx.timeSegment.update).not.toHaveBeenCalled();
  });

  it('refuses stretches that are not one technician’s time at one property', async () => {
    const elsewhere = segment('tech-1', 'ONSITE', 25, 40, ELSEWHERE);
    const between = segment('tech-1', 'GENERAL', 20, 25);
    const someoneElse = segment('tech-2', 'ONSITE', 25, 40);

    for (const odd of [elsewhere, between, someoneElse]) {
      const { service } = correctHarness([first, odd]);
      await expect(service.correctVisit(USER, { ...correction, segmentIds: [first.id, odd.id] })).rejects.toThrow(
        /not one technician’s time at one property/,
      );
    }
  });

  it('refuses a visit that would end before it starts', async () => {
    const { service } = correctHarness();

    await expect(
      service.correctVisit(USER, { ...correction, startedAt: correction.endedAt, endedAt: correction.startedAt }),
    ).rejects.toThrow(/end after it starts/);
  });

  /** The reason is not audited: it is the technician's business as much as the office's. */
  it('audits the change in seconds and not the reason', async () => {
    const { service, audit } = correctHarness();

    await service.correctVisit(USER, { ...correction, reason: 'A private note.' });

    expect(audit.mock.calls[0]![0].data).toMatchObject({
      action: 'TIME_VISIT_CORRECTED',
      actorUserId: 'admin-1',
      metadata: { beforeSeconds: 2_100, afterSeconds: 3_600, stretchesMerged: 2 },
    });
  });
});

/**
 * A Jobber visit counts as on site (2026-12-10), and a row whose property the
 * app has no job at says what Jobber had them there for.
 */
describe('what a row was for, by Jobber', () => {
  const jobberHarness = (segments: unknown[], places: unknown[], inspections: unknown[] = []) => {
    const prisma = {
      timeSegment: { findMany: jest.fn().mockResolvedValue(segments) },
      inspection: { findMany: jest.fn().mockResolvedValue(inspections) },
    } as unknown as PrismaService;
    const jobberPlacesOn = jest.fn().mockResolvedValue(new Map([['tech-1', places]]));
    return { service: new TimeTrackingService(prisma, { jobberPlacesOn } as never), jobberPlacesOn };
  };
  const place = (overrides: Record<string, unknown> = {}) => ({
    jobberVisitId: 'jv-1',
    inspectionId: null,
    buildingId: 'b1',
    title: 'General Maintenance',
    jobNumber: '21257',
    completed: true,
    ...overrides,
  });

  it('names the Jobber visit behind a row with no job here', async () => {
    const { service } = jobberHarness([segment('tech-1', 'ONSITE', 0, 55, { inspectionId: null })], [place()]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobber).toEqual([{ title: 'General Maintenance', jobNumber: '21257', completed: true }]);
  });

  it('does not name a Jobber visit twice when it is the row’s own job', async () => {
    const { service } = jobberHarness(
      [segment('tech-1', 'ONSITE', 0, 55)],
      [place({ inspectionId: 'insp-1' })],
      [
        {
          id: 'insp-1',
          inspectionType: 'HVAC',
          status: 'COMPLETED',
          jobberVisitTitle: null,
          propertywareBuildingId: 'b1',
          scheduledAt: new Date(`${DAY}T00:00:00.000Z`),
          startedAt: null,
          submittedAt: null,
          assignments: [{ technicianId: 'tech-1' }],
        },
      ],
    );

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobber).toEqual([]);
  });

  it('leaves out a Jobber visit at another property', async () => {
    const { service } = jobberHarness([segment('tech-1', 'ONSITE', 0, 55)], [place({ buildingId: 'b9' })]);

    const sheet = await service.timesheet(USER, { date: DAY });

    expect(sheet.visits[0]!.jobber).toEqual([]);
  });
});

/** The week view, to set beside the cameras' shifts (2026-12-30). */
describe('the timesheet’s week', () => {
  it('is Sunday to Saturday whatever day of it was asked for, in one read', async () => {
    const { service, findMany } = sheetHarness([]);
    const days = ['2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10'];
    for (const date of [days[0]!, DAY, days[6]!]) expect((await service.week(USER, { date })).days).toEqual(days);
    expect(findMany).toHaveBeenCalledTimes(3);
    expect(findMany.mock.calls[1][0].where).toEqual({
      organizationId: 'org-1',
      startedAt: { gte: new Date('2026-10-04T05:00:00.000Z'), lt: new Date('2026-10-11T05:00:00.000Z') },
    });
  });

  it('keeps its seven days across the clocks going back', async () => {
    const { service, findMany } = sheetHarness([]);
    const week = await service.week(USER, { date: '2026-11-01' });
    expect([week.days[0], week.days[6]]).toEqual(['2026-11-01', '2026-11-07']);
    expect(findMany.mock.calls[0][0].where.startedAt).toEqual({ gte: new Date('2026-11-01T05:00:00.000Z'), lt: new Date('2026-11-08T06:00:00.000Z') });
  });

  it('adds up to each day’s own page, first arrival to last departure', async () => {
    const segments = [
      segment('tech-1', 'ONSITE', 0, 60),
      segment('tech-1', 'GENERAL', 60, 75, { quietSeconds: 300 }),
      segment('tech-1', 'ONSITE', 75, 200, ELSEWHERE),
      segment('tech-1', 'ONSITE', 90, 100),
      segment('tech-2', 'ONSITE', 10, 30),
      segment('tech-1', 'ONSITE', 24 * 60, 24 * 60 + 45),
    ];
    const { service } = sheetHarness(segments);
    const week = await service.week(USER, { date: DAY });
    expect(week.technicians.map((technician) => technician.technician)).toEqual(['Kevin', 'Moses']);
    const moses = week.technicians[1]!;
    expect(Object.keys(moses.days)).toEqual([DAY, '2026-10-07']);
    expect(moses.days[DAY]).toMatchObject({ arrivedAt: at(0).toISOString(), leftAt: at(200).toISOString() });

    const { service: oneDay } = sheetHarness(segments.slice(0, 5));
    const sheet = await oneDay.timesheet(USER, { date: DAY });
    for (const total of sheet.totals)
      expect(week.technicians.find((technician) => technician.technicianId === total.technicianId)!.days[DAY]!.totalSeconds).toBe(total.totalSeconds);
  });

  it('refuses a day that is not one', async () => {
    const { service } = sheetHarness([]);
    for (const date of ['last week', '2026-13-40']) await expect(service.week(USER, { date })).rejects.toMatchObject({ code: 'BAD_DATES' });
  });
});
