import { UserRole } from '@texasrenters/shared';

import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';
import { ZERO_EVIDENCE } from './support/prisma-evidence';
import { rescheduleRequestDelegate } from './support/reschedule-request-mock';

/**
 * Changes made in the console to a visit Jobber already has are queued for
 * Jobber, when the console's edits are pushed. People and ids invented.
 */

const user: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000003',
  authUserId: 'auth-coordinator',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Coordinator',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
};

const JOBBER_VISIT = { jobberVisitId: 'visit-9', jobberJobId: 'job-9' };

const existing = (overrides: Record<string, unknown> = {}) => ({
  id: 'inspection-1',
  status: 'SCHEDULED',
  propertywareBuildingId: 'property-1',
  propertywareUnitId: null,
  inspectionType: 'MOVE_IN',
  scheduledAt: new Date('2026-10-02T00:00:00.000Z'),
  // 9:00 to 10:30 in Texas (CDT) on the 2nd.
  scheduledStartAt: new Date('2026-10-02T14:00:00.000Z'),
  scheduledEndAt: new Date('2026-10-02T15:30:00.000Z'),
  jobberVisitId: 'visit-9',
  ...overrides,
});

function build(inspection: ReturnType<typeof existing>) {
  const tx = {
    inspection: {
      // The reschedule clash check first (no clash), then the push's own read.
      findFirst: jest.fn().mockResolvedValueOnce(null).mockResolvedValue(JOBBER_VISIT),
      update: jest.fn().mockResolvedValue(inspection),
    },
    // Not a benefit-package visit: no quarter plan stop moves with it.
    tbpQuarterPlanStop: { findFirst: jest.fn().mockResolvedValue(null) },
    inspectionAssignment: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    rescheduleRequest: rescheduleRequestDelegate(),
    jobberOutboundTask: {
      upsert: jest.fn().mockResolvedValue({ id: 'task-1' }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const prisma = {
    ...ZERO_EVIDENCE,
    inspection: { findFirst: jest.fn().mockResolvedValue(inspection) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  return { service: new AdminService(prisma as never, new PresenceService()), tx, prisma };
}

const queuedKinds = (tx: ReturnType<typeof build>['tx']) =>
  tx.jobberOutboundTask.upsert.mock.calls.map((call) => call[0].where.organizationId_inspectionId_kind.kind);

describe('console changes to a Jobber visit, when they are pushed', () => {
  const previous = { ...process.env };
  beforeEach(() => {
    process.env.JOBBER_BOOKING_ENABLED = 'true';
  });
  afterEach(() => {
    process.env = { ...previous };
  });

  it('moves the visit to a new day at the same Texas times, and queues it for Jobber', async () => {
    const { service, tx } = build(existing());

    await service.updateInspection(user, 'inspection-1', { scheduledAt: '2026-10-09T00:00:00.000Z' });

    const data = tx.inspection.update.mock.calls[0][0].data;
    expect(data.scheduledAt).toEqual(new Date('2026-10-09T00:00:00.000Z'));
    expect(data.scheduledStartAt).toEqual(new Date('2026-10-09T14:00:00.000Z'));
    expect(data.scheduledEndAt).toEqual(new Date('2026-10-09T15:30:00.000Z'));
    expect(queuedKinds(tx)).toEqual(['VISIT_RESCHEDULE']);
  });

  it('queues nothing for the same day, which the edit form always sends back', async () => {
    const { service, tx } = build(existing());
    await service.updateInspection(user, 'inspection-1', { scheduledAt: '2026-10-02T00:00:00.000Z', priority: 'HIGH' });
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });

  it('queues the cancellation of a Jobber visit', async () => {
    const { service, tx } = build(existing());
    tx.inspection.findFirst = jest.fn().mockResolvedValue(JOBBER_VISIT);

    await service.updateInspection(user, 'inspection-1', { status: 'CANCELLED', cancellationReason: 'Tenant left early' });

    expect(queuedKinds(tx)).toEqual(['VISIT_CANCEL']);
  });

  it('writes the edited Details and queues them, auditing only that they changed', async () => {
    const { service, tx } = build(existing());
    tx.inspection.findFirst = jest.fn().mockResolvedValue(JOBBER_VISIT);

    await service.updateJobberVisit(user, 'inspection-1', {
      title: ' 100 Main St - Zone 3 - Move in Inspection ',
      details: 'Gate Code: 4321',
    });

    expect(tx.inspection.update).toHaveBeenCalledWith({
      where: { id: 'inspection-1' },
      data: { jobberVisitTitle: '100 Main St - Zone 3 - Move in Inspection', jobberVisitDetails: 'Gate Code: 4321' },
    });
    expect(queuedKinds(tx)).toEqual(['VISIT_EDIT']);
    const audit = tx.auditLog.create.mock.calls.map((call) => call[0].data).find((row) => row.action === 'JOBBER_VISIT_EDITED');
    expect(audit.metadata).toEqual({ titleChanged: true, afterVisit: false });
  });

  // Submitted is done (2026-10-05). Waiting for COMPLETED, which nobody
  // finalizes into any more, let a walked visit be re-dated or cancelled, and
  // the change pushed to a visit Jobber already completed.
  it('neither re-dates nor cancels a visit the technician has submitted', async () => {
    for (const status of ['TECHNICIAN_SUBMITTED', 'REVIEW_REQUIRED']) {
      const { service, tx } = build(existing({ status }));
      await expect(
        service.updateInspection(user, 'inspection-1', { scheduledAt: '2026-10-09T00:00:00.000Z' }),
      ).rejects.toMatchObject({ status: 409, code: 'INSPECTION_FINALIZED' });
      await expect(
        service.updateInspection(user, 'inspection-1', { status: 'CANCELLED', cancellationReason: 'x' }),
      ).rejects.toMatchObject({ status: 409 });
      expect(tx.inspection.update).not.toHaveBeenCalled();
      expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
    }
  });

  // Its instructions at any stage, sent to Jobber (the office, 2026-12-17: "any stage, sent to Jobber").
  it('changes the instructions of a finished visit too, sends them to Jobber, and says it was after the visit', async () => {
    for (const status of ['TECHNICIAN_SUBMITTED', 'REVIEW_REQUIRED', 'COMPLETED']) {
      const { service, tx } = build(existing({ status }));
      tx.inspection.findFirst = jest.fn().mockResolvedValue(JOBBER_VISIT);

      await service.updateJobberVisit(user, 'inspection-1', { details: 'Gate Code: 4321' });

      expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: 'inspection-1' }, data: { jobberVisitDetails: 'Gate Code: 4321' } });
      expect(queuedKinds(tx)).toEqual(['VISIT_EDIT']);
      const audit = tx.auditLog.create.mock.calls.map((call) => call[0].data).find((row) => row.action === 'JOBBER_VISIT_EDITED');
      expect(audit.metadata).toEqual({ titleChanged: false, afterVisit: true });
    }
  });

  it('refuses the instructions of a cancelled visit', async () => {
    const { service, prisma } = build(existing({ status: 'CANCELLED' }));
    await expect(
      service.updateJobberVisit(user, 'inspection-1', { details: 'Anything' }),
    ).rejects.toMatchObject({ status: 409, code: 'INSPECTION_CANCELLED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // A job made here, or a work order never booked in Jobber: nothing to send, kept here.
  it('keeps the instructions of a job Jobber has no visit for here, sending nothing', async () => {
    const { service, tx } = build(existing({ jobberVisitId: null }));
    tx.inspection.findFirst = jest.fn().mockResolvedValue({ jobberVisitId: null, jobberJobId: null });

    await service.updateJobberVisit(user, 'inspection-1', { details: 'Bring the ladder' });

    expect(tx.inspection.update).toHaveBeenCalledWith({ where: { id: 'inspection-1' }, data: { jobberVisitDetails: 'Bring the ladder' } });
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });

  // The sync copies the first job's Details onto the second: a change here would not last.
  it('refuses the second job on one Jobber visit, whose instructions follow the first', async () => {
    const { service, prisma } = build(existing({ jobberVisitId: null, jobberCompanionOfId: 'inspection-0' }));
    await expect(
      service.updateJobberVisit(user, 'inspection-1', { details: 'Anything' }),
    ).rejects.toMatchObject({ status: 409, code: 'JOBBER_COMPANION' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('edits a booking not yet sent without queueing anything: the booking carries it', async () => {
    const { service, tx } = build(existing({ jobberVisitId: null }));
    tx.jobberOutboundTask.findFirst.mockResolvedValue({ id: 'booking-1' });
    tx.inspection.findFirst = jest.fn().mockResolvedValue({ jobberVisitId: null, jobberJobId: null });

    await service.updateJobberVisit(user, 'inspection-1', { details: 'Gate Code: 4321' });

    expect(tx.inspection.update).toHaveBeenCalled();
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });
});

describe('console changes to a Jobber visit, when they are not pushed', () => {
  const previous = { ...process.env };
  beforeEach(() => {
    delete process.env.JOBBER_BOOKING_ENABLED;
    delete process.env.JOBBER_PUSH_EDITS_ENABLED;
  });
  afterEach(() => {
    process.env = { ...previous };
  });

  it('still refuses a new date, and says where to change it', async () => {
    const { service, prisma } = build(existing());
    await expect(
      service.updateInspection(user, 'inspection-1', { scheduledAt: '2026-10-09T00:00:00.000Z' }),
    ).rejects.toMatchObject({ status: 409, code: 'SCHEDULED_IN_JOBBER' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('cancels here without touching Jobber', async () => {
    const { service, tx } = build(existing());
    await service.updateInspection(user, 'inspection-1', { status: 'CANCELLED', cancellationReason: 'Tenant left early' });
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });

  it('refuses to edit the Details of a visit Jobber has', async () => {
    const { service } = build(existing());
    await expect(
      service.updateJobberVisit(user, 'inspection-1', { details: 'Anything' }),
    ).rejects.toMatchObject({ status: 409, code: 'JOBBER_EDITS_OFF' });
  });
});

// The office, 2026-12-21, shown Edit visit for a visit Jobber does not have, with a day and
// nothing else: "if we remove jobber it should be the same as jobber ui".
describe('the hours of a visit only this app has', () => {
  const own = (overrides: Record<string, unknown> = {}) => existing({ jobberVisitId: null, ...overrides });
  const written = (tx: ReturnType<typeof build>['tx']) => tx.inspection.update.mock.calls[0][0].data;

  it('are saved as Texas clock times on the day it is on', async () => {
    const { service, tx } = build(own({ scheduledStartAt: null, scheduledEndAt: null }));

    await service.updateInspection(user, 'inspection-1', { startTime: '13:00', endTime: '14:30' });

    // 1:00 to 2:30 p.m. in Texas (CDT) on the 2nd.
    expect(written(tx).scheduledStartAt).toEqual(new Date('2026-10-02T18:00:00.000Z'));
    expect(written(tx).scheduledEndAt).toEqual(new Date('2026-10-02T19:30:00.000Z'));
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });

  it('go on the new day when the day moves with them', async () => {
    const { service, tx } = build(own());

    await service.updateInspection(user, 'inspection-1', {
      scheduledAt: '2026-10-09T00:00:00.000Z',
      startTime: '08:00',
      endTime: '09:00',
    });

    expect(written(tx).scheduledStartAt).toEqual(new Date('2026-10-09T13:00:00.000Z'));
    expect(written(tx).scheduledEndAt).toEqual(new Date('2026-10-09T14:00:00.000Z'));
  });

  it('are cleared by Anytime', async () => {
    const { service, tx } = build(own());

    await service.updateInspection(user, 'inspection-1', { anytime: true });

    expect(written(tx)).toMatchObject({ scheduledStartAt: null, scheduledEndAt: null });
  });

  it('go with the visit to a new day when only the day is moved', async () => {
    const { service, tx } = build(own());

    await service.updateInspection(user, 'inspection-1', { scheduledAt: '2026-10-09T00:00:00.000Z' });

    expect(written(tx).scheduledStartAt).toEqual(new Date('2026-10-09T14:00:00.000Z'));
    expect(written(tx).scheduledEndAt).toEqual(new Date('2026-10-09T15:30:00.000Z'));
  });

  it('are left alone by a save that names none', async () => {
    const { service, tx } = build(own());

    await service.updateInspection(user, 'inspection-1', { internalNotes: 'Call first' });

    expect(written(tx)).not.toHaveProperty('scheduledStartAt');
    expect(written(tx)).not.toHaveProperty('scheduledEndAt');
  });

  it('are refused with one time missing, or an end not after the start', async () => {
    const { service, tx } = build(own());

    await expect(service.updateInspection(user, 'inspection-1', { startTime: '09:00' })).rejects.toMatchObject({
      status: 422,
      code: 'VISIT_HOURS_INCOMPLETE',
    });
    await expect(
      service.updateInspection(user, 'inspection-1', { startTime: '09:00', endTime: '09:00' }),
    ).rejects.toMatchObject({ status: 422, code: 'VISIT_HOURS_BACKWARDS' });
    expect(tx.inspection.update).not.toHaveBeenCalled();
  });

  it('are refused for a visit Jobber holds: those are changed through its own Edit visit', async () => {
    const { service, tx } = build(existing());

    await expect(
      service.updateInspection(user, 'inspection-1', { startTime: '09:00', endTime: '10:00' }),
    ).rejects.toMatchObject({ status: 409, code: 'HOURS_IN_JOBBER' });
    expect(tx.inspection.update).not.toHaveBeenCalled();
  });
});
