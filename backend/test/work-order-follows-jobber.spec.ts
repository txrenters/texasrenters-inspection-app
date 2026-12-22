import { InspectionStatus, InspectionType, Prisma } from '@prisma/client';

import { JobberDayService } from '../src/integrations/jobber/jobber-day.service';
import { workOrderVisit, type StoredJobVisit } from '../src/integrations/jobber/jobber-work-order-visit';
import { JobberSyncWorker, type JobberSyncResult, type JobberSyncWindow } from '../src/workers/jobber-sync/jobber-sync.worker';

/**
 * A work order follows the Jobber visit the office books for its job
 * (2026-12-04).
 *
 * The maintenance app hands a work order over and it is filed here on the day
 * it arrived, with nobody on it. The office books the same job in Jobber and
 * puts a technician on it there. The sync stored that visit and dropped it as
 * not an inspection, so the work order never had Jobber's day, technician or
 * completion: on Dec 4, 40 were open here with no technician, 16 of them
 * already done in Jobber. People, streets and ids are invented.
 */

const TODAY = '2026-12-04';
const RUN_STARTED = new Date('2026-12-04T15:00:00.000Z');
const READ_THIS_RUN = new Date('2026-12-04T15:00:20.000Z');
const READ_BEFORE = new Date('2026-12-04T14:55:20.000Z');
const WINDOW: JobberSyncWindow = { startAfter: '2026-11-27T00:00:00.000Z', startBefore: '2027-02-02T00:00:00.000Z' };
const readThrough = { ...WINDOW, since: RUN_STARTED };

const MOSES = { id: 'tech-moses', email: 'moses@example.com' };
const AMY = { id: 'tech-amy', email: 'amy@example.com' };

type Row = StoredJobVisit & { jobberJobId: string; inspectionId: string | null };

function stored(id: string, payload: Record<string, unknown> = {}, over: Partial<Row> = {}): Row {
  return {
    jobberVisitId: id,
    jobberJobId: 'job-1',
    status: 'SKIPPED_NOT_SYNCED',
    lastAttemptAt: READ_THIS_RUN,
    inspectionId: null,
    ...over,
    payload: {
      id,
      title: '18 Lantern Row - General Maintenance - #40001',
      startAt: '2026-12-08T15:00:00.000Z',
      endAt: '2026-12-08T17:00:00.000Z',
      completedAt: null,
      allDay: false,
      job: { id: 'job-1', jobNumber: 40001 },
      assignedUsers: { nodes: [{ id: 'jobber-moses', email: { raw: MOSES.email }, name: { full: 'Moses R.' } }] },
      ...payload,
    },
  };
}

const done = (at: string) => ({ startAt: at, endAt: null, completedAt: at, visitStatus: 'COMPLETED' });
const on = (at: string) => ({ startAt: at, endAt: null });
const followed = (decision: ReturnType<typeof workOrderVisit>) =>
  decision.kind === 'NONE' ? 'NONE' : `${decision.kind} ${decision.visit.id}`;

