jest.mock('../src/admin/inspection-creation', () => ({
  resolveInspectionPlan: jest.fn(),
  insertInspection: jest.fn(),
}));

import { InspectionType, JobberOutboundKind, JobberOutboundStatus, JobberVisitImportStatus } from '@prisma/client';

import { insertInspection, resolveInspectionPlan } from '../src/admin/inspection-creation';
import { ApplicationError } from '../src/common/errors';
import type { JobberVisit } from '../src/integrations/jobber/jobber.schemas';
import { JobberSyncWorker, type JobberSyncResult } from '../src/workers/jobber-sync/jobber-sync.worker';
import { rescheduleRequestDelegate } from './support/reschedule-request-mock';

/**
 * A visit done here that the office reopened in Jobber and moved to a later
 * day: a reservice, booked as a job of its own (the office, 2026-12-03: "book
 * it automatically"). People, places and ids are invented.
 */

const NOV_25 = new Date('2026-11-25T00:00:00.000Z');
const DEC_3 = new Date('2026-12-03T00:00:00.000Z');

/** Reopened in Jobber and put on Dec 3, all day. */
const MOVED_TO_DEC_3 = {
  id: 'visit-1',
  startAt: '2026-12-03T06:00:00Z',
  allDay: true,
  title: 'Zone 2 - Occupied inspection',
  instructions: 'Gate code on file',
  job: { id: 'job-1', jobNumber: 20001 },
} as unknown as JobberVisit;

const result = (): JobberSyncResult =>
  ({ imported: 0, skipped: 0, assigned: 0 }) as JobberSyncResult;

function sync({
  original = {},
  unsentCompletions = 0,
  claimed = 1,
  activeLease = true,
}: {
  original?: Record<string, unknown>;
  unsentCompletions?: number;
  claimed?: number;
  activeLease?: boolean;
} = {}) {
  const tx = {
    inspection: { updateMany: jest.fn().mockResolvedValue({ count: claimed }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    rescheduleRequest: rescheduleRequestDelegate(),
  };
  const prisma = {
    jobberOutboundTask: { count: jest.fn().mockResolvedValue(unsentCompletions) },
    inspection: {
      findFirst: jest.fn().mockResolvedValue({
        inspectionType: InspectionType.OCCUPIED,
        propertywareBuildingId: 'building-1',
        propertywareUnitId: 'unit-1',
        propertywareLeaseId: 'lease-1',
        parentInspectionId: null,
        inspectionRound: 1,
        _count: { jobberCompanions: 0 },
        ...original,
      }),
    },
    propertywareLease: { findFirst: jest.fn().mockResolvedValue(activeLease ? { id: 'lease-1' } : null) },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const worker = new JobberSyncWorker(prisma as never, {} as never, {} as never) as unknown as {
    applyAssignment: jest.Mock;
    bookReservice: (
      organizationId: string,
      visit: JobberVisit,
      done: { id: string; scheduledAt: Date },
      result: JobberSyncResult,
    ) => Promise<string | null>;
  };
  worker.applyAssignment = jest.fn().mockResolvedValue(undefined);
  const outcome = result();
  const run = (visit: JobberVisit = MOVED_TO_DEC_3, scheduledAt: Date = NOV_25) =>
    worker.bookReservice('org-1', visit, { id: 'done-1', scheduledAt }, outcome);
  return { run, prisma, tx, worker, outcome };
}

beforeEach(() => {
  jest.mocked(resolveInspectionPlan).mockReset().mockResolvedValue({ scopedAreas: [{}, {}] } as never);
  jest.mocked(insertInspection).mockReset().mockResolvedValue({ id: 'reservice-1' } as never);
});

describe('a done visit given a later day in Jobber', () => {
  it('books a reservice on the new day, at the same property, of the same kind', async () => {
    const { run } = sync();

    await run();

    expect(resolveInspectionPlan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: 'org-1',
        buildingId: 'building-1',
        unitId: 'unit-1',
        leaseId: 'lease-1',
        inspectionType: InspectionType.OCCUPIED,
        scheduledAt: DEC_3,
      }),
    );
    expect(jest.mocked(insertInspection).mock.calls[0]![2]).toMatchObject({
      source: 'JOBBER',
      createdById: null,
      jobberVisitId: 'visit-1',
      jobberJobId: 'job-1',
      jobberVisitTitle: 'Zone 2 - Occupied inspection',
      parentInspectionId: 'done-1',
      inspectionRound: 2,
    });
  });

  it('moves the visit from the done inspection to the reservice, claimed on the visit id', async () => {
    const { run, tx } = sync();

    await run();

    expect(tx.inspection.updateMany).toHaveBeenCalledWith({
      where: { id: 'done-1', organizationId: 'org-1', jobberVisitId: 'visit-1' },
      data: { jobberVisitId: null },
    });
    expect(tx.jobberVisitImport.updateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', jobberVisitId: 'visit-1' },
      data: { status: JobberVisitImportStatus.IMPORTED, inspectionId: 'reservice-1', failureCode: null, failureMessage: null },
    });
  });

  it("gives the reservice Jobber's technician, and says which job it booked", async () => {
    const { run, worker, outcome } = sync();

    await expect(run()).resolves.toBe('reservice-1');

    expect(worker.applyAssignment).toHaveBeenCalledWith('org-1', MOVED_TO_DEC_3, 'reservice-1', outcome);
    expect(outcome.imported).toBe(1);
  });

  it('says on both inspections what happened', async () => {
    const { run, tx } = sync();

    await run();

    const rows = tx.auditLog.create.mock.calls.map(([{ data }]) => data);
    expect(rows).toEqual([
      expect.objectContaining({
        action: 'INSPECTION_CREATED_FROM_JOBBER',
        entityId: 'reservice-1',
        metadata: expect.objectContaining({ reserviceOf: 'done-1', jobberVisitId: 'visit-1' }),
      }),
      expect.objectContaining({
        action: 'INSPECTION_RESERVICE_BOOKED_FROM_JOBBER',
        entityId: 'done-1',
        metadata: expect.objectContaining({ reserviceId: 'reservice-1' }),
      }),
    ]);
  });

  it('names the first walk as the parent of a second reservice, and counts the round', async () => {
    const { run } = sync({ original: { parentInspectionId: 'first-walk', inspectionRound: 2 } });

    await run();

    expect(jest.mocked(insertInspection).mock.calls[0]![2]).toMatchObject({
      parentInspectionId: 'first-walk',
      inspectionRound: 3,
    });
  });

  it('leaves off a lease that has since ended', async () => {
    const { run } = sync({ activeLease: false });

    await run();

    expect(jest.mocked(resolveInspectionPlan).mock.calls[0]![1]).toMatchObject({ leaseId: null });
  });

  it('books nothing when another pass already moved the visit', async () => {
    const { run, worker, outcome } = sync({ claimed: 0 });

    await run();

    expect(insertInspection).not.toHaveBeenCalled();
    expect(worker.applyAssignment).not.toHaveBeenCalled();
    expect(outcome.imported).toBe(0);
  });
});

