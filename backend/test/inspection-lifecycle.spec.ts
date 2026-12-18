import { InspectionStatus } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import { PresenceService } from '../src/realtime/presence.service';
import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianService } from '../src/technician/technician.service';
import { ZERO_EVIDENCE } from './support/prisma-evidence';
import { rescheduleRequestDelegate } from './support/reschedule-request-mock';

const admin: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000003',
  authUserId: 'auth-admin',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Administrator',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: [],
  mustChangePassword: false,
  // Added with `principalType`; these fixtures are people, not integrations.
  principalType: 'USER',
};

const technician: AuthenticatedUser = {
  ...admin,
  id: '10000000-0000-4000-8000-000000000004',
  authUserId: 'auth-technician',
  roles: [UserRole.INSPECTION_TECHNICIAN],
};

function reviewableInspection(status: InspectionStatus = InspectionStatus.REVIEW_REQUIRED) {
  return { id: 'insp-1', status, propertywareBuildingId: null, propertywareUnitId: null };
}

describe('inspection status lifecycle (spec §11)', () => {
  function submission(extra: Record<string, unknown> = {}) {
    const record = {
      id: 'insp-1',
      inspectionType: 'MOVE_IN',
      baselineInspectionId: null,
      baselineInspection: null,
      scheduledAt: new Date('2026-07-25T09:00:00.000Z'),
      status: InspectionStatus.IN_PROGRESS,
      priority: 'STANDARD',
      internalNotes: null,
      propertywareUnit: null,
      propertywareBuilding: null,
      areas: [],
      ...extra,
    };
    const prisma: {
      inspection: { findFirst: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
      jobberOutboundTask: { create: jest.Mock; updateMany: jest.Mock };
      inspectionArea: { count: jest.Mock };
      rescheduleRequest: ReturnType<typeof rescheduleRequestDelegate>;
      $transaction: jest.Mock;
    } = {
      inspection: {
        findFirst: jest.fn().mockResolvedValue(record),
        update: jest.fn().mockResolvedValue({ ...record, status: InspectionStatus.TECHNICIAN_SUBMITTED }),
        // Submitted once (2026-11-14): the claim on an inspection still in progress.
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      inspectionArea: { count: jest.fn().mockResolvedValue(0) },
      jobberOutboundTask: { create: jest.fn(), updateMany: jest.fn() },
      rescheduleRequest: rescheduleRequestDelegate(),
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      { queue: jest.fn(), advanceInspection: jest.fn().mockResolvedValue(undefined) } as never,
    );
    return { service, prisma };
  }

  // Submitted is done (the office, 2026-10-05): nobody finalizes any more, and
  // a later inspection's move-in link reads `completedAt`.
  it('records the completion with the submission, and the technician as the report’s owner', async () => {
    const { service, prisma } = submission({ source: 'JOBBER', jobberVisitId: 'visit-1', jobberJobId: 'job-1' });

    await service.completeInspection(technician, 'insp-1');

    expect(prisma.inspection.update.mock.calls[0][0].data).toMatchObject({
      status: InspectionStatus.TECHNICIAN_SUBMITTED,
      completedAt: expect.any(Date),
    });
    // The owner is what lets the Jobber note carry the report link, which
    // waited for a finalizer that no longer comes.
    expect(prisma.jobberOutboundTask.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: 'VISIT_COMPLETED', createdById: technician.id }),
    });
  });

  it('technician submission sets TECHNICIAN_SUBMITTED, never COMPLETED', async () => {
    const record = {
      id: 'insp-1',
      inspectionType: 'MOVE_OUT',
      baselineInspectionId: null,
      baselineInspection: null,
      scheduledAt: new Date('2026-07-25T09:00:00.000Z'),
      status: InspectionStatus.IN_PROGRESS,
      priority: 'STANDARD',
      internalNotes: null,
      propertywareUnit: null,
      propertywareBuilding: {
        id: 'b1',
        name: 'Building',
        addressLine1: '1 Main St',
        city: 'Austin',
        state: 'TX',
        postalCode: '78701',
      },
      areas: [],
    };
    const advanceInspection = jest.fn().mockResolvedValue(undefined);
    // Annotated because $transaction refers to `prisma` itself.
    const prisma: {
      inspection: { findFirst: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
      jobberOutboundTask: { create: jest.Mock; updateMany: jest.Mock };
      inspectionArea: { count: jest.Mock };
      rescheduleRequest: ReturnType<typeof rescheduleRequestDelegate>;
      $transaction: jest.Mock;
    } = {
      inspection: {
        findFirst: jest.fn().mockResolvedValue(record),
        update: jest
          .fn()
          .mockResolvedValue({ ...record, status: InspectionStatus.TECHNICIAN_SUBMITTED }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      inspectionArea: { count: jest.fn().mockResolvedValue(0) },
      jobberOutboundTask: { create: jest.fn(), updateMany: jest.fn() },
      rescheduleRequest: rescheduleRequestDelegate(),
      // Submission now enqueues the Jobber completion in the same transaction,
      // so submitted and "Jobber will be told" commit together.
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      { queue: jest.fn(), advanceInspection } as never,
    );

    await service.completeInspection(technician, 'insp-1');

    expect(prisma.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'insp-1' },
        data: expect.objectContaining({
          status: InspectionStatus.TECHNICIAN_SUBMITTED,
          submittedAt: expect.any(Date),
        }),
      }),
    );
    // Submission must not stamp completion.
    expect(prisma.inspection.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: InspectionStatus.COMPLETED }),
      }),
    );
    expect(advanceInspection).toHaveBeenCalledWith('insp-1');
    // Nothing is pushed for an inspection this app scheduled itself: the
    // record carries no Jobber source, so there is no visit to complete.
    expect(prisma.jobberOutboundTask.create).not.toHaveBeenCalled();
  });

  it('blocks finalization while findings await review unless an override is documented', async () => {
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: { findFirst: jest.fn().mockResolvedValue(reviewableInspection()) },
      inspectionFinding: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([
          { title: 'Cracked tile', propertyArea: { name: 'Kitchen' } },
          { title: 'Scuffed baseboard', propertyArea: { name: 'Hall' } },
        ]),
      },
      inspectionMedia: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn(),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await expect(service.finalizeInspection(admin, 'insp-1', {})).rejects.toMatchObject({
      status: 409,
      code: 'INSPECTION_HAS_UNRESOLVED_ITEMS',
      // Names what is blocking, and says nothing about the zero recordings —
      // the old wording printed both counts and left the reviewer to work out
      // which half mattered.
      message: expect.stringContaining('Kitchen — Cracked tile'),
    });
    await expect(service.finalizeInspection(admin, 'insp-1', {})).rejects.not.toMatchObject({
      message: expect.stringContaining('recording'),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // The room condition summary must never be one of the counted rows: it is
    // narrative, the review screen hides it, and an administrator has no
    // control that clears it.
    const [[query]] = prisma.inspectionFinding.findMany.mock.calls;
    expect(query.where.NOT).toEqual({ findingType: 'NO_CHANGE', title: 'Room condition summary' });
  });

  it('finalizes with a documented override, recording the finalizer and audit trail', async () => {
    const tx = {
      inspection: {
        update: jest.fn().mockResolvedValue({}),
        // Read by the Jobber completion enqueue, which runs inside this
        // transaction so that "finalized" and "Jobber will be told" commit
        // together. MANUAL means there is no Jobber visit and it does nothing.
        findFirst: jest
          .fn()
          .mockResolvedValue({ source: 'MANUAL', jobberVisitId: null, jobberJobId: null }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
      jobberOutboundTask: { create: jest.fn().mockResolvedValue({}) },
    };
    const detail = { id: 'insp-1', status: InspectionStatus.COMPLETED };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(reviewableInspection())
          .mockResolvedValueOnce(detail),
      },
      inspectionFinding: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest
          .fn()
          .mockResolvedValue([{ title: 'Cracked tile', propertyArea: { name: 'Kitchen' } }]),
      },
      inspectionMedia: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    // By value, not by reference. `inspection()` returns a spread carrying
    // `baselineMissing` and an `evidence` tally, so identity no longer holds —
    // but what this asserts is that finalizing hands back the inspection
    // detail, which it still does. `toEqual` rather than `toMatchObject`, so
    // the shape stays pinned and a field appearing here is a decision rather
    // than a drift.
    await expect(
      service.finalizeInspection(admin, 'insp-1', { overrideReason: 'Owner approved closure' }),
    ).resolves.toEqual({
      ...detail,
      baselineMissing: undefined,
      evidence: { areas: 0, findings: 0, media: 0, photos: 0, responses: 0 },
      // Whether the date is Jobber's to change: the edit form locks it when it
      // is, because the sync would put Jobber's date back.
      scheduledInJobber: false,
      // Nothing on the visit is still owed, so it is not partially complete.
      openWork: null,
      // The Jobber booking this console asked for; none for this inspection.
      jobberBooking: null,
      // No console edit waiting for Jobber, and edits are not pushed here.
      jobberPushes: [],
      jobberEditsPushed: false,
      // Nothing photographed or recorded, so no span to time the inspection by.
      inspectionWorked: null,
      // The office has not dated the report itself.
      reportDate: null,
      // The job's header: not a benefit-package visit, and no property to ask about.
      tbpVisit: false,
      zone: null,
      tbp: null,
      occupancy: null,
      // No room with anything written on it, and no note from the office.
      areaNotes: [],
      officeNotes: [],
    });
    expect(tx.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'insp-1' },
        data: expect.objectContaining({
          status: InspectionStatus.COMPLETED,
          finalizedById: admin.id,
          finalizedAt: expect.any(Date),
          completedAt: expect.any(Date),
          followUpRequired: false,
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'INSPECTION_FINALIZED',
          metadata: expect.objectContaining({
            override: true,
            overrideReason: 'Owner approved closure',
          }),
        }),
      }),
    );
  });

  it('serves the rooms the technician wrote on, in walk order, and not the rows they came from', async () => {
    const room = (id: string, order: number, name: string, technicianNote: string) => ({
      id,
      completionStatus: 'COMPLETE',
      technicianNote,
      // Left behind by a room resumed after it was skipped.
      skipReason: 'Locked',
      propertyArea: { name, inspectionOrder: order, floor: null },
    });
    const prisma = {
      ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'insp-1',
          status: InspectionStatus.COMPLETED,
          areas: [room('b', 2, 'Garage', 'Door sticks.'), room('a', 1, 'Kitchen', 'Sink drips.')],
        }),
      },
      inspectionMedia: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    };
    const service = new AdminService(prisma as never, new PresenceService());

    const detail = await service.inspection(admin, 'insp-1');

    expect(detail.areaNotes).toEqual([
      { id: 'a', name: 'Kitchen', floorName: null, note: 'Sink drips.', skipReason: null },
      { id: 'b', name: 'Garage', floorName: null, note: 'Door sticks.', skipReason: null },
    ]);
    expect(detail).not.toHaveProperty('areas');
    expect(prisma.inspection.findFirst.mock.calls[0][0].select.officeNotes.orderBy).toEqual({ createdAt: 'desc' });
    // Only the rooms with something on them: a house has a dozen, most with nothing.
    expect(prisma.inspection.findFirst.mock.calls[0][0].select.areas.where).toEqual({
      OR: [{ technicianNote: { not: null } }, { skipReason: { not: null } }],
    });
  });

  it('queues the Jobber completion in the same transaction as the sign-off', async () => {
    // The two must commit together: calling Jobber at this point instead would
    // let a network error roll back a sign-off that has already frozen the
    // evidence, and finalizing without queueing would strand Jobber for ever.
    const tx = {
      inspection: {
        update: jest.fn().mockResolvedValue({}),
        findFirst: jest
          .fn()
          .mockResolvedValue({ source: 'JOBBER', jobberVisitId: 'visit-1', jobberJobId: 'job-1' }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
      jobberOutboundTask: { create: jest.fn().mockResolvedValue({ id: 'task-1' }) },
    };
    const detail = { id: 'insp-1', status: InspectionStatus.COMPLETED };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(reviewableInspection())
          .mockResolvedValueOnce(detail),
      },
      inspectionFinding: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      inspectionMedia: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await service.finalizeInspection(admin, 'insp-1', {});

    expect(tx.jobberOutboundTask.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          inspectionId: 'insp-1',
          jobberVisitId: 'visit-1',
          kind: 'VISIT_COMPLETED',
          createdById: admin.id,
        }),
      }),
    );
  });

  it('rejects finalizing an inspection the technician has not submitted', async () => {
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest.fn().mockResolvedValue(reviewableInspection(InspectionStatus.SCHEDULED)),
      },
      inspectionFinding: { count: jest.fn() },
      inspectionMedia: { count: jest.fn() },
      $transaction: jest.fn(),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await expect(service.finalizeInspection(admin, 'insp-1', {})).rejects.toMatchObject({
      status: 409,
      code: 'INSPECTION_NOT_REVIEWABLE',
    });
    expect(prisma.inspectionFinding.count).not.toHaveBeenCalled();
  });

  it('marks an inspection TBD with a reason and audit event', async () => {
    const tx = {
      inspection: { update: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
    };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(reviewableInspection())
          .mockResolvedValueOnce({ id: 'insp-1', status: InspectionStatus.TBD }),
      },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await service.markInspectionTbd(admin, 'insp-1', { reason: 'Awaiting owner response' });
    expect(tx.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: InspectionStatus.TBD,
          tbdReason: 'Awaiting owner response',
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'INSPECTION_MARKED_TBD' }),
      }),
    );
  });

  it('requires a follow-up with a planned date and tasks', async () => {
    const tx = {
      inspection: { update: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
    };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(reviewableInspection())
          .mockResolvedValueOnce({ id: 'insp-1', status: InspectionStatus.FOLLOW_UP_REQUIRED }),
      },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await service.requireInspectionFollowUp(admin, 'insp-1', {
      dueAt: '2026-08-01T00:00:00.000Z',
      tasks: 'Re-check the roof',
      reason: 'Weather blocked access',
    });
    expect(tx.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: InspectionStatus.FOLLOW_UP_REQUIRED,
          followUpRequired: true,
          followUpDueAt: expect.any(Date),
          followUpTasks: 'Re-check the roof',
        }),
      }),
    );
  });

  function reopenPrisma(from: InspectionStatus, currentAssignments = 1, updated = 1) {
    const tx = {
      inspection: { updateMany: jest.fn().mockResolvedValue({ count: updated }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
      // Reopening withdraws a Jobber completion push that has not gone yet.
      jobberOutboundTask: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(reviewableInspection(from))
          .mockResolvedValueOnce({ id: 'insp-1', status: InspectionStatus.IN_PROGRESS }),
      },
      // findMany, not count: reopen needs the technician ids so it can tell
      // each of them, which a count cannot address.
      inspectionAssignment: {
        findMany: jest.fn().mockResolvedValue(
          Array.from({ length: currentAssignments }, (_, index) => ({
            technicianId: `tech-${index + 1}`,
          })),
        ),
      },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    return { tx, prisma };
  }

  it('withdraws a Jobber completion push that has not gone out yet', async () => {
    // Submission enqueues the push and the outbox drains on a five-minute
    // cron. Without this, an inspection reopened inside that window still tells
    // Jobber the visit finished, minutes after the office decided it had not.
    const { tx, prisma } = reopenPrisma(InspectionStatus.TECHNICIAN_SUBMITTED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'Kitchen video is unusable' });

    const call = tx.jobberOutboundTask.deleteMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(call.where.inspectionId).toBe('insp-1');
    // Only unsent work. A push already delivered is left alone: the visit did
    // physically happen, which is what Jobber's completion records, and the
    // unique constraint stops the next submission sending it twice.
    expect(JSON.stringify(call.where.status)).not.toContain('SENT');
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({ jobberPushWithdrawn: true }),
        }),
      }),
    );
  });

  it('tells every assigned technician, in real time', async () => {
    /**
     * The gap this closes. Reopen published only a cache invalidation, which
     * refreshes the web console and reaches nobody in the field: the inspection
     * reappeared in the technician's queue on their next sixty-second poll,
     * with no signal and no explanation. Every other admin action that moves
     * work already publishes here.
     */
    const { prisma } = reopenPrisma(InspectionStatus.TECHNICIAN_SUBMITTED, 2);
    const technicianEvents = { publish: jest.fn() };
    const service = new AdminService(prisma as never, new PresenceService(), technicianEvents as never);

    await service.reopenInspection(admin, 'insp-1', { reason: 'Garage was never captured' });

    expect(technicianEvents.publish).toHaveBeenCalledTimes(2);
    expect(technicianEvents.publish).toHaveBeenCalledWith('tech-1', 'insp-1', 'REOPENED');
    expect(technicianEvents.publish).toHaveBeenCalledWith('tech-2', 'insp-1', 'REOPENED');
  });

  it('stores the reason where the technician can read it', async () => {
    // It used to live only in the audit metadata, which no technician endpoint
    // reads — so the office had to phone them.
    const { tx, prisma } = reopenPrisma(InspectionStatus.COMPLETED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: '  Garage was never captured  ' });

    const [{ data }] = tx.inspection.updateMany.mock.calls[0];
    expect(data.reopenReason).toBe('Garage was never captured');
  });

  it('reopens a finalized inspection back to IN_PROGRESS', async () => {
    const { tx, prisma } = reopenPrisma(InspectionStatus.COMPLETED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'Garage was never captured' });

    // IN_PROGRESS is the only status that puts the inspection back in the
    // technician's queue.
    const [{ data, where }] = tx.inspection.updateMany.mock.calls[0];
    expect(data.status).toBe(InspectionStatus.IN_PROGRESS);
    // The finalization stamp OUTLIVES the reopen. Two guards — technician
    // photo deletion and renaming a technician-created area — key on it, and
    // nulling it would let a technician hard-delete evidence out of an
    // inspection that had already been finalized and possibly shared.
    expect(data).not.toHaveProperty('finalizedAt');
    expect(data).not.toHaveProperty('finalizedById');
    expect(data).not.toHaveProperty('completedAt');
    // Re-asserted in the WHERE clause: the status check ran outside this
    // transaction, so a concurrent finalize could otherwise slip in between.
    expect(where.status.in).toContain(InspectionStatus.COMPLETED);
    expect(where.status.in).not.toContain(InspectionStatus.CANCELLED);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'INSPECTION_REOPENED' }),
      }),
    );
  });

  it('scopes the lookup to the caller’s organization', async () => {
    const { prisma } = reopenPrisma(InspectionStatus.COMPLETED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'Another area' });

    expect(prisma.inspection.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'insp-1', organizationId: admin.organizationId }),
      }),
    );
  });

  it('records the reason against the actor, which is the point of requiring it', async () => {
    const { tx, prisma } = reopenPrisma(InspectionStatus.COMPLETED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'Garage was never captured' });

    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: admin.id,
          metadata: expect.objectContaining({
            reason: 'Garage was never captured',
            wasFinalized: true,
            fromStatus: InspectionStatus.COMPLETED,
          }),
        }),
      }),
    );
  });

  it('refuses, and writes no audit row, when the status changed mid-transaction', async () => {
    // updateMany matching nothing means a concurrent transition won the race.
    const { tx, prisma } = reopenPrisma(InspectionStatus.COMPLETED, 1, 0);
    const service = new AdminService(prisma as never, new PresenceService());

    await expect(
      service.reopenInspection(admin, 'insp-1', { reason: 'One more room' }),
    ).rejects.toMatchObject({ status: 409, code: 'INSPECTION_NOT_REOPENABLE' });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('reopens from a mid-review state without clearing the administrator determination', async () => {
    const { tx, prisma } = reopenPrisma(InspectionStatus.FOLLOW_UP_REQUIRED);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'Re-shoot the roof' });

    // Reopening is how a follow-up gets actioned, not proof it is resolved:
    // clearing the determination would destroy why the inspection was held.
    const [{ data }] = tx.inspection.updateMany.mock.calls[0];
    expect(data.status).toBe(InspectionStatus.IN_PROGRESS);
    expect(data).not.toHaveProperty('followUpRequired');
    expect(data).not.toHaveProperty('tbdReason');
  });

  it.each([InspectionStatus.SCHEDULED, InspectionStatus.IN_PROGRESS])(
    'refuses to reopen a %s inspection, which was never submitted',
    async (status) => {
      const { tx, prisma } = reopenPrisma(status);
      const service = new AdminService(prisma as never, new PresenceService());

      await expect(
        service.reopenInspection(admin, 'insp-1', { reason: 'nothing to reopen' }),
      ).rejects.toMatchObject({ status: 409, code: 'INSPECTION_NOT_REOPENABLE' });
      expect(tx.inspection.updateMany).not.toHaveBeenCalled();
    },
  );

  it('refuses to reopen a cancelled inspection', async () => {
    const { tx, prisma } = reopenPrisma(InspectionStatus.CANCELLED);
    const service = new AdminService(prisma as never, new PresenceService());

    await expect(
      service.reopenInspection(admin, 'insp-1', { reason: 'changed our mind' }),
    ).rejects.toMatchObject({ status: 409, code: 'INSPECTION_CANCELLED' });
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
  });

  it('records that a reopened inspection has nobody assigned', async () => {
    const { tx, prisma } = reopenPrisma(InspectionStatus.COMPLETED, 0);
    const service = new AdminService(prisma as never, new PresenceService());

    await service.reopenInspection(admin, 'insp-1', { reason: 'One more room' });

    // Not refused — the admin may be about to assign it — but a reopened
    // inspection with no technician reaches nobody, so the trail says so.
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({ hadCurrentAssignment: false }),
        }),
      }),
    );
  });
});

