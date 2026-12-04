jest.mock('../src/admin/inspection-creation', () => ({
  resolveInspectionPlan: jest.fn(),
  insertInspection: jest.fn(),
}));

import { JobberLinkStatus } from '@prisma/client';

import { insertInspection, resolveInspectionPlan } from '../src/admin/inspection-creation';
import type { JobberVisit } from '../src/integrations/jobber/jobber.schemas';
import { rankBootstrapVisits } from '../src/planning/tbp-plan.service';
import { dayOf, JobberSyncWorker, type JobberSyncResult } from '../src/workers/jobber-sync/jobber-sync.worker';
import { rescheduleRequestDelegate } from './support/reschedule-request-mock';

/**
 * A Jobber visit is on the Texas day of its start (2026-12-04).
 *
 * The sync dated a visit by the UTC date of its start, the Texas day only before
 * 6 p.m. A benefit-package visit at 7:33 p.m. on Fri Nov 27 -- 01:33 on the 28th
 * in UTC -- was filed here on Sat Nov 28, and the first daily check listed it as
 * Jobber's day differing. The Day view always read the Texas day. Ids and
 * addresses invented.
 */

const ORG = '00000000-0000-4000-8000-000000000001';
/** 7:33 p.m. on Fri Nov 27 in Texas (CST). */
const FRIDAY_EVENING = '2026-11-28T01:33:00Z';
const NOV_27 = new Date('2026-11-27T00:00:00.000Z');
const NOV_28 = new Date('2026-11-28T00:00:00.000Z');

const day = (iso: string) => dayOf(iso).toISOString().slice(0, 10);

describe('the day a Jobber visit is on', () => {
  it('is the Texas day of its start, in the evening too', () => {
    expect(day(FRIDAY_EVENING)).toBe('2026-11-27');
    // 8:30 p.m. on Oct 9 in summer time (CDT) is 01:30 on the 10th in UTC.
    expect(day('2026-10-10T01:30:00Z')).toBe('2026-10-09');
    // A minute before midnight in Texas is still that day.
    expect(day('2026-12-04T05:59:00Z')).toBe('2026-12-03');
    expect(day('2026-12-03T15:00:00Z')).toBe('2026-12-03');
  });

  it('leaves a whole-day visit, at Texas midnight, on its own day', () => {
    expect(day('2026-11-16T06:00:00Z')).toBe('2026-11-16');
    expect(day('2026-10-09T05:00:00Z')).toBe('2026-10-09');
  });
});

