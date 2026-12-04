import type { JobberDayRow } from '@texasrenters/shared';

import { currentTenant } from '../src/database/tenant-context';
import { JobberMismatchCheckService } from '../src/integrations/jobber/jobber-mismatch-check.service';
import { mismatchesOf, shiftDay, type DayRead } from '../src/integrations/jobber/jobber-mismatch';
import { JobberMismatchCheckScheduler } from '../src/workers/jobber-sync/jobber-mismatch-check.scheduler';

/**
 * The daily check that work here and in Jobber agree (2026-12-04).
 *
 * "All jobs are not synced in both platforms": the Day view showed every
 * difference, but only for the day somebody opened, so 40 work orders sat on
 * nobody's phone -- 16 of them done in Jobber -- until a technician had nothing
 * to do. The check reads the same comparison for three weeks of days and keeps
 * the list. People, streets and ids are invented.
 */

function row(over: Partial<JobberDayRow> = {}): JobberDayRow {
  return {
    key: 'insp-1',
    inspectionId: 'insp-1',
    jobberVisitId: 'v-1',
    property: '18 Lantern Row',
    inspectionType: 'OCCUPIED',
    status: 'SCHEDULED',
    technicianId: 't-moses',
    here: { startAt: null, technician: 'Moses R.' },
    jobber: { startAt: null, technician: 'Moses R.', title: 'Occupied Inspection', completed: false },
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: null,
    ...over,
  } as JobberDayRow;
}

const day = (date: string, rows: JobberDayRow[], otherWork: string[] = []): DayRead => ({
  date,
  comparison: {
    rows,
    otherWork: otherWork.map((jobberVisitId) => ({ jobberVisitId }) as DayRead['comparison']['otherWork'][number]),
  },
});

describe('the list the check keeps', () => {
  it('lists only what differs, with the words the Day view uses', () => {
    const { mismatches } = mismatchesOf(
      [
        day('2026-12-04', [
          row(),
          row({
            key: 'insp-2',
            inspectionId: 'insp-2',
            state: 'TECHNICIAN_DIFFERS',
            differences: ['Jobber has Amy W., here Moses R.'],
            jobber: { startAt: null, technician: 'Amy W.', title: 'Occupied Inspection', completed: false, jobNumber: '20001' },
          }),
        ]),
      ],
      [],
      '2026-12-04',
    );

    expect(mismatches).toEqual([
      {
        key: 'insp-2',
        date: '2026-12-04',
        state: 'TECHNICIAN_DIFFERS',
        differences: ['Jobber has Amy W., here Moses R.'],
        property: '18 Lantern Row',
        inspectionId: 'insp-2',
        jobberVisitId: 'v-1',
        inspectionType: 'OCCUPIED',
        workOrder: false,
        here: { startAt: null, technician: 'Moses R.' },
        // Only what the list shows: not every extra the Day view carries.
        jobber: { startAt: null, technician: 'Amy W.', title: 'Occupied Inspection', completed: false },
        waitingToSend: false,
        since: '2026-12-04',
      },
    ]);
  });

  it('lists work on different days in the two systems once, as it is here', () => {
    const here = row({ state: 'DAY_DIFFERS', differences: ['Jobber has it on Tue, Dec 8'] });
    const onJobbersDay = row({ state: 'DAY_DIFFERS', here: null, differences: ['Here on Fri, Dec 4, Jobber on this day'] });

    // Read in either order, the entry is the one from the day it is on here.
    for (const days of [
      [day('2026-12-04', [here]), day('2026-12-08', [onJobbersDay])],
      [day('2026-12-08', [onJobbersDay]), day('2026-12-04', [here])],
    ]) {
      const { mismatches } = mismatchesOf(days, [], '2026-12-04');
      expect(mismatches).toHaveLength(1);
      expect(mismatches[0]).toMatchObject({ date: '2026-12-04', differences: ['Jobber has it on Tue, Dec 8'] });
    }
  });

  it('keeps the day a difference was first seen while it stays the same, and starts again when it changes', () => {
    const days = [
      day('2026-12-04', [
        row({ key: 'a', state: 'DONE_IN_JOBBER' }),
        row({ key: 'b', state: 'DAY_DIFFERS' }),
        row({ key: 'c', state: 'NOT_IN_JOBBER' }),
      ]),
    ];
    const previous = [
      { key: 'a', state: 'DONE_IN_JOBBER', since: '2026-12-01' },
      // Was a different person; now it is a different day: a new difference.
      { key: 'b', state: 'TECHNICIAN_DIFFERS', since: '2026-12-02' },
    ] as const;

    const since = Object.fromEntries(
      mismatchesOf(days, previous as never, '2026-12-04').mismatches.map((entry) => [entry.key, entry.since]),
    );
    expect(since).toEqual({ a: '2026-12-01', b: '2026-12-04', c: '2026-12-04' });
  });

  it('puts the most pressing first, then the earliest day', () => {
    const { mismatches } = mismatchesOf(
      [
        day('2026-12-02', [row({ key: 'time', state: 'TIME_DIFFERS' }), row({ key: 'done-late', state: 'DONE_IN_JOBBER' })]),
        day('2026-11-30', [row({ key: 'done-early', state: 'DONE_IN_JOBBER' })]),
        day('2026-12-01', [row({ key: 'cancelled', state: 'CANCELLED_HERE' })]),
      ],
      [],
      '2026-12-04',
    );
    expect(mismatches.map((entry) => entry.key)).toEqual(['cancelled', 'done-early', 'done-late', 'time']);
  });

  it("counts Jobber's other work once each, without listing it", () => {
    const { mismatches, otherWork } = mismatchesOf(
      [day('2026-12-04', [], ['v-clean', 'v-turnover']), day('2026-12-05', [], ['v-turnover', 'v-sign'])],
      [],
      '2026-12-04',
    );
    expect(mismatches).toEqual([]);
    expect(otherWork).toBe(3);
  });

  it('marks a work order, and one with a change of ours still going to Jobber', () => {
    const { mismatches } = mismatchesOf(
      [
        day('2026-12-04', [
          row({ state: 'DAY_DIFFERS', workOrder: { approved: true, estimate: null, emergency: false }, waitingToSend: true }),
        ]),
      ],
      [],
      '2026-12-04',
    );
    expect(mismatches[0]).toMatchObject({ workOrder: true, waitingToSend: true });
  });

  it('moves a Texas day by whole days, across months and years', () => {
    expect(shiftDay('2026-12-04', -7)).toBe('2026-11-27');
    expect(shiftDay('2026-12-25', 14)).toBe('2027-01-08');
    expect(shiftDay('2026-03-08', 1)).toBe('2026-03-09');
  });
});