describe('evidence behind a finalized inspection survives a reopen', () => {
  function photoPrisma(status: InspectionStatus, finalizedAt: Date | null) {
    return {
      inspectionPhoto: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'photo-1',
          storageKey: 'k',
          inspectionId: 'inspection-1',
          inspectionAreaId: 'area-1',
          captureType: 'AREA_OVERVIEW',
          capturedAt: new Date('2026-07-30T15:00:00.000Z'),
          sha256: null,
          findingId: null,
          checklistItemId: null,
          metadata: null,
          inspectionArea: { inspection: { status, finalizedAt }, propertyArea: { name: 'Kitchen' } },
        }),
        delete: jest.fn().mockResolvedValue({}),
      },
      // A deletion is written down in the same transaction it happens in.
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((work: unknown[]) => Promise.all(work)),
    };
  }

  it('refuses deletion once the inspection has been finalized, even while reopened', async () => {
    // The regression this guards: reopen returns the inspection to
    // IN_PROGRESS, and a status-only check handed the still-assigned
    // technician the ability to hard-delete a photo — and its stored object —
    // out of a report that was already closed and possibly shared.
    const prisma = photoPrisma(InspectionStatus.IN_PROGRESS, new Date('2026-08-01T00:00:00.000Z'));
    const objectDelete = jest.fn();
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      { delete: objectDelete } as never,
      {} as never,
    );

    await expect(service.deletePhoto(technician, 'photo-1')).rejects.toMatchObject({
      status: 409,
      code: 'INSPECTION_FINALIZED',
    });
    expect(prisma.inspectionPhoto.delete).not.toHaveBeenCalled();
    // The stored object matters as much as the row: it is the evidence.
    expect(objectDelete).not.toHaveBeenCalled();
  });

  it('still allows deletion on an inspection that was never finalized', async () => {
    const prisma = photoPrisma(InspectionStatus.IN_PROGRESS, null);
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      { delete: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );

    await expect(service.deletePhoto(technician, 'photo-1')).resolves.toEqual({ deleted: true });
    expect(prisma.inspectionPhoto.delete).toHaveBeenCalled();
  });
});

