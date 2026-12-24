import { DriveTimeSource, InspectionType, TbpPlanStatus, TbpStopStatus } from '@prisma/client';

import type { TechnicianSkillsService } from '../src/admin/technician-skills.service';
import type { AuthenticatedUser } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { PlanStartService, slideDays } from '../src/planning/plan-start.service';
import type { QuarterPlannerService } from '../src/planning/quarter-planner.service';

/**
 * Moving the first day of a quarter's plan (the office, 2026-12-19: "we should
 * have an option if we want to publish this TBP ... full control to the date
 * ... move the date start, it should have no problem"). The days stay as they
 * were reviewed -- same visits, same order, same technician -- and only their
 * dates change. People, places and ids invented.
 */

const USER = {
  id: 'coordinator-1',
  authUserId: 'auth-1',
  organizationId: 'org-1',
  displayName: 'Coordinator',
  roles: [],
  permissions: ['planning:publish'],
  principalType: 'USER',
} as unknown as AuthenticatedUser;

const on = (date: string) => new Date(`${date}T00:00:00.000Z`);
const iso = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

interface Stop {
  id: string;
  status: TbpStopStatus;
  inspectionId: string | null;
  scheduledOn: Date | null;
  assignedTechnicianId: string | null;
  inspectionType: InspectionType;
  scheduleOverriddenAt: Date | null;
  technicianOverriddenAt: Date | null;
}

interface Day {
  date: Date;
  technicianId: string;
  departureAssumedAt: Date | null;
  durationSource: DriveTimeSource | null;
  measuredFor: string | null;
  dateChosen: boolean;
}

/** Two visits on a day, named for it, so a test can say which day's visits went where. */
const visits = (date: string, technicianId = 'moses', overrides: Partial<Stop> = {}): Stop[] =>
  ['a', 'b'].map((letter) => ({
    id: `${technicianId}:${date}:${letter}`,
    status: TbpStopStatus.PLANNED,
    inspectionId: null,
    scheduledOn: on(date),
    assignedTechnicianId: technicianId,
    inspectionType: InspectionType.OCCUPIED,
    scheduleOverriddenAt: null,
    technicianOverriddenAt: null,
    ...overrides,
  }));

const byHand = { scheduleOverriddenAt: on('2026-12-10'), technicianOverriddenAt: on('2026-12-10') };

/**
 * The plan's tables, held in memory. The day's unique index is kept -- one day
 * for each technician and date -- because sliding a quarter writes its days over
 * each other's dates, and Postgres refuses that a row at a time.
 */