const NOW = new Date('2026-12-04T12:00:00.000Z'); // 6 a.m. in Texas

function service({
  last = null as Record<string, unknown> | null,
  syncCompletedAt = new Date('2026-12-04T11:55:06.000Z') as Date | null,
  rowsOn = (() => []) as (date: string) => JobberDayRow[],
} = {}) {
  const prisma = {
    jobberMismatchCheck: {
      findFirst: jest.fn().mockResolvedValue(last),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'check-1', ...data })),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    jobberConnection: {
      findUnique: jest.fn().mockResolvedValue({ lastSyncCompletedAt: syncCompletedAt }),
    },
  };
  const days = {
    day: jest.fn(async (_organizationId: string, date: string) => ({ date, rows: rowsOn(date), otherWork: [] })),
  };
  return { checks: new JobberMismatchCheckService(prisma as never, days as never), prisma, days };
}

describe('the check', () => {
  it('reads every day from a week back to two weeks ahead, and keeps what it found', async () => {
    const { checks, prisma, days } = service({
      rowsOn: (date) => (date === '2026-12-03' ? [row({ state: 'DONE_IN_JOBBER', differences: ['Completed in Jobber, still open here'] })] : []),
    });

    const check = await checks.run('org-1', 'SCHEDULE', NOW);

    expect(days.day.mock.calls.map(([, date]) => date)).toEqual(
      Array.from({ length: 22 }, (_, index) => shiftDay('2026-11-27', index)),
    );
    expect(days.day.mock.calls.every(([organizationId]) => organizationId === 'org-1')).toBe(true);
    expect(prisma.jobberMismatchCheck.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        trigger: 'SCHEDULE',
        fromDate: new Date('2026-11-27T00:00:00.000Z'),
        toDate: new Date('2026-12-18T00:00:00.000Z'),
        syncStale: false,
        otherWork: 0,
      }),
    });
    expect(check).toMatchObject({
      checkedAt: NOW.toISOString(),
      trigger: 'SCHEDULE',
      from: '2026-11-27',
      to: '2026-12-18',
      syncCompletedAt: '2026-12-04T11:55:06.000Z',
      syncStale: false,
      mismatches: [{ key: 'insp-1', date: '2026-12-03', state: 'DONE_IN_JOBBER', since: '2026-12-04' }],
    });
    // Kept 60 days.
    expect(prisma.jobberMismatchCheck.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', checkedAt: { lt: new Date('2026-10-05T12:00:00.000Z') } },
    });
  });

  it('says when the sync had stopped, so the list is read as what Jobber said then', async () => {
    const stale = await service({ syncCompletedAt: new Date('2026-12-04T11:20:00.000Z') }).checks.run('org-1', 'SCHEDULE', NOW);
    expect(stale.syncStale).toBe(true);
    const never = await service({ syncCompletedAt: null }).checks.run('org-1', 'SCHEDULE', NOW);
    expect(never).toMatchObject({ syncStale: true, syncCompletedAt: null });
  });

  it('carries forward the day each difference was first seen', async () => {
    const last = {
      id: 'check-0',
      checkedAt: new Date('2026-12-03T12:00:00.000Z'),
      mismatches: [{ key: 'insp-1', state: 'DONE_IN_JOBBER', since: '2026-12-01' }],
    };
    const { checks } = service({ last, rowsOn: (date) => (date === '2026-12-03' ? [row({ state: 'DONE_IN_JOBBER' })] : []) });

    const check = await checks.run('org-1', 'SCHEDULE', NOW);

    expect(check.mismatches[0]?.since).toBe('2026-12-01');
  });

  it('answers Check now pressed again within a minute with the check just made', async () => {
    const last = {
      id: 'check-0',
      trigger: 'CONSOLE',
      checkedAt: new Date(NOW.getTime() - 20_000),
      fromDate: new Date('2026-11-27T00:00:00.000Z'),
      toDate: new Date('2026-12-18T00:00:00.000Z'),
      syncCompletedAt: null,
      syncStale: false,
      mismatches: [],
      otherWork: 4,
    };
    const { checks, prisma, days } = service({ last });

    const check = await checks.run('org-1', 'CONSOLE', NOW);

    expect(days.day).not.toHaveBeenCalled();
    expect(prisma.jobberMismatchCheck.create).not.toHaveBeenCalled();
    expect(check).toMatchObject({ trigger: 'CONSOLE', otherWork: 4 });
  });

  it('runs once for two presses at the same time', async () => {
    const { checks, prisma } = service();

    const [first, second] = await Promise.all([checks.run('org-1', 'CONSOLE', NOW), checks.run('org-1', 'CONSOLE', NOW)]);

    expect(prisma.jobberMismatchCheck.create).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('has nothing to show before the first check', async () => {
    await expect(service().checks.latest('org-1')).resolves.toBeNull();
  });
});

