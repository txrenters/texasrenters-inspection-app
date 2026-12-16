import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UserRole } from '@texasrenters/shared';

import { InspectionReportDetailsDto } from '../src/admin/admin.dto';
import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * A move-in renamed a move-out becomes one, the whole job and not only its
 * words (the office, 2026-12-16: "if rename it like from move in inspection to
 * move out inspection, it should also become a move out inspection not just a
 * mere title but the whole job is"). The user's decisions the same day: move-in
 * and move-out only, into each other; the type here only; what was recorded
 * stays; at any stage but cancelled. And on 2026-12-17: every title naming the
 * old kind is renamed with its words swapped, here and in Jobber ("Also rename
 * in Jobber"). Ids and names invented.
 */

const ORG = '42000000-0000-4000-8000-000000000001';
const JOB = '42000000-0000-4000-8000-000000000002';
const BUILDING = '42000000-0000-4000-8000-000000000003';
const OLDER_MOVE_IN = '42000000-0000-4000-8000-000000000004';
const LATER_MOVE_OUT = '42000000-0000-4000-8000-000000000005';
const TECHNICIAN = '42000000-0000-4000-8000-000000000006';
const CONSOLE_JOB = '42000000-0000-4000-8000-000000000007';

const office: AuthenticatedUser = {
  id: '42000000-0000-4000-8000-000000000010',
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
};

interface World {
  /** What `resolveLifecycleBaseline` finds: the latest finished move-in before the day asked. */
  latestMoveIn?: string | null;
  /** A live booking of the new type at the same unit that day. */
  duplicate?: { id: string; assignments: Array<{ technician: { displayName: string } }> } | null;
  /** Another inspection of the new type in the same console job. */
  jobSibling?: { id: string } | null;
  comparisons?: Array<{ id: string; moveOutInspectionId: string; moveInInspectionId: string; reviewedAt: Date | null }>;
  dependants?: Array<Record<string, unknown>>;
  leaseRows?: Array<{ id: string; leaseId: string; outcome: string }>;
  /** The console job it was booked in. */
  job?: { id: string; title: string } | null;
  /** A console booking of its visit not sent to Jobber yet. */
  bookings?: Array<{ id: string; jobTitle: string | null }>;
}

function harness(row: Record<string, unknown> = {}, world: World = {}) {
  const inspection = {
    id: JOB,
    organizationId: ORG,
    reportTitle: null,
    reportDate: null,
    inspectionType: 'MOVE_IN',
    status: 'REVIEW_REQUIRED',
    source: 'JOBBER',
    jobId: null,
    propertywareBuildingId: BUILDING,
    propertywareUnitId: null,
    propertywareLeaseId: null,
    scheduledAt: new Date('2027-01-01T00:00:00.000Z'),
    baselineInspectionId: null,
    finalizedAt: null,
    jobberVisitTitle: null,
    jobberVisitId: null,
    jobberJobId: null,
    ...row,
  };
  const tx = {
    inspection: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ('completedAt' in where) return world.latestMoveIn ? { id: world.latestMoveIn } : null;
        if ('jobId' in where) return world.jobSibling ?? null;
        // `requestVisitPush` asking where Jobber has the visit.
        if (where.id === JOB) return { jobberVisitId: inspection.jobberVisitId, jobberJobId: inspection.jobberJobId };
        return world.duplicate ?? null;
      }),
      findMany: jest.fn().mockResolvedValue(world.dependants ?? []),
      update: jest.fn().mockResolvedValue({}),
    },
    inspectionComparison: {
      findMany: jest.fn().mockResolvedValue(world.comparisons ?? []),
      deleteMany: jest.fn().mockResolvedValue({ count: world.comparisons?.length ?? 0 }),
    },
    leaseScheduledInspection: {
      findMany: jest.fn().mockResolvedValue(world.leaseRows ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: world.leaseRows?.length ?? 0 }),
    },
    inspectionFinding: { count: jest.fn().mockResolvedValue(51) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    job: {
      findFirst: jest.fn().mockResolvedValue(world.job ?? null),
      update: jest.fn().mockResolvedValue({}),
    },
    jobberOutboundTask: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue(world.bookings ?? []),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: `task-${String(create.kind)}`, ...create })),
    },
  };
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(inspection) },
    inspectionAssignment: { findMany: jest.fn().mockResolvedValue([{ technicianId: TECHNICIAN }]) },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const events = { publish: jest.fn() };
  const service = new AdminService(prisma as never, new PresenceService(), events as never);
  const audits = () => tx.auditLog.create.mock.calls.map(([call]) => call.data);
  const typeWrites = () =>
    tx.inspection.update.mock.calls.map(([call]) => call).filter((call) => call.data.inspectionType !== undefined);
  return { tx, prisma, events, service, audits, typeWrites };
}