describe('the visit a work order follows', () => {
  it('is none while Jobber has nothing on a day for the job', () => {
    expect(followed(workOrderVisit([], { today: TODAY, readThrough }))).toBe('NONE');
    expect(followed(workOrderVisit([stored('v-1', { startAt: null })], { today: TODAY, readThrough }))).toBe('NONE');
  });

  it('is the next one still to do from today on, not one left open on a past day', () => {
    const visits = [
      stored('v-later', on('2026-12-15T15:00:00.000Z')),
      stored('v-left-open', on('2026-12-01T15:00:00.000Z')),
      stored('v-next', on('2026-12-08T15:00:00.000Z')),
      stored('v-done', done('2026-11-30T15:00:00.000Z')),
    ];
    expect(followed(workOrderVisit(visits, { today: TODAY, readThrough }))).toBe('TO_DO v-next');
  });

  it('reads ahead and past by the Texas day, not the UTC one', () => {
    // 03:00Z on Dec 4 is 9 p.m. on Dec 3 in Texas: past. 03:00Z on Dec 5 is tonight: ahead.
    const lastNight = stored('v-last-night', on('2026-12-04T03:00:00.000Z'));
    const tonight = stored('v-tonight', on('2026-12-05T03:00:00.000Z'));
    const later = stored('v-later', on('2026-12-10T15:00:00.000Z'));
    expect(followed(workOrderVisit([lastNight, later], { today: TODAY, readThrough }))).toBe('TO_DO v-later');
    expect(followed(workOrderVisit([lastNight, tonight, later], { today: TODAY, readThrough }))).toBe('TO_DO v-tonight');
  });

  it('is the last one left open when none is ahead', () => {
    const visits = [stored('v-first', on('2026-11-28T15:00:00.000Z')), stored('v-return', on('2026-12-02T15:00:00.000Z'))];
    expect(followed(workOrderVisit(visits, { today: TODAY, readThrough }))).toBe('TO_DO v-return');
  });

  it('is done only when every visit is, as of the last one finished', () => {
    const visits = [
      stored('v-repair', done('2026-11-30T15:00:00.000Z')),
      stored('v-return', { ...done('2026-12-02T15:00:00.000Z'), completedAt: '2026-12-02T19:30:00.000Z' }),
    ];
    expect(followed(workOrderVisit(visits, { today: TODAY, readThrough }))).toBe('DONE v-return');
    expect(
      followed(workOrderVisit([...visits, stored('v-third', on('2026-12-09T15:00:00.000Z'))], { today: TODAY, readThrough })),
    ).toBe('TO_DO v-third');
  });

  it('reads Jobber\'s "completed" status as done even before its completedAt arrives', () => {
    const visits = [stored('v-1', { ...on('2026-12-02T15:00:00.000Z'), visitStatus: 'COMPLETED' })];
    expect(followed(workOrderVisit(visits, { today: TODAY, readThrough }))).toBe('DONE v-1');
  });

  it('leaves out a visit deleted in Jobber or ruled out by the office', () => {
    const visits = [stored('v-ignored', on('2026-12-08T15:00:00.000Z'), { status: 'IGNORED' }), stored('v-done', done('2026-12-01T15:00:00.000Z'))];
    expect(followed(workOrderVisit(visits, { today: TODAY, readThrough }))).toBe('DONE v-done');
  });

  it('leaves out a visit on a day the run read that the run no longer returned', () => {
    // Deleted in Jobber, or moved to Unscheduled: its stored day is inside the
    // window and this run did not touch it.
    const gone = stored('v-gone', on('2026-12-08T15:00:00.000Z'), { lastAttemptAt: READ_BEFORE });
    expect(followed(workOrderVisit([gone], { today: TODAY, readThrough }))).toBe('NONE');
    expect(followed(workOrderVisit([{ ...gone, lastAttemptAt: null }], { today: TODAY, readThrough }))).toBe('NONE');
  });

  it("keeps the stored copy of a visit outside the window the run read: it is all there is", () => {
    const farOff = stored('v-march', on('2027-03-01T15:00:00.000Z'), { lastAttemptAt: READ_BEFORE });
    expect(followed(workOrderVisit([farOff], { today: TODAY, readThrough }))).toBe('TO_DO v-march');
  });

  it('treats nothing as gone without a run that read the window', () => {
    const old = stored('v-1', on('2026-12-08T15:00:00.000Z'), { lastAttemptAt: READ_BEFORE });
    expect(followed(workOrderVisit([old], { today: TODAY }))).toBe('TO_DO v-1');
  });
});

interface Order {
  id: string;
  status: InspectionStatus;
  startedAt: Date | null;
  scheduledAt: Date;
  scheduledStartAt: Date | null;
  scheduledEndAt: Date | null;
  jobberJobId: string | null;
  jobberJobNumber: string | null;
  inspectionType: InspectionType;
}

function order(over: Partial<Order> = {}): Order {
  return {
    id: 'wo-1',
    status: InspectionStatus.SCHEDULED,
    startedAt: null,
    // Filed on the day it came in, with nobody on it.
    scheduledAt: new Date('2026-12-01T00:00:00.000Z'),
    scheduledStartAt: null,
    scheduledEndAt: null,
    jobberJobId: 'job-1',
    jobberJobNumber: '40001',
    inspectionType: InspectionType.MAINTENANCE,
    ...over,
  };
}