const result = (): JobberSyncResult => ({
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

describe('importing a visit that starts in the evening', () => {
  const TITLE = '9 Example St - Zone 2 - Q4 Filter Drop+ HVAC Inspection + Occupied inspection';

  beforeEach(() => {
    (resolveInspectionPlan as jest.Mock).mockReset().mockImplementation(async (_tx, input: { inspectionType: string }) => ({
      inspectionType: input.inspectionType,
      scopedAreas: [],
    }));
    (insertInspection as jest.Mock)
      .mockReset()
      .mockResolvedValueOnce({ id: 'inspection-hvac' })
      .mockResolvedValueOnce({ id: 'inspection-occupied' });
  });

  it("files it on Jobber's day, and looks for a job booked by hand around that day", async () => {
    const tx = {
      tbpQuarterPlanStop: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
    };
    const prisma = {
      jobberVisitImport: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({ id: 'row-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
      inspection: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      propertywareTenant: { findMany: jest.fn().mockResolvedValue([{ managementPlan: 'Premium' }]) },
      $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const mapping = {
      resolveProperty: jest.fn().mockResolvedValue({
        id: 'link-1',
        status: JobberLinkStatus.LINKED,
        propertywareBuildingId: 'building-1',
        propertywareUnitId: null,
        propertywareLeaseId: null,
      }),
    };
    const worker = new JobberSyncWorker(prisma as never, {} as never, mapping as never) as unknown as {
      applyAssignment: jest.Mock;
      processVisit: (...args: unknown[]) => Promise<void>;
    };
    worker.applyAssignment = jest.fn().mockResolvedValue(undefined);
    const rules = jest.requireActual('../src/integrations/jobber/jobber.visit-type').visitTypeRules({});
    const counts = { imported: 0, skipped: 0, notSynced: 0, unmatched: 0, alreadyComplete: 0, rejected: 0 };

    await worker.processVisit(
      ORG,
      {
        id: 'visit-1',
        title: TITLE,
        instructions: null,
        startAt: FRIDAY_EVENING,
        endAt: '2026-11-28T02:33:00Z',
        allDay: false,
        completedAt: null,
        visitStatus: 'UPCOMING',
        job: { id: 'job-1', jobNumber: 20625 },
        property: { id: 'jobber-property-1', address: { street1: '9 Example St' } },
        client: { id: 'client-1', name: 'Tenant' },
      },
      {},
      rules,
      counts,
    );

    // Both jobs on Friday, the start itself kept to the minute.
    const plans = (resolveInspectionPlan as jest.Mock).mock.calls.map((call) => call[1]);
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.scheduledAt).toEqual(NOV_27);
      expect(plan.scheduledStartAt).toEqual(new Date(FRIDAY_EVENING));
    }
    // The week either side of Friday, not of Saturday.
    // The first look is for an inspection already carrying the visit; the second is the guard.
    const guard = prisma.inspection.findFirst.mock.calls[1][0].where;
    expect(guard.scheduledAt.gte.toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(guard.scheduledAt.lte.toISOString()).toBe('2026-12-04T00:00:00.000Z');
    expect(counts.imported).toBe(2);
  });
});

/** The sync against one inspection already linked to the visit. */
function linked(overrides: Record<string, unknown>) {
  const inspection: Record<string, unknown> = {
    id: 'inspection-1',
    status: 'SCHEDULED',
    startedAt: null,
    scheduledAt: NOV_28,
    scheduledStartAt: new Date(FRIDAY_EVENING),
    scheduledEndAt: null,
    jobberVisitTitle: null,
    jobberVisitDetails: null,
    ...overrides,
  };
  const tx = {
    inspection: {
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(inspection, data)),
    },
    tbpQuarterPlanStop: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    rescheduleRequest: rescheduleRequestDelegate(),
  };
  const prisma = {
    jobberOutboundTask: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    inspection: {
      findFirst: jest.fn(async () => ({ ...inspection })),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    jobberVisitImport: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const worker = new JobberSyncWorker(prisma as never, {} as never, {} as never) as unknown as {
    applyAssignment: jest.Mock;
    completeFromJobber: jest.Mock;
    applyChanges: (organizationId: string, visit: JobberVisit, inspectionId: string, result: JobberSyncResult) => Promise<void>;
  };
  worker.applyAssignment = jest.fn().mockResolvedValue(undefined);
  worker.completeFromJobber = jest.fn().mockResolvedValue(undefined);
  const visit = { id: 'visit-1', startAt: FRIDAY_EVENING, endAt: null, allDay: false } as unknown as JobberVisit;
  const counts = result();
  const run = () => worker.applyChanges(ORG, visit, 'inspection-1', counts);
  return { run, prisma, tx, inspection, counts };
}

describe('an evening visit already filed here', () => {
  it("moves a job still to do back to Jobber's day, once", async () => {
    const { run, tx, inspection, counts } = linked({});

    await run();
    expect(tx.inspection.update).toHaveBeenCalledTimes(1);
    expect(inspection.scheduledAt).toEqual(NOV_27);
    expect(counts.rescheduled).toBe(1);

    // The next sync finds the day agreeing: not a reschedule every five minutes.
    await run();
    expect(tx.inspection.update).toHaveBeenCalledTimes(1);
  });

  it('leaves a done one on its day and books no reservice for the day before it', async () => {
    const { run, prisma, tx, inspection } = linked({ status: 'COMPLETED' });

    await run();

    expect(tx.inspection.update).not.toHaveBeenCalled();
    expect(inspection.scheduledAt).toEqual(NOV_28);
    expect(prisma.jobberVisitImport.updateMany).toHaveBeenCalledWith({
      where: { organizationId: ORG, jobberVisitId: 'visit-1' },
      data: expect.objectContaining({ failureCode: 'JOBBER_RESCHEDULE_NEEDS_REVIEW' }),
    });
  });
});

describe('the quarter order read from Jobber', () => {
  it('dates a visit by its Texas day, as the import does', () => {
    const { ranks } = rankBootstrapVisits(
      [{ startAt: FRIDAY_EVENING, street1: 'first ave', street2: null, postalCode: '77001', technicianEmail: null }],
      () => 't-1',
    );

    expect(ranks[0].visitedOn).toBe('2026-11-27');
  });
});