describe('changing the type with the title', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-16T18:00:00.000Z'), doNotFake: ['setImmediate', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  it('makes a finished move-in a move-out, keeps what was recorded, and writes it all in the history', async () => {
    const { tx, events, service, audits, typeWrites } = harness(
      {},
      {
        latestMoveIn: OLDER_MOVE_IN,
        // A later move-out was compared with this one as its move-in.
        comparisons: [{ id: 'cmp-1', moveOutInspectionId: LATER_MOVE_OUT, moveInInspectionId: JOB, reviewedAt: null }],
        dependants: [
          {
            id: LATER_MOVE_OUT,
            inspectionType: 'MOVE_OUT',
            propertywareBuildingId: BUILDING,
            propertywareUnitId: null,
            propertywareLeaseId: null,
            scheduledAt: new Date('2027-03-01T00:00:00.000Z'),
          },
        ],
        leaseRows: [{ id: 'lease-row-1', leaseId: 'lease-1', outcome: 'ALREADY_BOOKED' }],
      },
    );

    const answer = await service.updateReportDetails(office, JOB, {
      reportTitle: 'Move out inspection',
      inspectionType: 'MOVE_OUT' as never,
      reason: 'The move-out was walked under this job',
    });

    expect(answer).toEqual({ reportTitle: 'Move out inspection', reportDate: null, inspectionType: 'MOVE_OUT' });
    // The type, and the move-in it is now compared with, as a creation would link it.
    expect(typeWrites()).toEqual([{ where: { id: JOB }, data: { inspectionType: 'MOVE_OUT', baselineInspectionId: OLDER_MOVE_IN } }]);
    const baselineAsked = tx.inspection.findFirst.mock.calls.map(([call]) => call.where).find((where) => 'completedAt' in where)!;
    expect(baselineAsked).toMatchObject({ organizationId: ORG, inspectionType: 'MOVE_IN', scheduledAt: { lt: new Date('2027-01-01T00:00:00.000Z') } });

    // The comparison that had it as the move-in is dropped, to be drawn again when read.
    expect(tx.inspectionComparison.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, moveInInspectionId: JOB });
    expect(tx.inspectionComparison.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['cmp-1'] } } });
    // The later move-out that took it as its move-in now takes the latest one there is.
    expect(tx.inspection.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, baselineInspectionId: JOB });
    expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: LATER_MOVE_OUT }, data: { baselineInspectionId: OLDER_MOVE_IN } });
    // The lease's move-in no longer counts as this one, and nothing new is booked for it.
    expect(tx.leaseScheduledInspection.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, inspectionId: JOB, inspectionType: 'MOVE_IN' });
    expect(tx.leaseScheduledInspection.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['lease-row-1'] } },
      data: expect.objectContaining({ outcome: 'CANCELLED', inspectionId: null }),
    });

    // With no title and no Jobber visit, nothing is renamed or sent; nothing recorded is touched, nothing reopens.
    expect(tx.jobberOutboundTask.create).not.toHaveBeenCalled();
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
    for (const [call] of tx.inspection.update.mock.calls) expect(call.data).not.toHaveProperty('status');

    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'INSPECTION_REPORT_DETAILS_CHANGED',
        actorUserId: office.id,
        metadata: {
          reason: 'The move-out was walked under this job',
          before: { reportTitle: null, reportDate: null },
          after: { reportTitle: 'Move out inspection', reportDate: null },
        },
      }),
      expect.objectContaining({
        action: 'INSPECTION_TYPE_CHANGED',
        actorUserId: office.id,
        entityType: 'Inspection',
        entityId: JOB,
        metadata: {
          reason: 'The move-out was walked under this job',
          before: { inspectionType: 'MOVE_IN' },
          after: { inspectionType: 'MOVE_OUT' },
          status: 'REVIEW_REQUIRED',
          afterFinalization: false,
          sentToJobber: [],
          findingsKept: 51,
          baseline: { before: null, after: OLDER_MOVE_IN },
          comparisonsDropped: [{ id: 'cmp-1', moveOutInspectionId: LATER_MOVE_OUT, moveInInspectionId: JOB, reviewedAt: null }],
          baselinesMoved: [{ inspectionId: LATER_MOVE_OUT, to: OLDER_MOVE_IN }],
          leaseScheduleReleased: [{ id: 'lease-row-1', leaseId: 'lease-1', outcome: 'ALREADY_BOOKED' }],
          titles: { visit: null, job: null, bookings: [] },
        },
      }),
    ]);
    // The technician's phone refreshes quietly: no "the office added an area".
    expect(events.publish).toHaveBeenCalledWith(TECHNICIAN, JOB, 'SYNCED');
    expect(events.publish).toHaveBeenCalledTimes(1);
  });

  it('makes a move-out a move-in: no baseline of its own, and its own comparison is dropped', async () => {
    const { tx, service, audits, typeWrites } = harness(
      { inspectionType: 'MOVE_OUT', baselineInspectionId: OLDER_MOVE_IN, finalizedAt: new Date('2026-12-15T23:00:00.000Z'), status: 'COMPLETED' },
      { comparisons: [{ id: 'cmp-2', moveOutInspectionId: JOB, moveInInspectionId: OLDER_MOVE_IN, reviewedAt: new Date('2026-12-16T10:00:00.000Z') }] },
    );

    await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_IN' as never, reason: 'It was the move-in' });

    expect(typeWrites()).toEqual([{ where: { id: JOB }, data: { inspectionType: 'MOVE_IN', baselineInspectionId: null } }]);
    expect(tx.inspectionComparison.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, moveOutInspectionId: JOB });
    expect(tx.inspectionComparison.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['cmp-2'] } } });
    // Nothing took a move-out as its move-in, so nothing is asked about it.
    expect(tx.inspection.findMany).not.toHaveBeenCalled();
    // Finalized is no bar, and the history says it was.
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'INSPECTION_TYPE_CHANGED',
        metadata: expect.objectContaining({
          before: { inspectionType: 'MOVE_OUT' },
          after: { inspectionType: 'MOVE_IN' },
          afterFinalization: true,
          comparisonsDropped: [expect.objectContaining({ id: 'cmp-2', reviewedAt: '2026-12-16T10:00:00.000Z' })],
        }),
      }),
    ]);
  });

  it('refuses any type but move-in and move-out, on either side, and writes nothing', async () => {
    const occupied = harness({ inspectionType: 'OCCUPIED' });
    await expect(
      occupied.service.updateReportDetails(office, JOB, { reportTitle: 'Move out', inspectionType: 'MOVE_OUT' as never, reason: 'Retype' }),
    ).rejects.toMatchObject({ code: 'INSPECTION_TYPE_NOT_CHANGEABLE' });
    expect(occupied.prisma.$transaction).not.toHaveBeenCalled();

    const moveIn = harness();
    await expect(
      moveIn.service.updateReportDetails(office, JOB, { inspectionType: 'HVAC' as never, reason: 'Retype' }),
    ).rejects.toMatchObject({ code: 'INSPECTION_TYPE_NOT_CHANGEABLE' });
    expect(moveIn.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('leaves a cancelled inspection its type', async () => {
    const { prisma, service } = harness({ status: 'CANCELLED' });
    await expect(
      service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'Retype' }),
    ).rejects.toMatchObject({ code: 'INSPECTION_CANCELLED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a booking that would be a second live move-out at the unit that day, saying whose', async () => {
    const { tx, service, audits } = harness(
      { status: 'SCHEDULED' },
      { duplicate: { id: LATER_MOVE_OUT, assignments: [{ technician: { displayName: 'Bo Reyes' } }] } },
    );
    await expect(
      service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'Retype' }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_INSPECTION', details: [{ inspectionId: LATER_MOVE_OUT, technician: 'Bo Reyes' }] });
    const asked = tx.inspection.findFirst.mock.calls[0]![0].where;
    expect(asked).toMatchObject({ id: { not: JOB }, organizationId: ORG, inspectionType: 'MOVE_OUT', status: { notIn: ['COMPLETED', 'CANCELLED'] } });
    expect(tx.inspection.update).not.toHaveBeenCalled();
    expect(audits()).toEqual([]);
  });

  it('does not hold a visit already walked to the booking rule: it is a record, not a booking', async () => {
    const { tx, service } = harness(
      { status: 'TECHNICIAN_SUBMITTED' },
      { duplicate: { id: LATER_MOVE_OUT, assignments: [] } },
    );
    await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'Retype' });
    const asked = tx.inspection.findFirst.mock.calls.map(([call]) => call.where);
    expect(asked.some((where) => 'scheduledAt' in where && !('completedAt' in where))).toBe(false);
  });

  it("refuses a second move-out in the same console job, as the job's one-of-each-kind rule would", async () => {
    const { service, tx } = harness({ jobId: CONSOLE_JOB }, { jobSibling: { id: LATER_MOVE_OUT } });
    await expect(
      service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'Retype' }),
    ).rejects.toMatchObject({ code: 'JOB_ALREADY_HAS_KIND', message: 'This job already has a move-out inspection.' });
    expect(tx.inspection.update).not.toHaveBeenCalled();
  });

  it('the same type is no change: nothing written, nobody told', async () => {
    const { prisma, events, service } = harness();
    const answer = await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_IN' as never, reason: 'Same' });
    expect(answer).toEqual({ reportTitle: null, reportDate: null, inspectionType: 'MOVE_IN' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('a title alone changes only the title, as before', async () => {
    const { tx, events, service, audits } = harness();
    await service.updateReportDetails(office, JOB, { reportTitle: 'Unit B', reason: 'Two units' });
    expect(tx.inspection.update).toHaveBeenCalledTimes(1);
    expect(tx.inspectionComparison.findMany).not.toHaveBeenCalled();
    expect(audits().map((audit) => audit.action)).toEqual(['INSPECTION_REPORT_DETAILS_CHANGED']);
    expect(events.publish).not.toHaveBeenCalled();
  });

  describe('the titles that name it (2026-12-17: "Also rename in Jobber")', () => {
    afterEach(() => delete process.env.JOBBER_PUSH_EDITS_ENABLED);

    const jobberMoveIn = {
      jobberVisitTitle: 'Zone 2 - Move in inspection',
      jobberVisitId: 'visit-1',
      jobberJobId: 'jobber-job-1',
    };

    it("swaps the kind's words in the visit's title and the console job's, and tells Jobber the visit's and the job's", async () => {
      process.env.JOBBER_PUSH_EDITS_ENABLED = 'true';
      const { tx, service, audits } = harness(
        { ...jobberMoveIn, jobId: CONSOLE_JOB },
        { job: { id: CONSOLE_JOB, title: 'Move-in inspection, filter change' } },
      );

      await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'It was the move-out' });

      expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: JOB }, data: { jobberVisitTitle: 'Zone 2 - Move out inspection' } });
      expect(tx.job.update).toHaveBeenCalledWith({ where: { id: CONSOLE_JOB }, data: { title: 'Move-out inspection, filter change' } });
      // Queued for the worker, in the same transaction: the visit's title, then the job's, read from Jobber when sent.
      expect(tx.jobberOutboundTask.upsert.mock.calls.map(([call]) => call.create)).toEqual([
        expect.objectContaining({ inspectionId: JOB, kind: 'VISIT_EDIT', jobberVisitId: 'visit-1', jobberJobId: 'jobber-job-1' }),
        expect.objectContaining({ inspectionId: JOB, kind: 'JOB_TITLE_EDIT', jobberVisitId: 'visit-1', jobberJobId: 'jobber-job-1' }),
      ]);
      expect(audits()).toEqual([
        expect.objectContaining({
          action: 'INSPECTION_TYPE_CHANGED',
          metadata: expect.objectContaining({
            sentToJobber: ['VISIT_EDIT', 'JOB_TITLE_EDIT'],
            titles: {
              visit: { before: 'Zone 2 - Move in inspection', after: 'Zone 2 - Move out inspection' },
              job: { before: 'Move-in inspection, filter change', after: 'Move-out inspection, filter change' },
              bookings: [],
            },
          }),
        }),
      ]);
    });

    it('renames here while pushing edits to Jobber is switched off, and queues nothing', async () => {
      process.env.JOBBER_PUSH_EDITS_ENABLED = 'false';
      const { tx, service, audits } = harness(jobberMoveIn);

      await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'It was the move-out' });

      expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: JOB }, data: { jobberVisitTitle: 'Zone 2 - Move out inspection' } });
      expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
      expect(audits()[0]!.metadata).toMatchObject({ sentToJobber: [] });
    });

    it('leaves a title that names neither kind, and still asks for the Jobber job to be read', async () => {
      process.env.JOBBER_PUSH_EDITS_ENABLED = 'true';
      const { tx, service, audits } = harness({ ...jobberMoveIn, jobberVisitTitle: 'Unit B walkthrough' });

      await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'It was the move-out' });

      expect(tx.inspection.update.mock.calls.some(([call]) => 'jobberVisitTitle' in call.data)).toBe(false);
      // The visit's title is not sent; the job's is read from Jobber and only renamed if it names the old kind.
      expect(tx.jobberOutboundTask.upsert.mock.calls.map(([call]) => call.create.kind)).toEqual(['JOB_TITLE_EDIT']);
      expect(audits()[0]!.metadata).toMatchObject({ sentToJobber: ['JOB_TITLE_EDIT'], titles: { visit: null } });
    });

    it('a booking not sent to Jobber yet makes its job under the new title', async () => {
      const { tx, service, audits } = harness(
        { jobberVisitTitle: 'Move-in inspection' },
        { bookings: [{ id: 'booking-1', jobTitle: 'Move-in inspection' }] },
      );

      await service.updateReportDetails(office, JOB, { inspectionType: 'MOVE_OUT' as never, reason: 'It is the move-out' });

      expect(tx.jobberOutboundTask.findMany.mock.calls[0]![0].where).toEqual({
        organizationId: ORG,
        inspectionId: JOB,
        kind: 'VISIT_CREATE',
        status: { in: ['PENDING', 'FAILED'] },
      });
      expect(tx.jobberOutboundTask.update).toHaveBeenCalledWith({ where: { id: 'booking-1' }, data: { jobTitle: 'Move-out inspection' } });
      expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: JOB }, data: { jobberVisitTitle: 'Move-out inspection' } });
      // No visit in Jobber yet: the booking carries both titles, so no edit is queued.
      expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
      expect(audits()[0]!.metadata).toMatchObject({
        titles: { bookings: [{ taskId: 'booking-1', before: 'Move-in inspection', after: 'Move-out inspection' }] },
      });
    });
  });

  it('takes the type in the body, and only a known one', async () => {
    const errors = async (body: object) =>
      (await validate(plainToInstance(InspectionReportDetailsDto, body), { whitelist: true, forbidNonWhitelisted: true })).map(
        (error) => error.property,
      );
    expect(await errors({ inspectionType: 'MOVE_OUT', reason: 'Retype' })).toEqual([]);
    expect(await errors({ inspectionType: 'MOVING_OUT', reason: 'Retype' })).toEqual(['inspectionType']);
  });
});