function sync({
  orders = [order()],
  rows = [stored('v-1')],
  current = null as string | null,
  moveFails = null as Error | null,
  /** Who put the current technician on it: null is the sync, from Jobber's visit. */
  assignedBy = null as string | null,
  /** Work orders whose day and technician, set here, are still owed to Jobber (2026-12-18). */
  owed = [] as string[],
} = {}) {
  const tx = {
    inspection: {
      updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (moveFails && 'scheduledAt' in data) throw moveFails;
        return { count: 1 };
      }),
    },
    rescheduleRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    inspectionAssignment: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    inspectionMedia: { findFirst: jest.fn().mockResolvedValue(null) },
    inspectionPhoto: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: {
      findMany: jest.fn().mockResolvedValue(orders),
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => {
        const found = orders.find((row) => row.id === where.id);
        return found ? { startedAt: found.startedAt, status: found.status } : null;
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    inspectionAssignment: {
      findFirst: jest.fn().mockResolvedValue(
        current
          ? {
              id: 'assignment-1',
              technicianId: current,
              assignedById: assignedBy,
              reason: assignedBy ? null : 'Assigned in Jobber to moses@example.com.',
            }
          : null,
      ),
    },
    userProfile: { findMany: jest.fn().mockResolvedValue([MOSES, AMY]) },
    jobberVisitImport: { findMany: jest.fn().mockResolvedValue(rows), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    jobberOutboundTask: { findMany: jest.fn().mockResolvedValue(owed.map((inspectionId) => ({ inspectionId }))) },
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const cacheInvalidation = { publish: jest.fn().mockResolvedValue(undefined) };
  const client = { request: jest.fn() };
  const worker = new JobberSyncWorker(
    prisma as never,
    client as never,
    {} as never,
    undefined,
    cacheInvalidation as never,
  ) as unknown as {
    followWorkOrders: (organizationId: string, window: JobberSyncWindow, since: Date, result: JobberSyncResult) => Promise<void>;
  };
  const result = { assigned: 0, rescheduled: 0, completedFromJobber: 0, skipped: 0 } as JobberSyncResult;
  const audits = () => tx.auditLog.create.mock.calls.map(([call]) => (call as { data: { action: string } }).data.action);
  return {
    tx,
    prisma,
    client,
    result,
    cacheInvalidation,
    audits,
    run: () => worker.followWorkOrders('org-1', WINDOW, RUN_STARTED, result),
  };
}

describe('a work order nobody has started, with its job booked in Jobber', () => {
  beforeEach(() =>
    jest.useFakeTimers({
      now: new Date('2026-12-04T16:00:00.000Z'),
      doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'],
    }),
  );
  afterEach(() => jest.useRealTimers());

  it("takes the visit's technician and day, names the visit, and asks Jobber nothing", async () => {
    const { tx, prisma, client, result, cacheInvalidation, audits, run } = sync();

    await run();

    expect(tx.jobberVisitImport.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        jobberVisitId: 'v-1',
        status: { not: 'IMPORTED' },
        OR: [{ inspectionId: null }, { inspectionId: 'wo-1' }],
      },
      data: { inspectionId: 'wo-1' },
    });
    expect(tx.inspectionAssignment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ inspectionId: 'wo-1', technicianId: MOSES.id, assignedById: null }),
    });
    expect(tx.inspection.updateMany).toHaveBeenCalledWith({
      where: { id: 'wo-1', organizationId: 'org-1', startedAt: null, status: { in: expect.any(Array) } },
      data: {
        scheduledAt: new Date('2026-12-08T00:00:00.000Z'),
        scheduledStartAt: new Date('2026-12-08T15:00:00.000Z'),
        scheduledEndAt: new Date('2026-12-08T17:00:00.000Z'),
      },
    });
    expect(audits()).toEqual([
      'WORK_ORDER_FOLLOWS_JOBBER_VISIT',
      'INSPECTION_ASSIGNED_FROM_JOBBER',
      'INSPECTION_RESCHEDULED_FROM_JOBBER',
    ]);
    expect(tx.auditLog.create.mock.calls[2][0].data.metadata).toMatchObject({
      jobberVisitId: 'v-1',
      jobberJobId: 'job-1',
      from: '2026-12-01',
      workOrder: true,
    });
    expect(result).toMatchObject({ assigned: 1, rescheduled: 1, completedFromJobber: 0 });
    expect(cacheInvalidation.publish).toHaveBeenCalledWith({ type: 'inspection.changed', organizationId: 'org-1' });
    // Never made or sent anything: no inspection created, nothing to Jobber.
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ source: 'WORK_ORDER', jobberJobId: { not: null } }),
      }),
    );
  });

  it('closes when every visit of its job is done in Jobber, on the day the work was done', async () => {
    const { tx, result, audits, run } = sync({ rows: [stored('v-1', done('2026-12-02T15:00:00.000Z'))] });

    await run();

    expect(tx.inspection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scheduledAt: new Date('2026-12-02T00:00:00.000Z') }) }),
    );
    expect(tx.inspection.updateMany).toHaveBeenCalledWith({
      where: { id: 'wo-1', organizationId: 'org-1', status: InspectionStatus.SCHEDULED, startedAt: null },
      data: expect.objectContaining({ status: InspectionStatus.COMPLETED, completedAt: new Date('2026-12-02T15:00:00.000Z') }),
    });
    expect(audits()).toContain('INSPECTION_COMPLETED_FROM_JOBBER');
    expect(result.completedFromJobber).toBe(1);
  });

  it('does nothing, and writes no audit, when it already follows the visit and matches it', async () => {
    const { tx, prisma, result, cacheInvalidation, run } = sync({
      orders: [
        order({
          scheduledAt: new Date('2026-12-08T00:00:00.000Z'),
          scheduledStartAt: new Date('2026-12-08T15:00:00.000Z'),
          scheduledEndAt: new Date('2026-12-08T17:00:00.000Z'),
        }),
      ],
      rows: [stored('v-1', {}, { inspectionId: 'wo-1' })],
      current: MOSES.id,
    });

    await run();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ assigned: 0, rescheduled: 0, completedFromJobber: 0 });
    expect(cacheInvalidation.publish).not.toHaveBeenCalled();
  });

  // The office, 2026-12-18: "everything we do in inspection app it should also go to jobber".
  it('is left as it was set here while that is still owed to Jobber: Jobber’s older copy does not put it back', async () => {
    // Jobber's visit still names Moses on Dec 8; here the office has just put somebody else on another day.
    const { tx, prisma, result, cacheInvalidation, run } = sync({ owed: ['wo-1'] });

    await run();

    expect(prisma.jobberOutboundTask.findMany.mock.calls[0]![0].where).toMatchObject({
      kind: 'WORK_ORDER_VISIT',
      status: { in: ['PENDING', 'FAILED'] },
      inspectionId: { in: ['wo-1'] },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ assigned: 0, rescheduled: 0, completedFromJobber: 0 });
    expect(cacheInvalidation.publish).not.toHaveBeenCalled();
  });

  it('moves to the return visit, and lets go of the one done, with an audit naming both', async () => {
    const { tx, audits, run } = sync({
      rows: [
        stored('v-repair', done('2026-12-02T15:00:00.000Z'), { inspectionId: 'wo-1' }),
        stored('v-return', on('2026-12-09T15:00:00.000Z')),
      ],
    });

    await run();

    expect(tx.jobberVisitImport.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', jobberVisitId: { in: ['v-repair'] }, inspectionId: 'wo-1', status: { not: 'IMPORTED' } },
      data: { inspectionId: null },
    });
    expect(tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'WORK_ORDER_FOLLOWS_JOBBER_VISIT',
      entityId: 'wo-1',
      metadata: { jobberJobId: 'job-1', jobberVisitId: 'v-return', previous: ['v-repair'] },
    });
    expect(audits()).not.toContain('INSPECTION_COMPLETED_FROM_JOBBER');
  });

  // The office, 2026-12-21, #45013 on Moses's day here and Unscheduled in Jobber:
  // "why on jobber it says unsched yet on inspection app it says scheduled?"
  it('lets go of a visit Jobber no longer has on a day, and gives back the technician that visit gave it', async () => {
    const { tx, result, cacheInvalidation, audits, run } = sync({
      rows: [stored('v-1', {}, { inspectionId: 'wo-1', lastAttemptAt: READ_BEFORE })],
      current: MOSES.id,
    });

    await run();

    expect(audits()).toEqual(['WORK_ORDER_LEFT_JOBBER_VISIT', 'WORK_ORDER_UNASSIGNED_NO_JOBBER_DAY']);
    expect(tx.jobberVisitImport.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { inspectionId: null } }),
    );
    expect(tx.inspectionAssignment.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'assignment-1',
        isCurrent: true,
        inspection: { organizationId: 'org-1', startedAt: null, status: { in: expect.any(Array) } },
      },
      data: expect.objectContaining({ isCurrent: false, status: 'UNASSIGNED', reason: 'Jobber no longer has the visit on a day.' }),
    });
    expect(tx.auditLog.create.mock.calls[1][0].data.metadata).toEqual({ jobberJobId: 'job-1', technicianId: MOSES.id });
    // Nobody is put on it in its place, and its day is not rewritten.
    expect(tx.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
    expect(result.assigned).toBe(0);
    expect(cacheInvalidation.publish).toHaveBeenCalledWith({ type: 'inspection.changed', organizationId: 'org-1' });
  });

  it('gives the technician back on a later run too: the visit left its day before this was built', async () => {
    // Already unlinked (2026-12-19), and the only copy stored has no day.
    const { audits, run } = sync({ rows: [stored('v-1', { startAt: null })], current: MOSES.id });

    await run();

    expect(audits()).toEqual(['WORK_ORDER_UNASSIGNED_NO_JOBBER_DAY']);
  });

  it('keeps a technician the office put on it here, whatever Jobber has', async () => {
    const { tx, audits, run } = sync({ rows: [stored('v-1', { startAt: null })], current: MOSES.id, assignedBy: 'office-1' });

    await run();

    expect(tx.inspectionAssignment.updateMany).not.toHaveBeenCalled();
    expect(audits()).toEqual([]);
  });

  it('keeps the technician of one started here, though Jobber has it on no day', async () => {
    const { tx, prisma, audits, run } = sync({
      orders: [order({ status: InspectionStatus.IN_PROGRESS, startedAt: new Date('2026-12-03T14:00:00.000Z') })],
      rows: [stored('v-1', { startAt: null })],
      current: MOSES.id,
    });

    await run();

    expect(prisma.inspectionAssignment.findFirst).not.toHaveBeenCalled();
    expect(tx.inspectionAssignment.updateMany).not.toHaveBeenCalled();
    expect(audits()).toEqual([]);
  });

  it('writes nothing when the technician was started on since the read', async () => {
    const { tx, cacheInvalidation, audits, run } = sync({ rows: [stored('v-1', { startAt: null })], current: MOSES.id });
    tx.inspectionAssignment.updateMany.mockResolvedValueOnce({ count: 0 });

    await run();

    expect(audits()).toEqual([]);
    expect(cacheInvalidation.publish).not.toHaveBeenCalled();
  });
});

