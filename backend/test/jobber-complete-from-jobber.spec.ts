import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { InspectionStatus, InspectionType } from '@prisma/client';
import { NOTHING_FROM_APP_PREFIX, NOTHING_FROM_APP_REASON } from '@texasrenters/shared';

import {
  JobberSyncWorker,
  type JobberSyncResult,
} from '../src/workers/jobber-sync/jobber-sync.worker';
import type { JobberVisit } from '../src/integrations/jobber/jobber.schemas';

/**
 * Technicians are still closing work in Jobber while this app is rolled out,
 * so the common case is a visit finished there that was never opened here.
 * Without this the inspection sits SCHEDULED for ever — the sync window only
 * reaches seven days back, so once the visit falls out of it nothing ever
 * looks at that inspection again.
 */
const visit = (completedAt: string | null, visitStatus = 'COMPLETED'): JobberVisit =>
  ({
    id: 'visit-1',
    completedAt,
    visitStatus,
    startAt: '2026-09-01T05:00:00Z',
  }) as unknown as JobberVisit;

const emptyResult = (): JobberSyncResult => ({
  correlationId: 'c1',
  visitsSeen: 1,
  imported: 0,
  rescheduled: 0,
  unmatched: 0,
  rejected: 0,
  alreadyComplete: 0,
  notSynced: 0,
  assigned: 0,
  completedFromJobber: 0,
  withdrawn: 0,
  skipped: 0,
  truncated: false,
});

type InspectionRow = {
  id: string;
  status: InspectionStatus;
  startedAt: Date | null;
  inspectionType: InspectionType;
};

/** What is already on the server for the inspection: a video and/or a photo. */
type Evidence = { media?: boolean; photo?: boolean };

