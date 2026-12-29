import { InspectionType, JobberOutboundKind, TbpPlanStatus, TbpStopStatus } from '@prisma/client';

import type { AuthenticatedUser } from '../src/common/auth';
import { ApplicationError } from '../src/common/errors';
import type { PrismaService } from '../src/common/prisma.service';
import { TbpPublishService } from '../src/planning/tbp-publish.service';

jest.mock('../src/admin/inspection-creation', () => ({
  resolveInspectionPlan: jest.fn(),
  insertInspection: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const creation = require('../src/admin/inspection-creation') as {
  resolveInspectionPlan: jest.Mock;
  insertInspection: jest.Mock;
};

const USER: AuthenticatedUser = {
  id: 'user-1',
  authUserId: 'auth-1',
  organizationId: 'org-1',
  displayName: 'Coordinator',
  roles: [],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
} as unknown as AuthenticatedUser;

interface StopRow {
  id: string;
  sequence: number;
  scheduledOn: Date | null;
  assignedTechnicianId: string | null;
  propertywareBuildingId: string | null;
  propertywareUnitId: string | null;
  propertywareLeaseId: string | null;
  jobberJobId: string | null;
  jobberVisitId?: string | null;
  inspectionType: InspectionType;
  visitTitle: string | null;
  visitDetails: string | null;
  /** Read only for an HVAC stop, to ask whether its tenancy takes the HVAC inspection at all. */
  hvacFilterSizes: string[];
  onSiteMinutesOverriddenAt: Date | null;
  plan: { occupiedVisitMinutes: number };
  tenant: { managementPlan: string | null; hvacPlan: string | null; hvacFilterLocation: string | null };
}

const aStop = (id: string, sequence: number, overrides: Partial<StopRow> = {}): StopRow => ({
  id,
  sequence,
  scheduledOn: new Date('2026-10-05T00:00:00.000Z'),
  assignedTechnicianId: 'tech-1',
  propertywareBuildingId: 'bld-1',
  propertywareUnitId: null,
  propertywareLeaseId: null,
  jobberJobId: 'job-1',
  inspectionType: InspectionType.OCCUPIED,
  visitTitle: '1 Any St - Zone 1 - Q4 2026 Tenant Benefit Package',
  visitDetails: [
    'Filter Change: 20x25x1 + Pest Control + Occupied Inspection',
    'Instruction for completion\n• Note the size of any filters that were not replaced.',
  ].join('\n\n'),
  hvacFilterSizes: ['20x25x1'],
  onSiteMinutesOverriddenAt: null,
  plan: { occupiedVisitMinutes: 30 },
  tenant: { managementPlan: 'Premium', hvacPlan: 'On our AC Plan', hvacFilterLocation: null },
  ...overrides,
});

/** A lease as the tenant report has it now: enrolled, in a zone the package covers. */
const aLease = (propertywareBuildingId: string, overrides: { isActive?: boolean; tbpEnrollment?: string } = {}) => ({
  propertywareBuildingId,
  isActive: true,
  tbpEnrollment: 'Yes',
  zone: 'Zone 1',
  ...overrides,
});

const build = (
  stops: StopRow[],
  options: {
    blockedCount?: number;
    withoutUnit?: number;
    claimed?: number;
    existingInspectionId?: string | null;
    /** The quarter was sent out to nobody. */
    jobberUnassigned?: boolean;
    /** A TBP_VISIT_UNSCHEDULE task for every stop, in this status. */
    unscheduleTask?: string | null;
    /** The leases Propertyware has now; one in the package at every stop's property unless said. */
    tenancies?: { propertywareBuildingId: string; isActive: boolean; tbpEnrollment: string; zone: string }[];
  } = {},
) => {
  const remaining = new Map(stops.map((row) => [row.id, row]));

  const planUpdateMany = jest
    .fn()
    .mockResolvedValue({ count: options.claimed ?? 1 });
  const planUpdate = jest.fn().mockResolvedValue({});
  const stopUpdate = jest.fn(
    ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      if (data.status && data.status !== TbpStopStatus.PLANNED) remaining.delete(where.id);
      return Promise.resolve({});
    },
  );
  const stopUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
  const assignmentCreate = jest.fn().mockResolvedValue({});
  const outboundCreate = jest.fn().mockResolvedValue({});
  const auditCreate = jest.fn().mockResolvedValue({});
  const inspectionUpdate = jest.fn().mockResolvedValue({});
  const importUpsert = jest.fn().mockResolvedValue({});
  const pushUpsert = jest.fn().mockResolvedValue({});

  const tx = {
    inspection: {
      update: inspectionUpdate,
      // `requestVisitPush` reads the visit off the inspection it was just given.
      findFirst: jest.fn(() => Promise.resolve({ jobberVisitId: 'visit-unscheduled', jobberJobId: 'job-1' })),
    },
    inspectionAssignment: { create: assignmentCreate },
    jobberOutboundTask: { create: outboundCreate, upsert: pushUpsert },
    jobberVisitImport: { upsert: importUpsert },
    tbpQuarterPlanStop: { update: stopUpdate },
    tbpQuarterPlan: { findUnique: jest.fn().mockResolvedValue({ jobberUnassigned: options.jobberUnassigned ?? false }) },
    auditLog: { create: auditCreate },
  };

  const tenancies = options.tenancies ?? [...new Set(stops.map((row) => row.propertywareBuildingId))].map((id) => aLease(id!));
  const tenancyFindMany = jest.fn(({ where }: { where: { propertywareBuildingId: { in: string[] } } }) =>
    Promise.resolve(
      tenancies
        .filter((row) => where.propertywareBuildingId.in.includes(row.propertywareBuildingId))
        .map((row) => ({ ...row, deactivatedAt: null })),
    ),
  );

  const taskDeleteMany = jest.fn().mockResolvedValue({ count: 1 });
  const taskUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = {
    jobberOutboundTask: {
      deleteMany: taskDeleteMany,
      updateMany: taskUpdateMany,
      findFirst: jest.fn(() => Promise.resolve(options.unscheduleTask ? { status: options.unscheduleTask } : null)),
    },
    tbpQuarterPlanStop: {
      count: jest.fn(({ where }: { where: { unitResolution?: string } }) =>
        Promise.resolve(where.unitResolution ? (options.withoutUnit ?? 0) : (options.blockedCount ?? 0)),
      ),
      findMany: jest.fn(({ take, where }: { take: number; where: { id?: { notIn: string[] } } }) =>
        Promise.resolve(
          [...remaining.values()].filter((row) => !where.id?.notIn.includes(row.id)).slice(0, take),
        ),
      ),
      findFirst: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(remaining.get(where.id) ?? null)),
      update: stopUpdate,
      updateMany: stopUpdateMany,
    },
    tbpQuarterPlan: { updateMany: planUpdateMany, update: planUpdate },
    propertywareTenant: { findMany: tenancyFindMany },
    propertyServiceStatus: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: auditCreate },
    inspection: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.existingInspectionId ? { id: options.existingInspectionId } : null,
        ),
    },
    $transaction: (fn: (client: unknown) => Promise<unknown>) => fn(tx),
  } as unknown as PrismaService;

  return {
    service: new TbpPublishService(prisma),
    planUpdateMany,
    planUpdate,
    stopUpdate,
    assignmentCreate,
    outboundCreate,
    auditCreate,
    inspectionUpdate,
    stopUpdateMany,
    taskDeleteMany,
    taskUpdateMany,
    importUpsert,
    pushUpsert,
    tenancyFindMany,
  };
};