describe('the daily schedule', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });

  function scheduler(run = jest.fn().mockResolvedValue({})) {
    return { scheduler: new JobberMismatchCheckScheduler({ run } as never), run };
  }

  it('is off where the Jobber sync is off: there is nothing stored to compare', () => {
    delete process.env.JOBBER_SYNC_ENABLED;
    const { scheduler: off } = scheduler();
    off.onModuleInit();
    expect((off as unknown as { job: unknown }).job).toBeNull();
  });

  it('can be switched off on its own', () => {
    Object.assign(process.env, {
      JOBBER_SYNC_ENABLED: 'true',
      JOBBER_CLIENT_ID: 'client',
      JOBBER_CLIENT_SECRET: 'secret',
      JOBBER_OAUTH_REDIRECT_URI: 'https://example.test/callback',
      JOBBER_API_VERSION: '2025-01-20',
      JOBBER_LOCAL_ORGANIZATION_ID: 'org-1',
      JOBBER_MISMATCH_CHECK_ENABLED: 'false',
    });
    const { scheduler: off } = scheduler();
    off.onModuleInit();
    expect((off as unknown as { job: unknown }).job).toBeNull();
  });

  it('runs at 6 a.m. Texas time for the organization the sync reads', () => {
    Object.assign(process.env, {
      JOBBER_SYNC_ENABLED: 'true',
      JOBBER_CLIENT_ID: 'client',
      JOBBER_CLIENT_SECRET: 'secret',
      JOBBER_OAUTH_REDIRECT_URI: 'https://example.test/callback',
      JOBBER_API_VERSION: '2025-01-20',
      JOBBER_LOCAL_ORGANIZATION_ID: 'org-1',
    });
    const { scheduler: on } = scheduler();
    on.onModuleInit();
    const job = (on as unknown as { job: { nextDate: () => { toISO: () => string } } | null }).job;
    expect(job).not.toBeNull();
    // 6:00 in Texas is 12:00 UTC in winter.
    expect(job!.nextDate().toISO()).toMatch(/T06:00:00\.000-0[56]:00$/);
    on.onModuleDestroy();
  });

  it("runs inside the organization's tenant, and never throws out of the tick", async () => {
    let tenant: string | undefined;
    const { scheduler: daily, run } = scheduler(
      jest.fn(async () => {
        tenant = currentTenant();
        throw new Error('database unavailable');
      }),
    );

    await expect(daily.tick('org-1')).resolves.toBeUndefined();

    expect(run).toHaveBeenCalledWith('org-1', 'SCHEDULE');
    expect(tenant).toBe('org-1');
  });
});
