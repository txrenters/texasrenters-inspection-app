import { InspectionStatus } from '@prisma/client';

import type { JobberVisit } from '../src/integrations/jobber/jobber.schemas';
import { JobberSyncWorker, type JobberSyncResult } from '../src/workers/jobber-sync/jobber-sync.worker';

/**
 * A job still to do that the office gives to another technician in Jobber.
 *
 * 2026-12-03: a move-in reopened for a reservice (IN_PROGRESS, nobody had
 * started it here) was given to another technician in Jobber. The sync moved
 * it to Jobber's day but kept the technician it had, because it treated
 * anything not SCHEDULED as work already begun. The technician Jobber sent had
 * nothing on the phone, and the office booked a second move-in by hand.
 * People and ids are invented.
 */

const MOSES = { id: 'tech-moses', email: 'moses@example.com' };
const AMY = { id: 'tech-amy', email: 'amy@example.com' };

const givenTo = (person: { email: string }) =>
  ({
    id: 'visit-1',
    assignedUsers: { nodes: [{ id: 'jobber-user-1', email: { raw: person.email }, name: { full: null } }] },
  }) as unknown as JobberVisit;

function sync(inspection: { status: InspectionStatus; startedAt: Date | null }, current: string | null = AMY.id) {
  const tx = {
    inspectionAssignment: { update: jest.fn().mockResolvedValue({}), create: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(inspection) },
    inspectionAssignment: {
      findFirst: jest.fn().mockResolvedValue(current ? { id: 'assignment-1', technicianId: current } : null),
    },
    userProfile: { findMany: jest.fn().mockResolvedValue([MOSES, AMY]) },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const worker = new JobberSyncWorker(prisma as never, {} as never, {} as never) as unknown as {
    applyAssignment: (
      organizationId: string,
      visit: JobberVisit,
      inspectionId: string,
      result: JobberSyncResult,
    ) => Promise<void>;
  };
  const result = { assigned: 0 } as JobberSyncResult;
  return {
    tx,
    result,
    run: () => worker.applyAssignment('org-1', givenTo(MOSES), 'inspection-1', result),
  };
}

const STARTED = new Date('2026-11-30T15:00:00.000Z');

describe('a job still to do, given to another technician in Jobber', () => {
  it.each([
    ['reopened for a reservice, not started here', InspectionStatus.IN_PROGRESS],
    ['waiting on a follow-up, not started here', InspectionStatus.FOLLOW_UP_REQUIRED],
    ['scheduled', InspectionStatus.SCHEDULED],
  ])('goes to the technician Jobber names when %s', async (_, status) => {
    const { tx, result, run } = sync({ status, startedAt: null });

    await run();

    expect(tx.inspectionAssignment.update).toHaveBeenCalledWith({
      where: { id: 'assignment-1' },
      data: expect.objectContaining({ isCurrent: false, reason: 'Reassigned in Jobber.' }),
    });
    expect(tx.inspectionAssignment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ inspectionId: 'inspection-1', technicianId: MOSES.id, assignedById: null }),
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'INSPECTION_REASSIGNED_FROM_JOBBER', entityId: 'inspection-1' }),
    });
    expect(result.assigned).toBe(1);
  });
});

describe('work begun here keeps its technician', () => {
  it.each([
    ['started here', { status: InspectionStatus.IN_PROGRESS, startedAt: STARTED }],
    ['reopened after a walk recorded here', { status: InspectionStatus.IN_PROGRESS, startedAt: STARTED }],
    ['waiting on a follow-up after a walk here', { status: InspectionStatus.FOLLOW_UP_REQUIRED, startedAt: STARTED }],
    ['submitted', { status: InspectionStatus.TECHNICIAN_SUBMITTED, startedAt: null }],
    ['completed', { status: InspectionStatus.COMPLETED, startedAt: null }],
    ['cancelled', { status: InspectionStatus.CANCELLED, startedAt: null }],
  ])('when %s', async (_, inspection) => {
    const { tx, result, run } = sync(inspection);

    await run();

    expect(tx.inspectionAssignment.update).not.toHaveBeenCalled();
    expect(tx.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(result.assigned).toBe(0);
  });

  it('still records the first technician on finished work that has none', async () => {
    // A move-in the sync recovers arrives complete with nobody named: Jobber's
    // assignee is its history, not a rewrite of it.
    const { tx, run } = sync({ status: InspectionStatus.COMPLETED, startedAt: null }, null);

    await run();

    expect(tx.inspectionAssignment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ technicianId: MOSES.id }),
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'INSPECTION_ASSIGNED_FROM_JOBBER' }),
    });
  });
});