beforeEach(() => {
  creation.resolveInspectionPlan.mockReset().mockResolvedValue({ property: { id: 'bld-1' } });
  creation.insertInspection.mockReset().mockImplementation(() =>
    Promise.resolve({ id: `insp-${creation.insertInspection.mock.calls.length}` }),
  );
});

describe('publishing a reviewed quarter', () => {
  it('creates an inspection, an assignment and a Jobber task for every stop', async () => {
    const { service, assignmentCreate, outboundCreate } = build([aStop('s1', 1), aStop('s2', 2)]);

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 2, adopted: 0, failed: 0 });
    expect(summary.status).toBe(TbpPlanStatus.PUBLISHED);
    expect(creation.insertInspection).toHaveBeenCalledTimes(2);
    expect(assignmentCreate).toHaveBeenCalledTimes(2);
    expect(outboundCreate).toHaveBeenCalledTimes(2);
    expect(outboundCreate.mock.calls[0][0].data.kind).toBe(JobberOutboundKind.TBP_VISIT_CREATE);
  });

  /**
   * The office's Q4 (2026-09-20): 41 of 429 visits were refused with "approve
   * its areas before creating an inspection", on properties whose tenants are
   * visited this quarter either way. The same visit arriving from Jobber is
   * created with the technician surveying the property, and what they capture
   * is a draft an administrator still approves.
   */
  it('lets the technician survey a property whose areas nobody has approved', async () => {
    const { service } = build([aStop('s1', 1), aStop('s2', 2, { inspectionType: InspectionType.HVAC })]);

    await service.publish(USER, 'plan-1');

    expect(creation.resolveInspectionPlan.mock.calls[0][1]).toMatchObject({
      inspectionType: InspectionType.OCCUPIED,
      allowTechnicianAreaCapture: true,
    });
    expect(creation.resolveInspectionPlan.mock.calls[1][1]).toMatchObject({
      inspectionType: InspectionType.HVAC,
      allowTechnicianAreaCapture: true,
    });
  });

  /**
   * The publishing coordinator approved a quarter; they did not choose this
   * property, this day or this technician. Naming them as the creator of four
   * hundred inspections would make the audit trail say something nobody did.
   */
  it('attributes the inspections to nobody, and the approval to the coordinator', async () => {
    const { service, assignmentCreate, auditCreate } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(creation.insertInspection.mock.calls[0][2].createdById).toBeNull();
    expect(assignmentCreate.mock.calls[0][0].data.assignedById).toBeNull();
    // The audit row is where the human belongs.
    expect(auditCreate.mock.calls[0][0].data).toMatchObject({
      actorUserId: 'user-1',
      action: 'INSPECTION_CREATED_FROM_TBP_PLAN',
    });
  });

  /**
   * The office (2026-09-20): "let's not make the needs attention as blocker for
   * publishing the TBP ... those needs to an attention should be reflected also
   * into the unscheduled appointment". A quarter used to be refused outright
   * while any visit was blocked or still without its unit.
   */
  it('publishes a quarter that still has visits needing attention', async () => {
    const { service, planUpdateMany } = build([aStop('s1', 1)], { blockedCount: 3, withoutUnit: 2 });

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 1, failed: 0 });
    expect(planUpdateMany).toHaveBeenCalled();
  });

  it('sends a visit with no day to Jobber with no day on it, and creates no inspection for it', async () => {
    const { service, outboundCreate, stopUpdate } = build([aStop('s1', 1), aStop('s2', 2, { scheduledOn: null })]);

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 1, unscheduled: 1, failed: 0 });
    expect(summary.status).toBe(TbpPlanStatus.PUBLISHED);
    // One inspection, for the visit that has a day.
    expect(creation.insertInspection).toHaveBeenCalledTimes(1);
    const queued = outboundCreate.mock.calls.find(
      (call) => call[0].data.kind === JobberOutboundKind.TBP_JOB_UNSCHEDULED,
    );
    expect(queued![0].data).toMatchObject({ tbpStopId: 's2', organizationId: 'org-1' });
    expect(queued![0].data.inspectionId).toBeUndefined();
    const marked = stopUpdate.mock.calls.find((call) => call[0].where.id === 's2');
    // Its status and nothing else: why the build gave it no day stays on it, for
    // the plan to say (the office, 2026-12-28). Publishing used to erase it.
    expect(marked![0].data).toEqual({ status: TbpStopStatus.UNSCHEDULED });
  });

  /**
   * Unscheduled from the console or in Jobber, and left without a day by the
   * build after (2026-10-15): its visit is there already, so no second job.
   */
  it('books no second job for a visit already in Jobber’s Unscheduled list', async () => {
    const { service, outboundCreate, stopUpdate } = build([
      aStop('s1', 1, { scheduledOn: null, jobberVisitId: 'visit-9' }),
    ]);

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ unscheduled: 1, failed: 0 });
    expect(outboundCreate).not.toHaveBeenCalled();
    expect(stopUpdate.mock.calls[0][0].data).toEqual({ status: TbpStopStatus.UNSCHEDULED });
  });

  it('leaves a visit still on its way to Jobber’s Unscheduled list for the next run, without stopping', async () => {
    const { service, outboundCreate } = build([aStop('s1', 1, { jobberVisitId: null })], { unscheduleTask: 'FAILED' });

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ waiting: 1, published: 0, failed: 0, status: TbpPlanStatus.PUBLISHED });
    expect(outboundCreate).not.toHaveBeenCalled();
  });

  /**
   * The conditional update from DRAFT is the lock — there is no general job
   * lock in this system. Two coordinators clicking Publish within a second of
   * each other must not both start creating the same quarter.
   */
  it('refuses when another publisher already claimed the plan', async () => {
    const { service } = build([aStop('s1', 1)], { claimed: 0 });

    await expect(service.publish(USER, 'plan-1')).rejects.toMatchObject({
      code: 'PLAN_NOT_DRAFT',
    });
    expect(creation.insertInspection).not.toHaveBeenCalled();
  });

  it('claims the plan by moving it out of DRAFT, or out of a publish that failed', async () => {
    const { service, planUpdateMany } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(planUpdateMany.mock.calls[0][0].where).toMatchObject({
      id: 'plan-1',
      organizationId: 'org-1',
      status: { in: [TbpPlanStatus.DRAFT, TbpPlanStatus.PUBLISH_FAILED, TbpPlanStatus.PUBLISHED] },
    });
    expect(planUpdateMany.mock.calls[0][0].data.status).toBe(TbpPlanStatus.PUBLISHING);
  });

  /** Publishing again after a failure picks up where it stopped, the failed stops included. */
  it('tries the stops a failed publish could not create again', async () => {
    const { service, stopUpdateMany } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(stopUpdateMany).toHaveBeenCalledWith({
      where: { planId: 'plan-1', organizationId: 'org-1', status: TbpStopStatus.FAILED, inspectionId: null },
      data: { status: TbpStopStatus.PLANNED, blockedCode: null, blockedMessage: null },
    });
  });

  /**
   * Exactly the half-published case: a previous run created the inspection and
   * died before writing it back onto the stop. The partial unique index refuses
   * the duplicate, and taking ownership of the existing row is the right answer
   * — reporting a failure a coordinator cannot act on is not.
   */
  it('adopts the inspection a previous run already created', async () => {
    const { service, stopUpdate } = build([aStop('s1', 1)], {
      existingInspectionId: 'insp-existing',
    });
    creation.insertInspection.mockRejectedValue(
      new ApplicationError(409, 'DUPLICATE_INSPECTION', 'already scheduled'),
    );

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 0, adopted: 1, failed: 0 });
    expect(summary.status).toBe(TbpPlanStatus.PUBLISHED);
    const adopted = stopUpdate.mock.calls.find(
      (call) => call[0].data.inspectionId === 'insp-existing',
    );
    expect(adopted![0].data.status).toBe(TbpStopStatus.PUBLISHED);
  });

  /**
   * A duplicate with nothing to adopt is a real failure. Silently marking the
   * stop published would leave a tenancy with no inspection and nothing saying
   * so.
   */
  it('fails a stop whose duplicate cannot be found', async () => {
    const { service, stopUpdate } = build([aStop('s1', 1)], { existingInspectionId: null });
    creation.insertInspection.mockRejectedValue(
      new ApplicationError(409, 'DUPLICATE_INSPECTION', 'already scheduled'),
    );

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 0, failed: 1 });
    expect(summary.status).toBe(TbpPlanStatus.PUBLISH_FAILED);
    expect(stopUpdate.mock.calls[0][0].data.status).toBe(TbpStopStatus.FAILED);
  });

  it('records why a stop failed, on the stop', async () => {
    const { service, stopUpdate } = build([aStop('s1', 1)]);
    creation.resolveInspectionPlan.mockRejectedValue(
      new ApplicationError(409, 'NO_APPROVED_AREAS', 'This property has no approved areas.'),
    );

    await service.publish(USER, 'plan-1');

    expect(stopUpdate.mock.calls[0][0].data).toMatchObject({
      status: TbpStopStatus.FAILED,
      blockedCode: 'NO_APPROVED_AREAS',
      blockedMessage: 'This property has no approved areas.',
    });
  });

  it('fails a stop with no property rather than inventing one', async () => {
    const { service, stopUpdate } = build([aStop('s1', 1, { scheduledOn: null, propertywareBuildingId: null })]);

    const summary = await service.publish(USER, 'plan-1');

    expect(summary.failed).toBe(1);
    expect(creation.insertInspection).not.toHaveBeenCalled();
    expect(stopUpdate.mock.calls[0][0].data.blockedCode).toBe('NOT_ROUTED');
  });

  /**
   * One assignment per stop, keyed to the stop. A resumed publish that reached
   * the same stop twice must not put a technician on it twice.
   */
  it('keys the assignment to the stop so a resume cannot assign twice', async () => {
    const { service, assignmentCreate } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(assignmentCreate.mock.calls[0][0].data.idempotencyKey).toBe('tbp-plan:plan-1:s1');
  });

  /**
   * The office, 2026-09-29: sent out unassigned means nobody has the visits --
   * not in Jobber and not on a phone -- until they are handed out in Jobber.
   */
  it('gives nobody the visits of a quarter sent out to nobody, though its days have groups', async () => {
    const { service, assignmentCreate, outboundCreate } = build([aStop('s1', 1), aStop('s2', 2)], {
      jobberUnassigned: true,
    });

    const summary = await service.publish(USER, 'plan-1');

    expect(summary.published).toBe(2);
    expect(assignmentCreate).not.toHaveBeenCalled();
    // Still booked into Jobber, where the office hands them out.
    expect(outboundCreate).toHaveBeenCalledTimes(2);
  });

  it('leaves an unassigned stop without an assignment rather than inventing one', async () => {
    const { service, assignmentCreate } = build([aStop('s1', 1, { assignedTechnicianId: null })]);

    const summary = await service.publish(USER, 'plan-1');

    expect(summary.published).toBe(1);
    expect(assignmentCreate).not.toHaveBeenCalled();
  });
});