function harness(
  stops: Stop[],
  options: {
    plan?: Record<string, unknown>;
    anchors?: { inspectionId: string; date: string; technicianId: string }[];
    inspections?: {
      id: string;
      date: string;
      technicianId: string;
      type?: InspectionType;
      planId?: string;
    }[];
    /** Days somebody is not qualified for, `technician:date`. */
    unqualified?: string[];
    daySource?: DriveTimeSource;
    /** Dates the office chose for a group in the Rebuild dialog. */
    chosen?: string[];
    /** Day rows with no visit of the plan on them. */
    extraDays?: { date: string; technicianId: string }[];
  } = {},
) {
  const plan = {
    id: 'plan-1',
    organizationId: 'org-1',
    status: TbpPlanStatus.DRAFT as TbpPlanStatus,
    quarterYear: 2027,
    quarterNumber: 1,
    holidays: [] as string[],
    startsOn: on('2026-12-17') as Date | null,
    useMondays: false,
    jobberUnassigned: false,
    ...options.plan,
  };
  const keys = new Set(
    stops
      .filter((stop) => stop.scheduledOn && stop.assignedTechnicianId)
      .map((stop) => `${iso(stop.scheduledOn)}|${stop.assignedTechnicianId}`),
  );
  const days: Day[] = [
    ...[...keys].map((key) => ({ date: key.split('|')[0]!, technicianId: key.split('|')[1]! })),
    ...(options.extraDays ?? []),
  ].map(({ date, technicianId }) => ({
    date: on(date),
    technicianId,
    departureAssumedAt: null,
    durationSource: options.daySource ?? DriveTimeSource.MAPBOX_FREE_FLOW,
    measuredFor: `${technicianId}:${date}`,
    dateChosen: options.chosen?.includes(date) ?? false,
  }));
  let anchors = (options.anchors ?? []).map((anchor) => ({ ...anchor, date: on(anchor.date) }));
  const audits: Record<string, unknown>[] = [];
  /** A visit somebody else moves while this runs: the stop its next write no longer finds where it was. */
  let interrupt: (() => void) | null = null;

  const client = {
    tbpQuarterPlan: {
      findFirst: jest.fn(({ where }: { where: { id: string; organizationId: string } }) =>
        Promise.resolve(
          where.id === plan.id && where.organizationId === plan.organizationId ? { ...plan } : null,
        ),
      ),
      updateMany: jest.fn(
        ({ where, data }: { where: { status: TbpPlanStatus }; data: Record<string, unknown> }) => {
          if (where.status !== plan.status) return Promise.resolve({ count: 0 });
          Object.assign(plan, data);
          return Promise.resolve({ count: 1 });
        },
      ),
    },
    tbpQuarterPlanStop: {
      findMany: jest.fn(() =>
        Promise.resolve(
          stops
            .filter((stop) => stop.scheduledOn && stop.status !== TbpStopStatus.EXCLUDED)
            .map((stop) => ({ ...stop })),
        ),
      ),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: {
            scheduledOn: Date;
            assignedTechnicianId: string | null;
            inspectionId: null;
            status: { in: TbpStopStatus[] };
          };
          data: { scheduledOn: Date };
        }) => {
          interrupt?.();
          const found = stops.filter(
            (stop) =>
              stop.scheduledOn?.getTime() === where.scheduledOn.getTime() &&
              stop.assignedTechnicianId === where.assignedTechnicianId &&
              stop.inspectionId === where.inspectionId &&
              where.status.in.includes(stop.status),
          );
          for (const stop of found) Object.assign(stop, data);
          return Promise.resolve({ count: found.length });
        },
      ),
    },
    tbpQuarterPlanDay: {
      findMany: jest.fn(() => Promise.resolve(days.map((day) => ({ ...day })))),
      updateMany: jest.fn(
        ({ where, data }: { where: { technicianId: string; date: Date }; data: Partial<Day> }) => {
          const found = days.filter(
            (day) =>
              day.technicianId === where.technicianId &&
              day.date.getTime() === where.date.getTime(),
          );
          for (const day of found) {
            const taken =
              data.date &&
              days.some(
                (other) =>
                  other !== day &&
                  other.technicianId === day.technicianId &&
                  other.date.getTime() === data.date!.getTime(),
              );
            if (taken)
              return Promise.reject(
                new Error(`Unique constraint failed on ${day.technicianId} ${iso(data.date!)}`),
              );
            Object.assign(day, data);
          }
          return Promise.resolve({ count: found.length });
        },
      ),
    },
    tbpQuarterPlanAnchor: {
      findMany: jest.fn(() => Promise.resolve(anchors.map((anchor) => ({ ...anchor })))),
      deleteMany: jest.fn(({ where }: { where: { technicianId: string; date: Date } }) => {
        anchors = anchors.filter(
          (anchor) =>
            !(
              anchor.technicianId === where.technicianId &&
              anchor.date.getTime() === where.date.getTime()
            ),
        );
        return Promise.resolve({ count: 1 });
      }),
    },
    inspection: {
      findMany: jest.fn(() =>
        Promise.resolve(
          (options.inspections ?? []).map((inspection) => ({
            id: inspection.id,
            inspectionType: inspection.type ?? InspectionType.OCCUPIED,
            scheduledAt: on(inspection.date),
            assignments: [{ technicianId: inspection.technicianId }],
            tbpPlanStop: inspection.planId ? { planId: inspection.planId } : null,
          })),
        ),
      ),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(audits.push(data)),
      ),
    },
  };
  /** Rolled back on a throw, as Postgres does: half a quarter moved would be the worst of both. */
  const $transaction = jest.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    const before = {
      stops: stops.map((stop) => ({ ...stop })),
      days: days.map((day) => ({ ...day })),
      plan: { ...plan },
      anchors,
    };
    try {
      return await work(client);
    } catch (error) {
      stops.forEach((stop, index) => Object.assign(stop, before.stops[index]));
      days.forEach((day, index) => Object.assign(day, before.days[index]));
      Object.assign(plan, before.plan);
      anchors = before.anchors;
      throw error;
    }
  });
  const technicianIds = [...new Set(stops.map((stop) => stop.assignedTechnicianId!))];
  const skills = {
    qualificationCalendar: jest.fn(
      (_organizationId: string, _type: InspectionType, dates: readonly Date[]) =>
        Promise.resolve(
          new Map(
            dates.map((date) => [
              iso(date)!,
              technicianIds
                .filter((id) => !(options.unqualified ?? []).includes(`${id}:${iso(date)}`))
                .map((technicianId) => ({ technicianId })),
            ]),
          ),
        ),
    ),
  };
  const planner = { measureDays: jest.fn().mockResolvedValue(undefined) };
  const service = new PlanStartService(
    { ...client, $transaction } as unknown as PrismaService,
    skills as unknown as TechnicianSkillsService,
    planner as unknown as QuarterPlannerService,
  );
  return {
    service,
    plan,
    client,
    planner,
    audits,
    /** Where each day's visits are now: the day they were on first, and the day they are on. */
    moved: () =>
      Object.fromEntries(
        stops
          .filter((stop) => stop.id.endsWith(':a'))
          .map((stop) => [stop.id.split(':').slice(0, 2).join(':'), iso(stop.scheduledOn)]),
      ),
    days: () => days.map((day) => `${day.technicianId}:${iso(day.date)}`).sort(),
    dayRows: days,
    anchors: () => anchors.map((anchor) => `${anchor.technicianId}:${iso(anchor.date)}`),
    interruptWith: (work: () => void) => {
      interrupt = () => {
        interrupt = null;
        work();
      };
    },
  };
}

beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'],
  });
  // Friday 18 December 2026, 3:21 PM in Texas.
  jest.setSystemTime(new Date('2026-12-18T21:21:00.000Z'));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('sliding days onto the days open', () => {
  it('keeps their order, and everybody who was out together out together', () => {
    const { moves, unfit } = slideDays(
      [
        { date: '2027-01-06', technicianId: 'moses' },
        { date: '2027-01-05', technicianId: 'moses' },
        { date: '2027-01-05', technicianId: 'kevin' },
      ],
      ['2027-01-12', '2027-01-13', '2027-01-14'],
      // Kevin has a move-out on the 12th, so the day the two of them shared waits for the 13th.
      (day, date) => !(day.technicianId === 'kevin' && date === '2027-01-12'),
    );

    expect(moves.map(({ day, to }) => [day.technicianId, day.date, to])).toEqual([
      ['moses', '2027-01-05', '2027-01-13'],
      ['kevin', '2027-01-05', '2027-01-13'],
      ['moses', '2027-01-06', '2027-01-14'],
    ]);
    expect(unfit).toEqual([]);
  });

  it('says which days are left over when there are not enough', () => {
    const { moves, unfit } = slideDays(
      [
        { date: '2027-03-01', technicianId: 'moses' },
        { date: '2027-03-02', technicianId: 'moses' },
      ],
      ['2027-03-31'],
      () => true,
    );

    expect(moves).toHaveLength(1);
    expect(unfit.map((day) => day.date)).toEqual(['2027-03-02']);
  });
});