describe('what a work order keeps', () => {
  beforeEach(() =>
    jest.useFakeTimers({
      now: new Date('2026-12-04T16:00:00.000Z'),
      doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'],
    }),
  );
  afterEach(() => jest.useRealTimers());

  it('keeps its day and technician once a technician has started it, and is not closed under them', async () => {
    const { tx, result, audits, run } = sync({
      orders: [order({ status: InspectionStatus.IN_PROGRESS, startedAt: new Date('2026-12-03T14:00:00.000Z') })],
      rows: [stored('v-1', done('2026-12-04T15:00:00.000Z'))],
      current: AMY.id,
    });

    await run();

    // Linked, so the Day view draws one card -- but nothing about the work moves.
    expect(audits()).toEqual(['WORK_ORDER_FOLLOWS_JOBBER_VISIT']);
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
    expect(tx.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ assigned: 0, rescheduled: 0, completedFromJobber: 0 });
  });

  it('never takes a visit an inspection holds, and never unlinks one', async () => {
    const { tx, run } = sync({
      rows: [stored('v-inspection', on('2026-12-08T15:00:00.000Z'), { status: 'IMPORTED', inspectionId: 'insp-9' })],
    });

    await run();

    expect(tx.jobberVisitImport.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
  });

  it("never takes a visit another work order follows", async () => {
    const { tx, run } = sync({ rows: [stored('v-1', {}, { inspectionId: 'wo-other' })] });

    await run();

    expect(tx.jobberVisitImport.updateMany).not.toHaveBeenCalled();
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
  });

  it('leaves alone two open work orders on one Jobber job: which visit is whose is for a person', async () => {
    const { tx, prisma, run } = sync({ orders: [order(), order({ id: 'wo-2' })] });

    await run();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('steps aside when the same booking is already on that day, and carries on with the next', async () => {
    const clash = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
    const { result, audits, run } = sync({
      orders: [order(), order({ id: 'wo-2', jobberJobId: 'job-2' })],
      rows: [stored('v-1'), stored('v-2', {}, { jobberJobId: 'job-2' })],
      moveFails: clash,
    });

    await expect(run()).resolves.toBeUndefined();

    expect(result.rescheduled).toBe(0);
    expect(audits().filter((action) => action === 'WORK_ORDER_FOLLOWS_JOBBER_VISIT')).toHaveLength(2);
  });

  it('does not let one work order that fails stop the others', async () => {
    const { prisma, audits, run } = sync({
      orders: [order(), order({ id: 'wo-2', jobberJobId: 'job-2' })],
      rows: [stored('v-1'), stored('v-2', {}, { jobberJobId: 'job-2' })],
    });
    prisma.$transaction.mockImplementationOnce(() => Promise.reject(new Error('connection reset')));

    await expect(run()).resolves.toBeUndefined();

    expect(audits()).toContain('WORK_ORDER_FOLLOWS_JOBBER_VISIT');
  });

  it('reads nothing more when no work order is open', async () => {
    const { prisma, run } = sync({ orders: [] });

    await run();

    expect(prisma.jobberVisitImport.findMany).not.toHaveBeenCalled();
  });
});

describe("the Day view's read of a work order that follows a visit", () => {
  const MOSES_HERE = { id: MOSES.id, displayName: 'Moses R.', email: MOSES.email };
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'wo-1',
    status: 'SCHEDULED',
    inspectionType: 'MAINTENANCE',
    scheduledStartAt: new Date('2026-12-08T15:00:00.000Z'),
    jobberVisitId: null,
    source: 'WORK_ORDER',
    parentInspectionId: null,
    followUpInspections: [],
    workOrderImports: [],
    propertywareBuildingId: 'b-lantern',
    propertywareBuilding: { name: null, addressLine1: '18 Lantern Row' },
    assignments: [{ technician: MOSES_HERE }],
    jobberOutboundTasks: [],
    job: null,
    ...over,
  });

  function service() {
    const visits = [{ ...stored('v-wo', {}, { inspectionId: 'wo-1' }), failureMessage: 'Not named as an inspection' }];
    const prisma = {
      inspection: {
        findMany: jest
          .fn()
          // The day's inspections: the work order, and an inspection booked here alone.
          .mockResolvedValueOnce([row(), row({ id: 'insp-alone', source: 'JOBBER', inspectionType: 'OCCUPIED' })])
          .mockResolvedValue([]),
      },
      jobberConnection: {
        findUnique: jest.fn().mockResolvedValue({
          status: 'CONNECTED',
          lastSyncCompletedAt: new Date('2026-12-04T15:01:00.000Z'),
          lastCompletedSyncStartedAt: RUN_STARTED,
        }),
      },
      userProfile: { findMany: jest.fn().mockResolvedValue([MOSES_HERE]) },
      $queryRaw: jest.fn().mockResolvedValue([{ jobberVisitId: 'v-wo' }]),
      jobberVisitImport: {
        findMany: jest.fn(async ({ where }: { where: { inspectionId?: unknown } }) =>
          where.inspectionId ? [{ jobberVisitId: 'v-wo', inspectionId: 'wo-1' }] : visits,
        ),
      },
      jobberPropertyLink: { findMany: jest.fn().mockResolvedValue([]) },
      // No route order saved for anybody that day.
      visitRouteOrder: { findMany: jest.fn().mockResolvedValue([]) },
      visitExtras: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const visitChanges = {
      movedOnto: jest.fn().mockResolvedValue([]),
      changes: jest.fn().mockResolvedValue([]),
      people: jest.fn().mockResolvedValue([]),
    };
    const scheduleItems = { forDay: jest.fn().mockResolvedValue([]) };
    const jobberTasks = { forDay: jest.fn().mockResolvedValue([]) };
    return {
      days: new JobberDayService(prisma as never, visitChanges as never, scheduleItems as never, jobberTasks as never),
      prisma,
    };
  }

  it('draws the work order and its visit as one card, from what the sync stored', async () => {
    const { days, prisma } = service();

    const comparison = await days.day('org-1', '2026-12-08');

    expect(prisma.jobberVisitImport.findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', inspectionId: { in: ['wo-1'] }, status: { not: 'IMPORTED' } },
      select: { jobberVisitId: true, inspectionId: true },
    });
    expect(comparison.rows.find((card) => card.inspectionId === 'wo-1')).toMatchObject({
      jobberVisitId: 'v-wo',
      state: 'MATCHES',
    });
    expect(comparison.otherWork).toEqual([]);
    // An inspection with no visit is still "not booked in Jobber": only work orders follow one.
    expect(comparison.rows.find((card) => card.inspectionId === 'insp-alone')).toMatchObject({
      state: 'NOT_IN_JOBBER',
    });
  });
});