function workerWith(updatedCount = 1, evidence: Evidence = {}) {
  const tx = {
    inspection: { updateMany: jest.fn().mockResolvedValue({ count: updatedCount }) },
    inspectionMedia: { findFirst: jest.fn().mockResolvedValue(evidence.media ? { id: 'media-1' } : null) },
    inspectionPhoto: { findFirst: jest.fn().mockResolvedValue(evidence.photo ? { id: 'photo-1' } : null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    jobberOutboundTask: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const worker = new JobberSyncWorker(prisma as never, {} as never, {} as never);
  const warn = jest.spyOn((worker as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined);
  // Reached directly: it is private, and the alternative is standing up the
  // whole paged run to exercise nine lines of branch.
  const invoke = (
    worker as unknown as {
      completeFromJobber: (
        organizationId: string,
        visit: JobberVisit,
        inspection: InspectionRow,
        result: JobberSyncResult,
      ) => Promise<void>;
    }
  ).completeFromJobber.bind(worker);

  const complete = async (
    inspection: InspectionRow,
    v: JobberVisit = visit('2026-09-01T17:05:07Z'),
    result = emptyResult(),
  ) => {
    await invoke('org-1', v, inspection, result);
    return result;
  };
  return { tx, complete, warn };
}

const updateData = (tx: { inspection: { updateMany: jest.Mock } }) =>
  tx.inspection.updateMany.mock.calls[0][0].data as Record<string, unknown>;

// An occupied inspection: the types not walked on video are closed as they always were.
const scheduled: InspectionRow = {
  id: 'insp-1',
  status: InspectionStatus.SCHEDULED,
  startedAt: null,
  inspectionType: InspectionType.OCCUPIED,
};

const auditMetadata = (tx: { auditLog: { create: jest.Mock } }) =>
  (tx.auditLog.create.mock.calls[0][0].data as { metadata: Record<string, unknown> }).metadata;

describe('closing an inspection because Jobber finished the visit', () => {
  it('marks it COMPLETED without finalizing it', async () => {
    // finalizedAt is an administrator sign-off on a report, it freezes the
    // evidence permanently, and spec §11 reserves it for a human. A webhook may
    // not claim it — least of all for an inspection holding no evidence at all.
    const { tx, complete } = workerWith();
    const result = await complete(scheduled);

    expect(updateData(tx).status).toBe(InspectionStatus.COMPLETED);
    expect(updateData(tx)).not.toHaveProperty('finalizedAt');
    expect(updateData(tx)).not.toHaveProperty('finalizedById');
    expect(result.completedFromJobber).toBe(1);
  });

  it('records the Jobber completion time, not the moment the sync happened to run', async () => {
    // The window reaches seven days back, so a completion is routinely seen
    // days late. Stamping now would put the wrong date on finished work.
    const { tx, complete } = workerWith();
    await complete(scheduled);
    expect((updateData(tx).completedAt as Date).toISOString()).toBe('2026-09-01T17:05:07.000Z');
  });

  it('leaves work already started in this app alone', async () => {
    // Once a technician has started, this app holds evidence and its own
    // lifecycle owns the outcome — an administrator finalizes it.
    const { tx, complete } = workerWith();
    const result = await complete({
      ...scheduled,
      status: InspectionStatus.IN_PROGRESS,
      startedAt: new Date('2026-09-01T14:00:00Z'),
    });
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
    expect(result.completedFromJobber).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it('does not act on the echo of our own completion push', async () => {
    // Submitting pushes visitComplete to Jobber, which fires VISIT_COMPLETE
    // straight back at us. Without this guard that round trip would rewrite a
    // submitted inspection behind the reviewer's back.
    const { tx, complete } = workerWith();
    for (const status of [
      InspectionStatus.TECHNICIAN_SUBMITTED,
      InspectionStatus.REVIEW_REQUIRED,
      InspectionStatus.COMPLETED,
    ])
      await complete({ ...scheduled, status, startedAt: new Date() });
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
  });

  it('re-asserts the status in the WHERE clause, not only in the read', async () => {
    // The read runs outside the transaction, so a technician who starts the
    // inspection in between would otherwise have their work closed underneath
    // them by a webhook.
    const { tx, complete } = workerWith();
    await complete(scheduled);
    const where = tx.inspection.updateMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.status).toBe(InspectionStatus.SCHEDULED);
    expect(where.startedAt).toBeNull();
    expect(where.organizationId).toBe('org-1');
  });

  it('writes no audit row when that race is lost', async () => {
    const { tx, complete } = workerWith(0);
    const result = await complete(scheduled);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(result.completedFromJobber).toBe(0);
  });

  it('records that no inspection was actually carried out here', async () => {
    // The point of the audit row: there is no report behind this completion,
    // and a later reader must not assume there is one.
    const { tx, complete } = workerWith();
    await complete(scheduled);
    const data = tx.auditLog.create.mock.calls[0][0].data as {
      action: string;
      metadata: Record<string, unknown>;
    };
    expect(data.action).toBe('INSPECTION_COMPLETED_FROM_JOBBER');
    expect(data.metadata.capturedInApp).toBe(false);
  });

  it('trusts a completedAt timestamp even when the status label says otherwise', async () => {
    // visitStatus is a derived label Jobber may add values to; completedAt is a
    // fact. The same rule the import path already applies.
    const { tx, complete } = workerWith();
    await complete(scheduled, visit('2026-09-01T17:05:07Z', 'LATE'));
    expect(tx.inspection.updateMany).toHaveBeenCalled();
  });

  it('falls back to now when Jobber reports completion with no timestamp', async () => {
    const { tx, complete } = workerWith();
    await complete(scheduled, visit(null, 'COMPLETED'));
    expect(updateData(tx).completedAt).toBeInstanceOf(Date);
  });
});

/**
 * A move-in or move-out is walked on video. When Jobber closes one the phone
 * never started, with no video or photo on the server, the completion has no
 * report behind it. One property's move-in was closed like that on 11-30, and
 * nobody knew until the office opened an empty report the next day.
 */
describe('a move-in or move-out Jobber closes with nothing from the app', () => {
  const moveIn: InspectionRow = { ...scheduled, inspectionType: InspectionType.MOVE_IN };
  const moveOut: InspectionRow = { ...scheduled, inspectionType: InspectionType.MOVE_OUT };

  it.each([moveIn, moveOut])('is flagged, still COMPLETED, when nothing arrived ($inspectionType)', async (row) => {
    const { tx, complete, warn } = workerWith();
    const result = await complete(row);

    // Jobber is right that the visit is finished: the status says so, and the
    // reason says there is nothing behind it.
    expect(updateData(tx).status).toBe(InspectionStatus.COMPLETED);
    expect(updateData(tx).completionBlockedReason).toBe(NOTHING_FROM_APP_REASON);
    expect(updateData(tx)).not.toHaveProperty('finalizedAt');
    expect(result.completedFromJobber).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'jobber_completed_with_nothing_from_app', inspectionId: 'insp-1' }),
    );
  });

  it('records in the audit row that no video or photo had arrived', async () => {
    const { tx, complete } = workerWith();
    await complete(moveIn);
    expect(auditMetadata(tx)).toMatchObject({
      capturedInApp: false,
      appEvidence: false,
      flaggedNothingFromApp: true,
    });
  });

  it('looks for the evidence inside the transaction, for this inspection only', async () => {
    const { tx, complete } = workerWith();
    await complete(moveIn);
    expect(tx.inspectionMedia.findFirst.mock.calls[0][0].where).toEqual({ inspectionId: 'insp-1' });
    expect(tx.inspectionPhoto.findFirst.mock.calls[0][0].where).toEqual({ inspectionId: 'insp-1' });
  });

  it.each([
    ['a video', { media: true }],
    ['a photo', { photo: true }],
    ['both', { media: true, photo: true }],
  ] as const)('is closed as before when %s had arrived', async (_, evidence) => {
    const { tx, complete, warn } = workerWith(1, evidence);
    const result = await complete(moveIn);

    expect(updateData(tx).status).toBe(InspectionStatus.COMPLETED);
    expect(updateData(tx)).not.toHaveProperty('completionBlockedReason');
    expect(result.completedFromJobber).toBe(1);
    expect(auditMetadata(tx)).toMatchObject({ appEvidence: true, flaggedNothingFromApp: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('flags nothing, and logs nothing, when the race with the technician is lost', async () => {
    const { tx, complete, warn } = workerWith(0);
    const result = await complete(moveIn);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(result.completedFromJobber).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves a move-in the technician started alone, as before', async () => {
    const { tx, complete } = workerWith();
    const result = await complete({ ...moveIn, status: InspectionStatus.IN_PROGRESS, startedAt: new Date() });
    expect(tx.inspection.updateMany).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
  });

  it.each([
    InspectionType.OCCUPIED,
    InspectionType.BACK_TO_MARKET,
    InspectionType.HVAC,
    InspectionType.AC_FILTER_DELIVERY,
    InspectionType.ROOF,
    InspectionType.MAINTENANCE,
  ])('closes %s exactly as before, evidence or not', async (inspectionType) => {
    // Often finished in Jobber alone while the app is rolled out: flagging
    // them would bury the move-ins that matter.
    const { tx, complete, warn } = workerWith();
    await complete({ ...scheduled, inspectionType });

    expect(updateData(tx)).toEqual({ status: InspectionStatus.COMPLETED, completedAt: expect.any(Date) });
    expect(tx.inspectionMedia.findFirst).not.toHaveBeenCalled();
    expect(tx.inspectionPhoto.findFirst).not.toHaveBeenCalled();
    expect(auditMetadata(tx)).not.toHaveProperty('appEvidence');
    expect(auditMetadata(tx)).not.toHaveProperty('flaggedNothingFromApp');
    expect(warn).not.toHaveBeenCalled();
  });
});

/**
 * The completions made before this release, flagged by a migration (8 in
 * production on 12-02). Read as text, as the job-number backfill is: the
 * tests mock Prisma, so no spec here runs SQL.
 */
describe('the backfill of earlier completions', () => {
  const sql = readFileSync(
    join(__dirname, '../prisma/migrations/202612020002_flag_empty_jobber_completions/migration.sql'),
    'utf8',
  );

  it('writes a reason the console recognises', () => {
    // The console matches the prefix (`completedWithNothingFromApp`): one that
    // drifted from it would flag nothing on the list.
    expect(sql).toContain(`"completionBlockedReason" = '${NOTHING_FROM_APP_PREFIX}`);
  });

  it('flags only move-ins and move-outs the sync closed, still as it left them, with nothing on the server', () => {
    expect(sql).toContain(`i."inspectionType" IN ('MOVE_IN', 'MOVE_OUT')`);
    expect(sql).toContain(`i."status" = 'COMPLETED'`);
    expect(sql).toContain('i."startedAt" IS NULL');
    expect(sql).toContain('i."finalizedAt" IS NULL');
    // Never overwrites a reason somebody gave, "Could not get in" among them.
    expect(sql).toContain('i."completionBlockedReason" IS NULL');
    // Not the visits the sync created already finished: those were walked elsewhere.
    expect(sql).toContain(`a."action" = 'INSPECTION_COMPLETED_FROM_JOBBER'`);
    expect(sql).toMatch(/a\."organizationId" = i\."organizationId"/);
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "InspectionMedia" AS m WHERE m."inspectionId" = i."id")');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "InspectionPhoto" AS p WHERE p."inspectionId" = i."id")');
  });

  it('records each one it flags in the audit log, in its own organization', () => {
    expect(sql).toContain(`'INSPECTION_FLAGGED_NOTHING_FROM_APP'`);
    expect(sql).toMatch(/RETURNING i\."id", i\."organizationId"/);
    expect(sql).toContain(`'backfill', true`);
  });
});

describe('where the completion check sits in applyChanges', () => {
  const WORKER = readFileSync(
    join(__dirname, '..', 'src', 'workers', 'jobber-sync', 'jobber-sync.worker.ts'),
    'utf8',
  );

  it('runs before the reschedule comparison', () => {
    // A completed visit is not a move. Comparing its window would either do
    // nothing or mistake the completion for a change of plan.
    const completion = WORKER.indexOf('this.completeFromJobber');
    const reschedule = WORKER.indexOf('const window = visitWindow(visit)');
    expect(completion).toBeGreaterThan(-1);
    expect(reschedule).toBeGreaterThan(completion);
  });

  it('runs after assignment is reconciled, so we still record who did the work', () => {
    const assignment = WORKER.indexOf(
      'await this.applyAssignment(organizationId, visit, inspectionId, result)',
    );
    expect(assignment).toBeGreaterThan(-1);
    expect(WORKER.indexOf('this.completeFromJobber')).toBeGreaterThan(assignment);
  });
});