describe('moving the first day of a draft', () => {
  it('moves every day in order from the new start, past weekends, holidays and the Mondays kept free', async () => {
    const plan = harness([
      ...visits('2026-12-17'),
      ...visits('2026-12-18'),
      ...visits('2026-12-22'),
      ...visits('2026-12-23'),
      ...visits('2026-12-24'),
    ]);

    const result = await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-14' });

    // Thursday the 14th, Friday the 15th; Monday the 18th is a holiday; then Tuesday on.
    expect(plan.moved()).toEqual({
      'moses:2026-12-17': '2027-01-14',
      'moses:2026-12-18': '2027-01-15',
      'moses:2026-12-22': '2027-01-19',
      'moses:2026-12-23': '2027-01-20',
      'moses:2026-12-24': '2027-01-21',
    });
    expect(plan.days()).toEqual([
      'moses:2027-01-14',
      'moses:2027-01-15',
      'moses:2027-01-19',
      'moses:2027-01-20',
      'moses:2027-01-21',
    ]);
    // The plan's own start, so the calendar, the Mondays and the next rebuild go by it.
    expect(iso(plan.plan.startsOn)).toBe('2027-01-14');
    expect(result).toMatchObject({
      planId: 'plan-1',
      moved: 5,
      days: 5,
      visits: 10,
      first: '2027-01-14',
      last: '2027-01-21',
    });
    // Nothing was measured: the road does not change with the date.
    expect(plan.planner.measureDays).not.toHaveBeenCalled();
  });

  it('moves them earlier as well, each onto a day another is leaving', async () => {
    const plan = harness(
      [...visits('2027-01-06'), ...visits('2027-01-07'), ...visits('2027-01-08')],
      {
        plan: { startsOn: on('2027-01-06') },
      },
    );

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({
      'moses:2027-01-06': '2027-01-05',
      'moses:2027-01-07': '2027-01-06',
      'moses:2027-01-08': '2027-01-07',
    });
    expect(iso(plan.plan.startsOn)).toBe('2027-01-05');
  });

  it('moves them one day later, each onto the day the next one has', async () => {
    const plan = harness(
      [...visits('2027-01-05'), ...visits('2027-01-06'), ...visits('2027-01-07')],
      {
        plan: { startsOn: on('2027-01-05') },
      },
    );

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-06' });

    expect(plan.moved()).toEqual({
      'moses:2027-01-05': '2027-01-06',
      'moses:2027-01-06': '2027-01-07',
      'moses:2027-01-07': '2027-01-08',
    });
  });

  it('keeps the quarter’s own first day as no start of its own', async () => {
    const plan = harness(visits('2027-01-05'), { plan: { startsOn: on('2027-01-05') } });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-01', useMondays: true });

    expect(plan.plan.startsOn).toBeNull();
    // New Year's Day is a holiday, so the first visit day is the Monday after.
    expect(plan.moved()).toEqual({ 'moses:2027-01-05': '2027-01-04' });
    expect(plan.plan.useMondays).toBe(true);
  });

  it('changes nothing when the start is the one it has', async () => {
    const plan = harness([...visits('2027-01-05'), ...visits('2027-01-08')], {
      plan: { startsOn: on('2027-01-01') },
    });

    const result = await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(result.moved).toBe(0);
    // The gap between the two is somebody's: it is not closed up by asking for the same start.
    expect(plan.moved()).toEqual({
      'moses:2027-01-05': '2027-01-05',
      'moses:2027-01-08': '2027-01-08',
    });
    expect(plan.client.tbpQuarterPlan.updateMany).not.toHaveBeenCalled();
    expect(plan.audits).toEqual([]);
  });

  it('keeps a crew together day for day', async () => {
    const plan = harness([
      ...visits('2026-12-17', 'moses'),
      ...visits('2026-12-17', 'kevin'),
      ...visits('2026-12-18', 'moses'),
      ...visits('2026-12-18', 'kevin'),
    ]);

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({
      'moses:2026-12-17': '2027-01-05',
      'kevin:2026-12-17': '2027-01-05',
      'moses:2026-12-18': '2027-01-06',
      'kevin:2026-12-18': '2027-01-06',
    });
  });

  it('writes who moved it, from when to when', async () => {
    const plan = harness(visits('2026-12-17'));

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.audits).toEqual([
      expect.objectContaining({
        action: 'TBP_PLAN_START_MOVED',
        entityType: 'TbpQuarterPlan',
        entityId: 'plan-1',
        organizationId: 'org-1',
        metadata: expect.objectContaining({
          previousStartsOn: '2026-12-17',
          previousUseMondays: false,
          quarter: 'Q1 2027',
          startsOn: '2027-01-05',
          from: '2026-12-17',
          to: '2027-01-05',
          days: 1,
          visits: 2,
        }),
      }),
    ]);
  });

  it('asks again for a day timed against its own morning’s traffic, and keeps a road time that is any day’s', async () => {
    const google = harness(visits('2026-12-17'), {
      daySource: DriveTimeSource.GOOGLE_TRAFFIC_AWARE,
    });
    await google.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });
    expect(google.dayRows[0]!.measuredFor).toBeNull();

    const mapbox = harness(visits('2026-12-17'));
    await mapbox.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });
    expect(mapbox.dayRows[0]!.measuredFor).toBe('moses:2026-12-17');
    // Nine in the morning in Texas, on the day it is now.
    expect(mapbox.dayRows[0]!.departureAssumedAt).toEqual(new Date('2027-01-05T15:00:00.000Z'));
  });
});

