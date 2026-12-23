import { InspectionStatus, JobberOutboundKind, JobberOutboundStatus, TbpPlanStatus, TbpStopStatus } from '@prisma/client';

import type { AuthenticatedUser } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { PlanUnscheduleController } from '../src/planning/plan-unschedule.controller';
import { TbpUnscheduleService, UNPUBLISHED_IN_CONSOLE } from '../src/planning/tbp-unschedule.service';

/**
 * A published quarter taken back in the console (the office, 2026-12-24): its
 * inspections deleted, its visits and their jobs out of Jobber, and the quarter
 * a draft again. People, places and ids invented.
 */

jest.mock('../src/common/erase-inspection', () => ({
  eraseInspectionRows: jest.fn().mockResolvedValue({ areas: 0, recordings: 0, photos: 0, findings: 0 }),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const erase = require('../src/common/erase-inspection') as { eraseInspectionRows: jest.Mock };

const EDITS_ON = { JOBBER_TBP_WRITE_ENABLED: 'false', JOBBER_PUSH_EDITS_ENABLED: 'true' };
const EDITS_OFF = { JOBBER_TBP_WRITE_ENABLED: 'true', JOBBER_PUSH_EDITS_ENABLED: 'false' };

const withEnvironment = async <T>(overrides: Record<string, string>, work: () => Promise<T>) => {
  const previous = { ...process.env };
  Object.assign(
    process.env,
    {
      JOBBER_CLIENT_ID: 'client-id',
      JOBBER_CLIENT_SECRET: 'client-secret',
      JOBBER_API_VERSION: '2025-01-20',
      JOBBER_OAUTH_REDIRECT_URI: 'https://backend.example.com/api/v1/integrations/jobber/oauth/callback',
    },
    overrides,
  );
  try {
    return await work();
  } finally {
    process.env = previous;
  }
};

const USER = {
  id: 'coordinator-1',
  authUserId: 'auth-1',
  organizationId: 'org-1',
  displayName: 'Coordinator',
  roles: [],
  permissions: ['planning:publish', 'inspections:manage'],
  principalType: 'USER',
} as unknown as AuthenticatedUser;

const FAR_DAY = '2099-03-10';
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

interface Stop {
  id: string;
  status: TbpStopStatus;
  scheduledOn: Date | null;
  assignedTechnicianId: string | null;
  jobberVisitId: string | null;
  jobberJobId: string | null;
  tenant: { addressLine1: string };
  inspection: {
    id: string;
    status: InspectionStatus;
    startedAt: Date | null;
    scheduledAt: Date;
    jobberVisitId: string | null;
    jobberJobId: string | null;
    assignments: { technicianId: string }[];
    jobberCompanions: { id: string }[];
  } | null;
}

const booked = (id: string, overrides: Partial<Stop> = {}, inspection: Partial<NonNullable<Stop['inspection']>> = {}): Stop => ({
  id,
  status: TbpStopStatus.PUBLISHED,
  scheduledOn: day(FAR_DAY),
  assignedTechnicianId: 'tech-moses',
  jobberVisitId: null,
  jobberJobId: null,
  tenant: { addressLine1: `${id} Bluebonnet Ln` },
  inspection: {
    id: `inspection-${id}`,
    status: InspectionStatus.SCHEDULED,
    startedAt: null,
    scheduledAt: day(FAR_DAY),
    jobberVisitId: `visit-${id}`,
    jobberJobId: `job-${id}`,
    assignments: [{ technicianId: 'tech-moses' }],
    jobberCompanions: [],
    ...inspection,
  },
  ...overrides,
});

/** Published with no day: it waits in Jobber's Unscheduled list. */
const waiting = (id: string, overrides: Partial<Stop> = {}): Stop => ({
  ...booked(id),
  status: TbpStopStatus.UNSCHEDULED,
  scheduledOn: null,
  assignedTechnicianId: null,
  jobberVisitId: `undated-${id}`,
  jobberJobId: `job-${id}`,
  inspection: null,
  ...overrides,
});

const task = (kind: JobberOutboundKind, overrides: Record<string, unknown> = {}) => ({
  id: 'task-1',
  kind,
  status: JobberOutboundStatus.PENDING as JobberOutboundStatus,
  jobberVisitId: null,
  jobberJobId: null,
  jobCreateUnansweredAt: null,
  visitCreateUnansweredAt: null,
  ...overrides,
});

function harness(
  stops: Stop[],
  options: {
    planStatus?: TbpPlanStatus;
    tasks?: ReturnType<typeof task>[];
    /** Visits of the quarter still booked or in Jobber once these are gone. */
    stillPublished?: number;
    worked?: string[];
  } = {},
) {
  const order: string[] = [];
  const tx = {
    inspection: {
      updateMany: jest.fn(async () => {
        order.push('inspection');
        return { count: 1 };
      }),
      findUnique: jest.fn(
        async ({ where }: { where: { id: string } }) => stops.find((stop) => stop.inspection?.id === where.id)?.inspection,
      ),
    },
    jobberOutboundTask: {
      updateMany: jest.fn(async () => {
        order.push('tasks');
        return { count: 0 };
      }),
      findMany: jest.fn().mockResolvedValue(options.tasks ?? []),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
    },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    timeSegment: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    tbpQuarterPlanStop: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => stops.find((stop) => stop.id === where.id)),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    tbpQuarterPlan: {
      findFirst: jest.fn().mockResolvedValue({ status: options.planStatus ?? TbpPlanStatus.PUBLISHED }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    tbpQuarterPlanStop: {
      findMany: jest.fn().mockResolvedValueOnce(stops).mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(options.stillPublished ?? 0),
    },
    tbpQuarterPlanDay: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    inspectionMedia: { findMany: jest.fn().mockResolvedValue((options.worked ?? []).map((inspectionId) => ({ inspectionId }))) },
    inspectionPhoto: { findMany: jest.fn().mockResolvedValue([]) },
    inspectionArea: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx)),
  };
  const cacheInvalidation = { publish: jest.fn().mockResolvedValue(undefined) };
  const service = new TbpUnscheduleService(
    prisma as unknown as PrismaService,
    { publish: jest.fn() } as never,
    cacheInvalidation as never,
  );
  const unpublish = (environment: Record<string, string> = EDITS_ON) =>
    withEnvironment(environment, () => service.unpublish(USER, 'plan-1', { from: FAR_DAY }));
  /** What Jobber is asked to remove, as the worker will read it. */
  const removals = () =>
    tx.jobberOutboundTask.create.mock.calls.map(([{ data }]) => [data.kind, data.jobberVisitId, data.jobberJobId]);
  return { service, unpublish, removals, prisma, tx, order, cacheInvalidation };
}

const CANCEL = JobberOutboundKind.VISIT_CANCEL;

beforeEach(() => erase.eraseInspectionRows.mockClear());

describe('unpublishing a quarter', () => {
  it('deletes a booked visit’s inspection, removes the visit from Jobber and plans it again on its day', async () => {
    const { unpublish, removals, tx, cacheInvalidation } = harness([booked('s1')]);

    await expect(unpublish()).resolves.toMatchObject({ unpublished: 1, waitingRemoved: 0, toldJobber: 1, kept: [] });

    expect(erase.eraseInspectionRows).toHaveBeenCalledWith(tx, 'inspection-s1');
    expect(removals()).toEqual([[CANCEL, 'visit-s1', 'job-s1']]);
    // On neither the stop nor the inspection: a rebuild may drop one, and the other is gone.
    const queued = tx.jobberOutboundTask.create.mock.calls[0][0].data;
    expect(queued).toMatchObject({ organizationId: 'org-1', createdById: 'coordinator-1' });
    expect(queued).not.toHaveProperty('tbpStopId');
    expect(queued).not.toHaveProperty('inspectionId');
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
    // The sync must not bring it back before Jobber has let go of it.
    expect(tx.jobberVisitImport.updateMany.mock.calls[0][0]).toMatchObject({
      where: { organizationId: 'org-1', jobberVisitId: 'visit-s1' },
      data: { status: 'IGNORED', inspectionId: null, failureCode: UNPUBLISHED_IN_CONSOLE },
    });

    const stop = tx.tbpQuarterPlanStop.update.mock.calls[0][0].data;
    expect(stop).toMatchObject({ status: TbpStopStatus.PLANNED, inspectionId: null, jobberVisitId: null, jobberJobId: null });
    expect(stop).not.toHaveProperty('scheduledOn');
    expect(stop).not.toHaveProperty('assignedTechnicianId');
    expect(tx.auditLog.create.mock.calls.map(([call]) => call.data.action)).toEqual(['INSPECTION_DELETED', 'TBP_VISIT_UNPUBLISHED']);
    expect(cacheInvalidation.publish).toHaveBeenCalledWith({ type: 'inspection.changed', organizationId: 'org-1' });
  });

  it('takes a day already gone off the visit', async () => {
    const past = booked('s1', { scheduledOn: day('2020-01-07') });
    const { unpublish, tx, prisma } = harness([past]);

    await unpublish();

    expect(tx.tbpQuarterPlanStop.update.mock.calls[0][0].data).toMatchObject({
      status: TbpStopStatus.PLANNED,
      scheduledOn: null,
      assignedTechnicianId: null,
    });
    expect(prisma.tbpQuarterPlanDay.deleteMany.mock.calls[0][0].where).toMatchObject({ date: day('2020-01-07') });
  });

  it('takes a visit waiting with no day out of Jobber’s Unscheduled list, and forgets it was sent there', async () => {
    const { unpublish, removals, tx } = harness([waiting('s1')], {
      tasks: [
        task(JobberOutboundKind.TBP_JOB_UNSCHEDULED, {
          status: JobberOutboundStatus.SENT,
          jobberVisitId: 'undated-s1',
          jobberJobId: 'job-s1',
        }),
      ],
    });

    await expect(unpublish()).resolves.toMatchObject({ unpublished: 0, waitingRemoved: 1, toldJobber: 1 });

    expect(removals()).toEqual([[CANCEL, 'undated-s1', 'job-s1']]);
    // Left behind, the next Publish would take the visit for one Jobber still has.
    expect(tx.jobberOutboundTask.deleteMany.mock.calls[0][0].where).toEqual({ id: { in: ['task-1'] } });
    expect(tx.tbpQuarterPlanStop.update.mock.calls[0][0].data).toMatchObject({
      status: TbpStopStatus.PLANNED,
      jobberVisitId: null,
      jobberJobId: null,
    });
    expect(erase.eraseInspectionRows).not.toHaveBeenCalled();
  });

  it('removes the dated visit too when Jobber was yet to unschedule it', async () => {
    const queued = task(JobberOutboundKind.TBP_VISIT_UNSCHEDULE, { jobberVisitId: 'dated-s1', jobberJobId: 'job-s1' });
    const notMoved = harness([waiting('s1', { jobberVisitId: null })], { tasks: [queued] });
    await notMoved.unpublish();
    expect(notMoved.removals()).toEqual([[CANCEL, 'dated-s1', 'job-s1']]);

    // The visit with no day made, and the dated one not deleted yet: its mark
    // stays until the task is sent, and says nothing the stop does not know.
    const halfMoved = harness([waiting('s1')], { tasks: [{ ...queued, visitCreateUnansweredAt: new Date() as never }] });
    await halfMoved.unpublish();
    expect(halfMoved.removals()).toEqual([
      [CANCEL, 'undated-s1', 'job-s1'],
      [CANCEL, 'dated-s1', 'job-s1'],
    ]);
  });

  it('takes back a visit Jobber has nothing of, asking it for nothing, even while its changes are off', async () => {
    const { unpublish, removals, tx } = harness(
      [waiting('s1', { jobberVisitId: null, jobberJobId: null }), booked('s2', {}, { jobberVisitId: null, jobberJobId: null })],
      { tasks: [task(JobberOutboundKind.TBP_JOB_UNSCHEDULED)] },
    );

    await expect(unpublish(EDITS_OFF)).resolves.toMatchObject({ unpublished: 1, waitingRemoved: 1, toldJobber: 0 });
    expect(removals()).toEqual([]);
    expect(tx.jobberOutboundTask.deleteMany).toHaveBeenCalled();
  });

  it('closes a job Jobber made before its visit', async () => {
    const { unpublish, removals } = harness([booked('s1', {}, { jobberVisitId: null, jobberJobId: null })], {
      tasks: [task(JobberOutboundKind.TBP_VISIT_CREATE, { status: JobberOutboundStatus.FAILED, jobberJobId: 'job-half' })],
    });

    await expect(unpublish()).resolves.toMatchObject({ unpublished: 1, toldJobber: 1 });
    expect(removals()).toEqual([[CANCEL, null, 'job-half']]);
  });

  it.each([
    ['its job', booked('s1', {}, { jobberVisitId: null }), JobberOutboundKind.TBP_VISIT_CREATE, 'jobCreateUnansweredAt'],
    ['its visit', booked('s1', {}, { jobberVisitId: null }), JobberOutboundKind.TBP_VISIT_CREATE, 'visitCreateUnansweredAt'],
    ['a visit with no day', waiting('s1', { jobberVisitId: null }), JobberOutboundKind.TBP_JOB_UNSCHEDULED, 'visitCreateUnansweredAt'],
  ])('leaves a visit alone while Jobber may be making %s', async (_what, stop, kind, mark) => {
    const { unpublish, removals, tx, prisma } = harness([stop], {
      tasks: [task(kind, { [mark]: new Date() })],
      stillPublished: 1,
    });

    await expect(unpublish()).resolves.toMatchObject({
      unpublished: 0,
      waitingRemoved: 0,
      kept: [{ stopId: 's1', reason: 'AT_JOBBER' }],
      backToDraft: false,
    });
    expect(removals()).toEqual([]);
    expect(erase.eraseInspectionRows).not.toHaveBeenCalled();
    expect(tx.tbpQuarterPlanStop.update).not.toHaveBeenCalled();
    expect(prisma.tbpQuarterPlan.updateMany).not.toHaveBeenCalled();
  });

  it('locks the booking before the inspection, as the worker does', async () => {
    const { unpublish, order } = harness([booked('s1')]);
    await unpublish();
    expect(order).toEqual(['tasks', 'inspection']);
  });

  it('is a draft again once nothing of it is booked or in Jobber', async () => {
    const { unpublish, prisma } = harness([booked('s1')]);

    await expect(unpublish()).resolves.toMatchObject({ backToDraft: true });

    expect(prisma.tbpQuarterPlan.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'plan-1', organizationId: 'org-1' },
      data: { status: TbpPlanStatus.DRAFT, publishedAt: null, publishedById: null, publishedCount: 0 },
    });
    // One whose inspection was deleted since publishing is planned again with the rest.
    expect(prisma.tbpQuarterPlanStop.updateMany.mock.calls[0][0]).toMatchObject({
      where: { status: { in: [TbpStopStatus.PUBLISHED, TbpStopStatus.FAILED] }, inspectionId: null },
      data: { status: TbpStopStatus.PLANNED },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'TBP_PLAN_UNPUBLISHED',
      metadata: { unpublished: 1, backToDraft: true },
    });
  });

  it('stays published while work done on it is kept', async () => {
    const { unpublish, prisma } = harness([booked('s1'), booked('done')], { worked: ['inspection-done'], stillPublished: 1 });

    await expect(unpublish()).resolves.toMatchObject({
      unpublished: 1,
      kept: [{ stopId: 'done', reason: 'IN_USE' }],
      backToDraft: false,
    });
    expect(prisma.tbpQuarterPlan.updateMany).not.toHaveBeenCalled();
    expect(prisma.tbpQuarterPlan.update.mock.calls[0][0]).toEqual({ where: { id: 'plan-1' }, data: { publishedCount: 1 } });
  });

  it('refuses, before deleting anything, while Jobber cannot be told', async () => {
    const { unpublish, prisma } = harness([booked('s1')]);
    await expect(unpublish(EDITS_OFF)).rejects.toMatchObject({ code: 'JOBBER_EDITS_OFF' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a quarter in the middle of publishing', async () => {
    const { unpublish } = harness([booked('s1')], { planStatus: TbpPlanStatus.PUBLISHING });
    await expect(unpublish()).rejects.toMatchObject({ code: 'PLAN_NOT_EDITABLE' });
  });

  it('asks only for visits of this organization’s plan that are booked or in Jobber', async () => {
    const { unpublish, prisma } = harness([]);
    await unpublish();

    const where = prisma.tbpQuarterPlanStop.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ planId: 'plan-1', organizationId: 'org-1' });
    // With no inspection: only what Jobber has or is to have, a visit with no day among them.
    expect(where.OR[1]).toMatchObject({
      inspectionId: null,
      OR: [{ scheduledOn: null }, { scheduledOn: { gte: day(FAR_DAY) } }],
      AND: [{ OR: [{ status: TbpStopStatus.UNSCHEDULED }, { jobberVisitId: { not: null } }, { jobberJobId: { not: null } }] }],
    });
    // Nothing was taken back, so an empty answer never makes a quarter a draft.
    expect(prisma.tbpQuarterPlan.updateMany).not.toHaveBeenCalled();
  });

  it('previews what it would do, changing nothing', async () => {
    const { service, prisma } = harness([booked('s1'), waiting('s2'), booked('done')], {
      worked: ['inspection-done'],
      stillPublished: 1,
    });

    const preview = await withEnvironment(EDITS_OFF, () => service.previewUnpublish(USER, 'plan-1', { from: FAR_DAY }));

    expect(preview).toEqual({
      booked: 1,
      waiting: 1,
      kept: [expect.objectContaining({ stopId: 'done', reason: 'IN_USE' })],
      firstDay: FAR_DAY,
      lastDay: FAR_DAY,
      backToDraft: false,
      jobberSwitchedOff: true,
    });
    expect(prisma.tbpQuarterPlanStop.count.mock.calls[0][0].where).toMatchObject({ id: { notIn: ['s1', 's2'] } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('who may unpublish', () => {
  const permissions = (name: 'unpublish' | 'previewUnpublish') =>
    Reflect.getMetadata('permissions', PlanUnscheduleController.prototype[name]) as string[];

  it('takes the planner’s grant to publish and the grant to change inspections, which it deletes', () => {
    expect(permissions('unpublish')).toEqual(['planning:publish', 'inspections:manage']);
    expect(permissions('previewUnpublish')).toEqual(['planning:publish']);
  });

  it('refuses another organization’s plan, and runs alone with builds', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const run = jest.fn();
    const unpublish = jest.fn();
    const controller = new PlanUnscheduleController(
      { tbpQuarterPlan: { findFirst } } as never,
      { run } as never,
      { unpublish } as never,
    );
    const request = { user: USER, socket: { setTimeout: jest.fn() }, setTimeout: jest.fn() } as never;

    await expect(controller.unpublish(request, 'plan-elsewhere', { from: FAR_DAY })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'plan-elsewhere', organizationId: 'org-1' });
    expect(run).not.toHaveBeenCalled();

    findFirst.mockResolvedValue({ quarterYear: 2027, quarterNumber: 1 });
    run.mockImplementation((_organizationId: string, _quarter: string, work: () => unknown) => work());
    await controller.unpublish(request, 'plan-1', { from: FAR_DAY });
    expect(run).toHaveBeenCalledWith('org-1', expect.any(String), expect.any(Function));
    expect(unpublish).toHaveBeenCalledWith(USER, 'plan-1', { from: FAR_DAY });
  });
});