/**
 * The office (2026-12-23): the Group maker had 406 properties and Publish said
 * 397. The draft was built in October, and the package had changed since: 23
 * properties had joined it and 10 had left, and publishing would have booked
 * the 12 visits at the ones that left.
 */
describe('a property that left the package after the quarter was built', () => {
  const LEFT = 'bld-left';
  const stops = () => [
    aStop('s1', 1),
    aStop('s2', 2, { propertywareBuildingId: LEFT }),
    aStop('s3', 3, { propertywareBuildingId: LEFT, scheduledOn: null }),
    aStop('s4', 4),
  ];
  const tenancies = [aLease('bld-1'), aLease(LEFT, { isActive: false })];

  it('is not booked, with a day or without one, and the rest of the quarter is', async () => {
    const { service, outboundCreate, stopUpdate } = build(stops(), { tenancies });

    const summary = await service.publish(USER, 'plan-1');

    expect(summary).toMatchObject({ published: 2, unscheduled: 0, failed: 0, leftPackage: 2 });
    expect(summary.status).toBe(TbpPlanStatus.PUBLISHED);
    expect(creation.insertInspection).toHaveBeenCalledTimes(2);
    expect(outboundCreate).toHaveBeenCalledTimes(2);
    // Left as it was: a rebuild takes it out, or books it should the lease come back.
    expect(stopUpdate.mock.calls.map(([call]) => call.where.id)).toEqual(['s1', 's4']);
  });

  it.each([
    ['its lease says No now', [aLease('bld-1'), aLease(LEFT, { tbpEnrollment: 'No' })]],
    ['no lease is placed there any more', [aLease('bld-1')]],
  ])('is not booked when %s', async (_why, now) => {
    const { service } = build(stops(), { tenancies: now });

    expect(await service.publish(USER, 'plan-1')).toMatchObject({ published: 2, leftPackage: 2 });
  });

  it('is still booked when a new lease at it is in the package', async () => {
    const { service } = build([aStop('s1', 1)], { tenancies: [aLease('bld-1', { isActive: false }), aLease('bld-1')] });

    expect(await service.publish(USER, 'plan-1')).toMatchObject({ published: 1, leftPackage: 0 });
  });

  it('writes down which visits were not booked, and who published', async () => {
    const { service, auditCreate } = build(stops(), { tenancies });

    await service.publish(USER, 'plan-1');

    const audits = auditCreate.mock.calls
      .map(([call]) => call.data)
      .filter((data) => data.action === 'TBP_PLAN_STOPS_LEFT_PACKAGE');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      organizationId: 'org-1',
      actorUserId: 'user-1',
      entityType: 'TbpQuarterPlan',
      entityId: 'plan-1',
      metadata: {
        stops: [
          { stopId: 's2', buildingId: LEFT, reason: 'NO_ACTIVE_LEASE' },
          { stopId: 's3', buildingId: LEFT, reason: 'NO_ACTIVE_LEASE' },
        ],
      },
    });
  });

  it('writes no such line when nobody left', async () => {
    const { service, auditCreate } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(auditCreate.mock.calls.map(([call]) => call.data.action)).not.toContain('TBP_PLAN_STOPS_LEFT_PACKAGE');
  });

  it('asks about the caller’s organization only', async () => {
    const { service, tenancyFindMany } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(tenancyFindMany.mock.calls[0]![0].where).toMatchObject({ organizationId: 'org-1' });
  });

  /** Skipped rows stay in the table, so a batch made only of them must not end the run, nor repeat for ever. */
  it('gets past more of them than are read at a time', async () => {
    const many = [
      ...Array.from({ length: 60 }, (_, index) => aStop(`left-${index}`, index, { propertywareBuildingId: LEFT })),
      ...Array.from({ length: 30 }, (_, index) => aStop(`here-${index}`, 100 + index)),
    ];
    const { service } = build(many, { tenancies });

    expect(await service.publish(USER, 'plan-1')).toMatchObject({ published: 30, leftPackage: 60, failed: 0 });
  });
});