describe('what stays where it is', () => {
  it('leaves a day built around a move-out on its date, and goes around it', async () => {
    const plan = harness(
      [...visits('2026-12-17'), ...visits('2027-01-06'), ...visits('2027-01-07')],
      {
        anchors: [{ inspectionId: 'move-out', date: '2027-01-06', technicianId: 'moses' }],
        inspections: [
          {
            id: 'move-out',
            date: '2027-01-06',
            technicianId: 'moses',
            type: InspectionType.MOVE_OUT,
          },
        ],
      },
    );

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({
      'moses:2026-12-17': '2027-01-05',
      'moses:2027-01-06': '2027-01-06',
      'moses:2027-01-07': '2027-01-07',
    });
    expect(plan.anchors()).toEqual(['moses:2027-01-06']);
    expect(plan.planner.measureDays).not.toHaveBeenCalled();
  });

  it('moves a move-out day’s visits when the start passes it, and measures them without the move-out', async () => {
    const plan = harness(visits('2026-12-22'), {
      anchors: [{ inspectionId: 'move-out', date: '2026-12-22', technicianId: 'moses' }],
      inspections: [
        {
          id: 'move-out',
          date: '2026-12-22',
          technicianId: 'moses',
          type: InspectionType.MOVE_OUT,
        },
      ],
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({ 'moses:2026-12-22': '2027-01-05' });
    expect(plan.anchors()).toEqual([]);
    expect(plan.planner.measureDays).toHaveBeenCalledTimes(1);
    expect(plan.planner.measureDays).toHaveBeenCalledWith('org-1', 'plan-1', [
      { date: '2027-01-05', technicianId: 'moses' },
    ]);
  });

  /**
   * The dates are saved before the road is measured. Failing the request then
   * would tell the office nothing had moved, and hold a publish that can go on.
   */
  it('has moved even when a day cannot be measured again, and leaves that day to be measured next time', async () => {
    const plan = harness(visits('2026-12-22'), {
      anchors: [{ inspectionId: 'move-out', date: '2026-12-22', technicianId: 'moses' }],
      inspections: [
        {
          id: 'move-out',
          date: '2026-12-22',
          technicianId: 'moses',
          type: InspectionType.MOVE_OUT,
        },
      ],
    });
    plan.planner.measureDays.mockRejectedValue(new Error('No connection'));

    await expect(
      plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' }),
    ).resolves.toMatchObject({ moved: 1 });

    expect(plan.moved()).toEqual({ 'moses:2026-12-22': '2027-01-05' });
    expect(plan.dayRows[0]).toMatchObject({ date: on('2027-01-05'), measuredFor: null });
  });

  it('puts no day on the date of a move-out its technician has', async () => {
    const plan = harness(visits('2026-12-17'), {
      inspections: [
        {
          id: 'move-out',
          date: '2027-01-05',
          technicianId: 'moses',
          type: InspectionType.MOVE_OUT,
        },
      ],
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({ 'moses:2026-12-17': '2027-01-06' });
  });

  it('leaves a day placed by hand, unless the start passes it', async () => {
    const stops = () => [
      ...visits('2026-12-17'),
      ...visits('2027-01-06', 'moses', byHand),
      ...visits('2027-01-07'),
    ];

    const before = harness(stops());
    await before.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });
    expect(before.moved()).toEqual({
      'moses:2026-12-17': '2027-01-05',
      'moses:2027-01-06': '2027-01-06',
      'moses:2027-01-07': '2027-01-07',
    });

    const after = harness(stops());
    await after.service.move(USER, 'plan-1', { startsOn: '2027-01-12' });
    expect(after.moved()).toEqual({
      'moses:2026-12-17': '2027-01-12',
      'moses:2027-01-06': '2027-01-13',
      'moses:2027-01-07': '2027-01-14',
    });
  });

  /** Nobody chose the day it lands on, so the next build is free to move it: pinned there, it would stay for good. */
  /** The office, 2026-12-24: a date clicked for a group in the Rebuild dialog is the group's. */
  it('leaves a group on the date chosen for it, unless the start passes it', async () => {
    const stops = () => [...visits('2026-12-17'), ...visits('2027-01-06'), ...visits('2027-01-07')];
    const before = harness(stops(), { chosen: ['2027-01-06'] });
    const preview = await before.service.preview('org-1', 'plan-1', { startsOn: '2027-01-05' });
    expect(preview.kept.placedByHand).toBe(1);
    await before.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });
    expect(before.moved()).toEqual({
      'moses:2026-12-17': '2027-01-05',
      'moses:2027-01-06': '2027-01-06',
      'moses:2027-01-07': '2027-01-07',
    });
    expect(before.dayRows.map((day) => day.dateChosen).filter(Boolean)).toHaveLength(1);

    const after = harness(stops(), { chosen: ['2027-01-06'] });
    await after.service.move(USER, 'plan-1', { startsOn: '2027-01-12' });
    expect(after.moved()).toEqual({
      'moses:2026-12-17': '2027-01-12',
      'moses:2027-01-06': '2027-01-13',
      'moses:2027-01-07': '2027-01-14',
    });
    // No longer on a date anybody chose.
    expect(after.dayRows.some((day) => day.dateChosen)).toBe(false);
  });

  it('does not call a day somebody’s own once the start has moved it', async () => {
    const stops = visits('2027-01-06', 'moses', byHand);
    const plan = harness(stops);

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-12' });

    expect(stops.map((stop) => stop.scheduleOverriddenAt)).toEqual([null, null]);
    // Whose visits they are was chosen too, and has not changed.
    expect(stops.every((stop) => stop.technicianOverriddenAt)).toBe(true);
  });

  /**
   * A visit given a day in its window and no technician yet is published on
   * that day. Left behind, it would be booked before anybody is sent out.
   */
  describe('a visit with a day and no technician', () => {
    const loose = (date: string) =>
      visits(date, undefined, {
        assignedTechnicianId: null,
        status: TbpStopStatus.BLOCKED,
        scheduleOverriddenAt: on('2026-12-10'),
      }).slice(0, 1);
    const dayOf = (stops: Stop[]) => iso(stops[0]!.scheduledOn);

    it('goes with the days it was among, and takes none of its own', async () => {
      // Monday the 21st, kept free: nobody is out, and the day after it goes to the 7th.
      const visit = loose('2026-12-21');
      const plan = harness([
        ...visits('2026-12-17'),
        ...visits('2026-12-18'),
        ...visits('2026-12-22'),
        ...visit,
      ]);

      await expect(
        plan.service.preview('org-1', 'plan-1', { startsOn: '2027-01-05' }),
      ).resolves.toMatchObject({
        days: 3,
        moved: 3,
        withoutTechnician: { visits: 1, moved: 1 },
      });
      await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

      expect(dayOf(visit)).toBe('2027-01-07');
      expect(plan.days()).toEqual(['moses:2027-01-05', 'moses:2027-01-06', 'moses:2027-01-07']);
    });

    it('stays on a day the start does not pass', async () => {
      const visit = loose('2027-01-20');
      const plan = harness([...visits('2026-12-17'), ...visit]);

      await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

      expect(dayOf(visit)).toBe('2027-01-20');
    });

    it('moves off a day that has gone by, though the others are where they start', async () => {
      const visit = loose('2026-12-17');
      const plan = harness([...visits('2027-01-05'), ...visits('2027-01-07'), ...visit]);

      await expect(plan.service.preview('org-1', 'plan-1', {})).resolves.toMatchObject({
        startsOn: '2027-01-05',
        moved: 0,
        gone: 1,
        withoutTechnician: { visits: 1, moved: 1 },
      });
      await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

      expect(dayOf(visit)).toBe('2027-01-05');
      // The gap on the 6th is somebody's, and is left as it was.
      expect(plan.days()).toEqual(['moses:2027-01-05', 'moses:2027-01-07']);
    });

    it('has no day either from a start with none left', async () => {
      const visit = loose('2026-12-17');
      const plan = harness(visit, { plan: { holidays: ['2027-03-31'] } });

      await expect(
        plan.service.preview('org-1', 'plan-1', { startsOn: '2027-03-31' }),
      ).resolves.toMatchObject({
        unfit: { days: 1, visits: 1 },
        latestStart: '2027-03-30',
      });
      await expect(
        plan.service.move(USER, 'plan-1', { startsOn: '2027-03-31' }),
      ).rejects.toMatchObject({
        code: 'PLAN_DAYS_DO_NOT_FIT',
      });
    });
  });

  it('never moves a booked visit, nor a day it is on', async () => {
    const booked = visits('2027-01-06', 'moses', {
      status: TbpStopStatus.PUBLISHED,
      inspectionId: 'inspection-1',
    });
    const beside = { ...visits('2027-01-06')[0]!, id: 'moses:beside:a' };
    const plan = harness([...booked, beside, ...visits('2027-01-07')], {
      plan: { status: TbpPlanStatus.PUBLISHED, startsOn: null },
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({
      'moses:2027-01-06': '2027-01-06',
      'moses:beside': '2027-01-06',
      'moses:2027-01-07': '2027-01-05',
    });
  });

  it('does not land on a day row the plan still has for somebody', async () => {
    const plan = harness(visits('2026-12-17'), {
      extraDays: [{ date: '2027-01-05', technicianId: 'moses' }],
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({ 'moses:2026-12-17': '2027-01-06' });
  });

  it('sends nobody out on a day they are not qualified for', async () => {
    const plan = harness(visits('2026-12-17'), {
      unqualified: ['moses:2027-01-05', 'moses:2027-01-06'],
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-05' });

    expect(plan.moved()).toEqual({ 'moses:2026-12-17': '2027-01-07' });
  });

  /** Its weeks and its Mondays are counted from its start, and days of it have been visited. */
  it('leaves a published quarter’s own start alone', async () => {
    const plan = harness(visits('2027-01-06'), {
      plan: { status: TbpPlanStatus.PUBLISHED, startsOn: on('2026-12-17') },
    });

    await plan.service.move(USER, 'plan-1', { startsOn: '2027-01-12' });

    expect(plan.moved()).toEqual({ 'moses:2027-01-06': '2027-01-12' });
    expect(iso(plan.plan.startsOn)).toBe('2026-12-17');
  });
});

describe('a start too late for every day to fit', () => {
  const threeDays = () => [
    ...visits('2027-01-05'),
    ...visits('2027-01-06'),
    ...visits('2027-01-07'),
  ];

  it('says how many do not, and the latest start that does', async () => {
    const plan = harness(threeDays());

    // Tuesday the 30th and Wednesday the 31st, and the quarter is over. From
    // the Monday before there are three: a plan's first week has its Monday.
    await expect(
      plan.service.preview('org-1', 'plan-1', { startsOn: '2027-03-30' }),
    ).resolves.toMatchObject({
      unfit: { days: 1, visits: 2 },
      latestStart: '2027-03-29',
      latestStartWithMondays: '2027-03-29',
    });
    await expect(
      plan.service.preview('org-1', 'plan-1', { startsOn: '2027-03-26' }),
    ).resolves.toMatchObject({
      unfit: { days: 0, visits: 0 },
      first: '2027-03-26',
      last: '2027-03-31',
    });
  });

  it('refuses to move, naming that start, and writes nothing', async () => {
    const plan = harness(threeDays());

    const refused = plan.service.move(USER, 'plan-1', { startsOn: '2027-03-30' });

    await expect(refused).rejects.toMatchObject({ code: 'PLAN_DAYS_DO_NOT_FIT' });
    await expect(refused).rejects.toThrow(/1 day \(2 visits\).*2027-03-31.*2027-03-29/);
    expect(plan.moved()).toEqual({
      'moses:2027-01-05': '2027-01-05',
      'moses:2027-01-06': '2027-01-06',
      'moses:2027-01-07': '2027-01-07',
    });
    expect(iso(plan.plan.startsOn)).toBe('2026-12-17');
    expect(plan.audits).toEqual([]);
  });

  /** The office's own quarter: 45 days, one technician. */
  it('finds the latest start for a whole quarter of one technician, and the one Mondays allow', async () => {
    const days: string[] = [];
    for (let at = Date.parse('2026-12-22T00:00:00Z'); days.length < 45; at += 86_400_000) {
      const date = new Date(at);
      const weekday = date.getUTCDay();
      if (weekday >= 2 && weekday <= 5 && !['2026-12-25', '2027-01-01'].includes(iso(date)!))
        days.push(iso(date)!);
    }
    const plan = harness(days.flatMap((date) => visits(date)));

    await expect(
      plan.service.preview('org-1', 'plan-1', { startsOn: '2027-02-01' }),
    ).resolves.toMatchObject({
      days: 45,
      visits: 90,
      latestStart: '2027-01-13',
      latestStartWithMondays: '2027-01-27',
    });
  });
});

describe('what the console shows before anything moves', () => {
  it('starts on the first day the plan has', async () => {
    const plan = harness([...visits('2027-01-05'), ...visits('2027-01-06')]);

    await expect(plan.service.preview('org-1', 'plan-1', {})).resolves.toMatchObject({
      startsOn: '2027-01-05',
      currentFirst: '2027-01-05',
      currentLast: '2027-01-06',
      first: '2027-01-05',
      last: '2027-01-06',
      moved: 0,
      gone: 0,
      earliest: '2026-12-18',
      latest: '2027-03-31',
    });
    expect(plan.client.tbpQuarterPlanStop.updateMany).not.toHaveBeenCalled();
  });

  /** Q1 2027 on 18 December: its first day was the 17th, and a visit cannot be booked for yesterday. */
  it('starts on the next visit day when the first has gone by, and says how many visits that is', async () => {
    const plan = harness([
      ...visits('2026-12-17'),
      ...visits('2026-12-18'),
      ...visits('2026-12-22'),
    ]);

    await expect(plan.service.preview('org-1', 'plan-1', {})).resolves.toMatchObject({
      startsOn: '2026-12-22',
      first: '2026-12-22',
      last: '2026-12-24',
      moved: 3,
      gone: 2,
    });
  });

  it('counts what stays, and the visits its technicians have on those days already', async () => {
    const plan = harness(
      [...visits('2026-12-17'), ...visits('2027-01-06', 'moses', byHand), ...visits('2027-01-07')],
      {
        anchors: [{ inspectionId: 'move-out', date: '2027-01-07', technicianId: 'moses' }],
        inspections: [
          {
            id: 'move-out',
            date: '2027-01-07',
            technicianId: 'moses',
            type: InspectionType.MOVE_OUT,
          },
          { id: 'last-quarter-1', date: '2027-01-05', technicianId: 'moses', planId: 'plan-0' },
          { id: 'last-quarter-2', date: '2027-01-05', technicianId: 'moses' },
          { id: 'another-day', date: '2027-02-02', technicianId: 'moses' },
        ],
      },
    );

    await expect(
      plan.service.preview('org-1', 'plan-1', { startsOn: '2027-01-05' }),
    ).resolves.toMatchObject({
      moved: 1,
      kept: { moveOuts: 1, placedByHand: 1, booked: 0 },
      alreadyBooked: { days: 1, visits: 2 },
    });
  });

  it('reads nobody’s bookings for a quarter sent out to nobody', async () => {
    const plan = harness(visits('2026-12-17'), { plan: { jobberUnassigned: true } });

    await expect(
      plan.service.preview('org-1', 'plan-1', { startsOn: '2027-01-05' }),
    ).resolves.toMatchObject({
      alreadyBooked: { days: 0, visits: 0 },
    });
    expect(plan.client.inspection.findMany).not.toHaveBeenCalled();
  });

  it('has nothing to show for a plan with no day to move', async () => {
    const plan = harness([]);

    await expect(plan.service.preview('org-1', 'plan-1', {})).resolves.toMatchObject({
      days: 0,
      visits: 0,
      first: null,
      last: null,
      moved: 0,
    });
  });
});

describe('refused', () => {
  it.each(['2026-12-17', '2027-04-01', '2027-02-30', 'soon'])('a start of %s', async (startsOn) => {
    const plan = harness(visits('2027-01-05'));

    await expect(plan.service.move(USER, 'plan-1', { startsOn })).rejects.toMatchObject({
      code: 'INVALID_PLAN_START',
    });
  });

  it('before a published quarter’s own first day', async () => {
    const plan = harness(visits('2027-01-06'), {
      plan: { status: TbpPlanStatus.PUBLISHED, startsOn: on('2027-01-05') },
    });

    await expect(
      plan.service.move(USER, 'plan-1', { startsOn: '2026-12-22' }),
    ).rejects.toMatchObject({
      code: 'INVALID_PLAN_START',
    });
  });

  it('while the quarter is being published', async () => {
    const plan = harness(visits('2027-01-05'), { plan: { status: TbpPlanStatus.PUBLISHING } });

    await expect(
      plan.service.move(USER, 'plan-1', { startsOn: '2027-01-12' }),
    ).rejects.toMatchObject({
      code: 'PLAN_NOT_EDITABLE',
    });
  });

  it('for another organization’s plan', async () => {
    const plan = harness(visits('2027-01-05'));

    await expect(plan.service.preview('org-2', 'plan-1', {})).rejects.toMatchObject({
      code: 'PLAN_NOT_FOUND',
    });
    await expect(
      plan.service.move({ ...USER, organizationId: 'org-2' }, 'plan-1', { startsOn: '2027-01-12' }),
    ).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
  });

  it.each([
    ['left a day', '2027-01-06:b', '2027-02-02'],
    ['joined one', '2027-02-02:b', '2027-01-06'],
  ])(
    'whole when a visit %s while it ran, leaving every day where it was',
    async (_what, id, to) => {
      const stops = [...visits('2027-01-05'), ...visits('2027-01-06'), ...visits('2027-02-02')];
      const plan = harness(stops);
      plan.interruptWith(() => {
        stops.find((stop) => stop.id === `moses:${id}`)!.scheduledOn = on(to);
      });

      await expect(
        plan.service.move(USER, 'plan-1', { startsOn: '2027-01-12' }),
      ).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
      expect(plan.days()).toEqual(['moses:2027-01-05', 'moses:2027-01-06', 'moses:2027-02-02']);
      expect(plan.audits).toEqual([]);
    },
  );

  /** A visit given its first day by hand, on a date one of these days is on its way to: ten visits would be nineteen. */
  it('whole when a visit was put on a day these were going to', async () => {
    const [waiting] = visits('2027-03-01', 'moses', { id: 'moses:waiting:b', scheduledOn: null });
    const stops = [...visits('2027-01-05'), ...visits('2027-01-06'), waiting!];
    const plan = harness(stops);
    plan.interruptWith(() => {
      waiting!.scheduledOn = on('2027-01-12');
    });

    await expect(
      plan.service.move(USER, 'plan-1', { startsOn: '2027-01-12' }),
    ).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
    expect(plan.moved()).toEqual({
      'moses:2027-01-05': '2027-01-05',
      'moses:2027-01-06': '2027-01-06',
    });
    expect(plan.audits).toEqual([]);
  });
});