describe('duplicate area merge (spec §16)', () => {
  it('reassigns evidence, demotes a conflicting primary, aliases the name, and audits', async () => {
    const tx = {
      inspectionArea: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'area-src',
            propertyAreaId: 'pa-src',
            propertyArea: { name: 'Kitchen' },
          })
          .mockResolvedValueOnce({
            id: 'area-tgt',
            propertyAreaId: 'pa-tgt',
            propertyArea: { name: 'Kitchenette' },
          }),
        delete: jest.fn().mockResolvedValue({}),
      },
      inspectionMedia: {
        count: jest.fn().mockResolvedValue(1), // target already has a primary
        findMany: jest.fn().mockResolvedValue([{ id: 'm-src-primary' }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      inspectionPhoto: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      mediaUploadSession: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      inspectionAreaStatusHistory: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      inspectionFinding: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
      propertyAreaAlias: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
    };
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: { findFirst: jest.fn().mockResolvedValue(reviewableInspection()) },
      inspectionArea: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    };
    const service = new AdminService(prisma as never, new PresenceService());

    await expect(
      service.mergeInspectionAreas(admin, 'insp-1', {
        sourceAreaId: 'area-src',
        targetAreaId: 'area-tgt',
      }),
    ).resolves.toMatchObject({
      movedMedia: 1,
      movedPhotos: 2,
      movedFindings: 3,
      demotedPrimaries: 1,
    });

    // The conflicting source primary is demoted to an additional clip.
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['m-src-primary'] } },
        data: expect.objectContaining({ recordingType: 'ADDITIONAL_ISSUE' }),
      }),
    );
    // Media and findings are reassigned to the target.
    expect(tx.inspectionMedia.updateMany).toHaveBeenCalledWith({
      where: { inspectionAreaId: 'area-src' },
      data: { inspectionAreaId: 'area-tgt' },
    });
    expect(tx.inspectionFinding.updateMany).toHaveBeenCalledWith({
      where: { inspectionId: 'insp-1', propertyAreaId: 'pa-src' },
      data: { propertyAreaId: 'pa-tgt' },
    });
    // Source name preserved as an alias; source area removed; decision audited.
    expect(tx.propertyAreaAlias.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ propertyAreaId: 'pa-tgt', alias: 'Kitchen' }),
      }),
    );
    expect(tx.inspectionArea.delete).toHaveBeenCalledWith({ where: { id: 'area-src' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'INSPECTION_AREAS_MERGED' }),
      }),
    );
  });

  it('refuses to merge an area into itself', async () => {
    const prisma = {
    ...ZERO_EVIDENCE, inspection: { findFirst: jest.fn() }, $transaction: jest.fn() };
    const service = new AdminService(prisma as never, new PresenceService());
    await expect(
      service.mergeInspectionAreas(admin, 'insp-1', {
        sourceAreaId: 'area-1',
        targetAreaId: 'area-1',
      }),
    ).rejects.toMatchObject({ status: 422, code: 'INVALID_MERGE' });
  });
});