describe('publishing the quarter’s kinds of visit', () => {
  /** Q2 and Q4: a tenancy on the HVAC plan gets an HVAC inspection, as the plan decided and a coordinator reviewed. */
  it('creates an HVAC inspection for an HVAC stop', async () => {
    const { service, auditCreate } = build([aStop('s1', 1, { inspectionType: InspectionType.HVAC })]);

    await service.publish(USER, 'plan-1');

    expect(creation.resolveInspectionPlan.mock.calls[0][1].inspectionType).toBe(InspectionType.HVAC);
    expect(auditCreate.mock.calls[0][0].data.metadata.inspectionType).toBe(InspectionType.HVAC);
  });

  /** The phone shows the Details before the visit exists in Jobber, and the booking sends what is on the inspection. */
  /**
   * Ten BX visits of Q4 2026 were decided HVAC before the office said BX and MX
   * never take the HVAC inspection, and all ten were walked as one -- four after
   * the rule was live, because nothing asked again once a stop was written (the
   * office, 2026-11-24: "that should not happen").
   */
  describe('an HVAC stop for a BX or MX tenancy', () => {
    const hvacDetails = [
      'Filter Change: 20x25x4 MEDIA + Pest Control + HVAC Inspection',
      'Management Plan: BX',
      'Instruction for completion\n• Note the size of any filters that were not replaced.',
    ].join('\n\n');
    const bxStop = (overrides: Partial<StopRow> = {}) =>
      aStop('s1', 1, {
        inspectionType: InspectionType.HVAC,
        visitDetails: hvacDetails,
        tenant: { managementPlan: 'BX', hvacPlan: 'On our AC Plan', hvacFilterLocation: null },
        ...overrides,
      });

    it.each(['BX', 'MX', 'BX Plan'])('is booked as an occupied inspection (%s)', async (managementPlan) => {
      const { service, stopUpdate, auditCreate } = build([
        bxStop({ tenant: { managementPlan, hvacPlan: 'On our AC Plan', hvacFilterLocation: null } }),
      ]);

      const summary = await service.publish(USER, 'plan-1');

      expect(summary).toMatchObject({ published: 1, failed: 0 });
      expect(creation.resolveInspectionPlan.mock.calls[0][1].inspectionType).toBe(InspectionType.OCCUPIED);
      // The stop says what was booked, and why, with the visit's length an occupied one's.
      expect(stopUpdate.mock.calls[0][0].data).toMatchObject({
        inspectionType: InspectionType.OCCUPIED,
        inspectionTypeReason: 'MANAGEMENT_PLAN_WITHOUT_HVAC',
        inspectionTypeOverriddenAt: null,
        onSiteMinutes: 30,
      });
      expect(auditCreate.mock.calls[0][0].data).toMatchObject({
        action: 'TBP_PLAN_STOP_TYPE_SET',
        entityId: 's1',
        metadata: { from: 'HVAC', to: 'OCCUPIED', reason: 'MANAGEMENT_PLAN_WITHOUT_HVAC' },
      });
    });

    it('sends Jobber Details that name the occupied inspection, and keeps the rest of them', async () => {
      const { service } = build([bxStop()]);

      await service.publish(USER, 'plan-1');

      const details = creation.insertInspection.mock.calls[0][2].jobberVisitDetails as string;
      expect(details).toContain('Filter Change: 20x25x4 MEDIA + Pest Control + Occupied Inspection');
      expect(details).toContain('Management Plan: BX');
      expect(details).not.toContain('HVAC Inspection');
    });

    it('keeps a length a coordinator set', async () => {
      const { service, stopUpdate } = build([bxStop({ onSiteMinutesOverriddenAt: new Date('2026-10-01T00:00:00.000Z') })]);

      await service.publish(USER, 'plan-1');

      expect(stopUpdate.mock.calls[0][0].data).not.toHaveProperty('onSiteMinutes');
    });

    it('goes to Jobber’s Unscheduled list as an occupied inspection when it has no day', async () => {
      const { service, stopUpdate } = build([bxStop({ scheduledOn: null, assignedTechnicianId: null })]);

      await service.publish(USER, 'plan-1');

      expect(stopUpdate.mock.calls[0][0].data).toMatchObject({ inspectionType: InspectionType.OCCUPIED });
      expect(creation.insertInspection).not.toHaveBeenCalled();
    });

    it('leaves every other plan’s HVAC stop an HVAC inspection', async () => {
      const { service, stopUpdate } = build([
        aStop('s1', 1, {
          inspectionType: InspectionType.HVAC,
          tenant: { managementPlan: 'BXL', hvacPlan: 'On our AC Plan', hvacFilterLocation: null },
        }),
      ]);

      await service.publish(USER, 'plan-1');

      expect(creation.resolveInspectionPlan.mock.calls[0][1].inspectionType).toBe(InspectionType.HVAC);
      expect(stopUpdate.mock.calls.some(([call]) => 'inspectionType' in call.data)).toBe(false);
    });
  });

  it('writes the visit’s title and Details on the inspection, linked back to it', async () => {
    const { service, inspectionUpdate } = build([aStop('s1', 1)]);

    await service.publish(USER, 'plan-1');

    expect(creation.insertInspection.mock.calls[0][2]).toMatchObject({
      jobberVisitTitle: '1 Any St - Zone 1 - Q4 2026 Tenant Benefit Package',
    });
    const details = inspectionUpdate.mock.calls[0][0].data.jobberVisitDetails as string;
    const [services, link, completion] = details.split('\n\n');
    expect(services).toBe('Filter Change: 20x25x1 + Pest Control + Occupied Inspection');
    expect(link).toMatch(/^Texas Renters inspection: https?:\/\/\S+\/inspections\/insp-1$/);
    expect(completion).toBe('Instruction for completion\n• Note the size of any filters that were not replaced.');
  });

  it('adopts only an existing inspection of the stop’s own kind', async () => {
    const { service } = build([aStop('s1', 1, { inspectionType: InspectionType.HVAC })], {
      existingInspectionId: 'insp-existing',
    });
    creation.insertInspection.mockRejectedValue(new ApplicationError(409, 'DUPLICATE_INSPECTION', 'already scheduled'));

    await service.publish(USER, 'plan-1');

    const prisma = (service as unknown as { prisma: { inspection: { findFirst: jest.Mock } } }).prisma;
    expect(prisma.inspection.findFirst.mock.calls[0][0].where.inspectionType).toBe(InspectionType.HVAC);
  });
});