describe('a done visit whose new day is not taken for a reservice', () => {
  it('books nothing for the same day or an earlier one', async () => {
    const { run, prisma } = sync();

    await expect(run(MOVED_TO_DEC_3, DEC_3)).resolves.toBeNull();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.jobberVisitImport.updateMany.mock.calls[0]![0].data).toMatchObject({
      failureCode: 'JOBBER_RESCHEDULE_NEEDS_REVIEW',
    });
  });

  it('books nothing while the completion is still on its way to Jobber', async () => {
    const { run, prisma } = sync({ unsentCompletions: 1 });

    await run();

    expect(prisma.jobberOutboundTask.count).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        inspectionId: 'done-1',
        kind: JobberOutboundKind.VISIT_COMPLETED,
        status: { not: JobberOutboundStatus.SENT },
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.jobberVisitImport.updateMany.mock.calls[0]![0].data).toMatchObject({
      failureCode: 'JOBBER_RESERVICE_NOT_BOOKED',
      failureMessage: expect.stringContaining('has not been told this visit is done'),
    });
  });

  it('leaves a visit that booked two jobs to a person', async () => {
    const { run, prisma } = sync({ original: { _count: { jobberCompanions: 1 } } });

    await run();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.jobberVisitImport.updateMany.mock.calls[0]![0].data).toMatchObject({
      failureCode: 'JOBBER_RESERVICE_NOT_BOOKED',
      failureMessage: expect.stringContaining('two jobs'),
    });
  });

  it('says why when a booking rule refuses it, and leaves the visit where it was', async () => {
    const { run, prisma, worker } = sync();
    jest
      .mocked(insertInspection)
      .mockRejectedValue(new ApplicationError(409, 'DUPLICATE_INSPECTION', 'This inspection is already booked for that day.'));

    await run();

    // The claim ran in the same transaction, so the refusal rolls it back.
    expect(worker.applyAssignment).not.toHaveBeenCalled();
    expect(prisma.jobberVisitImport.updateMany.mock.calls[0]![0].data).toEqual({
      failureCode: 'JOBBER_RESERVICE_NOT_BOOKED',
      failureMessage:
        'Jobber gave this done visit a new day, 2026-12-03, and its reservice could not be booked here: This inspection is already booked for that day.',
    });
  });

  it('still fails on anything that is not a booking rule', async () => {
    const { run } = sync();
    jest.mocked(insertInspection).mockRejectedValue(new Error('connection reset'));

    await expect(run()).rejects.toThrow('connection reset');
  });
});