/**
 * The office (2026-09-20) publishes a quarter with visits that have no day --
 * they go to Jobber's unscheduled work -- and then gives one a day here. The
 * quarter is past publishing by then, so nothing else would create its
 * inspection.
 */
describe('a visit given its day after the quarter was published', () => {
  const unscheduled = (overrides: Partial<StopRow> = {}) =>
    aStop('s1', 1, { scheduledOn: new Date('2026-10-05T00:00:00.000Z'), ...overrides });

  it('creates the inspection and drops the queued unscheduled job', async () => {
    const { service, taskDeleteMany, outboundCreate } = build([
      { ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: null } as StopRow,
    ]);

    const outcome = await service.placeOne(USER, 's1');

    expect(outcome).toBe('PUBLISHED');
    expect(creation.insertInspection).toHaveBeenCalledTimes(1);
    expect(taskDeleteMany.mock.calls[0][0].where).toMatchObject({
      tbpStopId: 's1',
      kind: JobberOutboundKind.TBP_JOB_UNSCHEDULED,
    });
    // And the ordinary booking is queued in its place.
    expect(outboundCreate.mock.calls[0][0].data.kind).toBe(JobberOutboundKind.TBP_VISIT_CREATE);
  });

  /**
   * Its job and visit already exist there (2026-10-15): that visit is given the
   * day, never a second job -- the same work would be in Jobber twice.
   */
  describe('one already in Jobber’s Unscheduled list', () => {
    const before = process.env.JOBBER_PUSH_EDITS_ENABLED;
    beforeEach(() => {
      process.env.JOBBER_PUSH_EDITS_ENABLED = 'true';
    });
    afterEach(() => {
      if (before === undefined) delete process.env.JOBBER_PUSH_EDITS_ENABLED;
      else process.env.JOBBER_PUSH_EDITS_ENABLED = before;
    });

    it('gives that visit the day: the inspection is made on it and its day, Details and claim are queued', async () => {
      const { service, outboundCreate, importUpsert, pushUpsert, stopUpdate } = build([
        { ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: 'visit-9' } as StopRow,
      ]);

      expect(await service.placeOne(USER, 's1')).toBe('PUBLISHED');

      expect(creation.insertInspection.mock.calls[0][2]).toMatchObject({
        source: 'JOBBER',
        jobberVisitId: 'visit-9',
        jobberJobId: 'job-1',
      });
      // No new job or visit.
      expect(outboundCreate).not.toHaveBeenCalled();
      expect(importUpsert.mock.calls[0][0].update).toMatchObject({ status: 'IMPORTED', inspectionId: 'insp-1' });
      const kinds = pushUpsert.mock.calls.map(([call]) => call.create.kind);
      expect(kinds).toEqual([
        JobberOutboundKind.VISIT_RESCHEDULE,
        JobberOutboundKind.VISIT_EDIT,
        JobberOutboundKind.VISIT_ASSIGN,
      ]);
      expect(stopUpdate.mock.calls.at(-1)![0].data).toMatchObject({ status: TbpStopStatus.PUBLISHED, inspectionId: 'insp-1' });
    });

    it('sends nobody to it on a quarter sent out to nobody', async () => {
      const { service, pushUpsert } = build(
        [{ ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: 'visit-9' } as StopRow],
        { jobberUnassigned: true },
      );

      await service.placeOne(USER, 's1');

      expect(pushUpsert.mock.calls.map(([call]) => call.create.kind)).not.toContain(JobberOutboundKind.VISIT_ASSIGN);
    });

    it('takes the inspection the sync made when the office gave it its day in Jobber first', async () => {
      const { service, stopUpdate } = build(
        [{ ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: 'visit-9' } as StopRow],
        { existingInspectionId: 'insp-from-jobber' },
      );

      expect(await service.placeOne(USER, 's1')).toBe('ADOPTED');
      expect(creation.insertInspection).not.toHaveBeenCalled();
      expect(stopUpdate.mock.calls[0][0].data).toMatchObject({ inspectionId: 'insp-from-jobber' });
    });

    it('waits while Jobber still has it on its old day', async () => {
      const { service, outboundCreate } = build(
        [{ ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: null } as StopRow],
        { unscheduleTask: 'PENDING' },
      );

      expect(await service.placeOne(USER, 's1')).toBe('WAITING');
      expect(creation.insertInspection).not.toHaveBeenCalled();
      expect(outboundCreate).not.toHaveBeenCalled();
    });

    it('fails it, and tries Jobber again, when moving it to Unscheduled was given up on', async () => {
      const { service, taskUpdateMany, stopUpdate } = build(
        [{ ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: null } as StopRow],
        { unscheduleTask: 'ABANDONED' },
      );

      expect(await service.placeOne(USER, 's1')).toBe('FAILED');
      expect(taskUpdateMany.mock.calls[0][0].data).toMatchObject({ status: 'PENDING', attempts: 0 });
      expect(stopUpdate.mock.calls[0][0].data).toMatchObject({ blockedCode: 'JOBBER_UNSCHEDULE_FAILED' });
    });

    it('refuses to give it a day here while edits are not sent to Jobber', async () => {
      process.env.JOBBER_PUSH_EDITS_ENABLED = 'false';
      const { service, stopUpdate } = build([
        { ...unscheduled(), status: TbpStopStatus.UNSCHEDULED, inspectionId: null, jobberVisitId: 'visit-9' } as StopRow,
      ]);

      expect(await service.placeOne(USER, 's1')).toBe('FAILED');
      expect(stopUpdate.mock.calls[0][0].data).toMatchObject({ blockedCode: 'JOBBER_EDITS_OFF' });
      expect(creation.insertInspection).not.toHaveBeenCalled();
    });
  });

  it('does nothing for a visit that still has no day, or one already published', async () => {
    const withoutDay = build([{ ...unscheduled({ scheduledOn: null }), status: TbpStopStatus.UNSCHEDULED } as StopRow]);
    const published = build([{ ...unscheduled(), status: TbpStopStatus.PUBLISHED, inspectionId: 'insp-1' } as StopRow]);

    expect(await withoutDay.service.placeOne(USER, 's1')).toBeNull();
    expect(await published.service.placeOne(USER, 's1')).toBeNull();
    expect(creation.insertInspection).not.toHaveBeenCalled();
  });
});
