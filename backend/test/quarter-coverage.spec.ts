import type { PrismaService } from '../src/common/prisma.service';
import { benefitPackageQuarter, QuarterCoverageService } from '../src/planning/quarter-coverage.service';

/**
 * Where every property in the benefit package stands for a quarter (the office,
 * 2026-11-20). The cases are the ones production turned up that day: a lease
 * that changed hands after its visit, a visit re-booked in Jobber after its
 * stop was taken out, a property that joined after the quarter was built, and
 * one that left with its visit still booked. Places invented.
 */

const ORG = 'org-1';
const Q4 = { id: 'plan-q4', quarterYear: 2026, quarterNumber: 4 };
// 21:00 on Nov 19 in Texas: yesterday's visits there are not past their day yet.
const NOW = new Date('2026-11-20T03:00:00Z');

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** What is still owed to Jobber for a visit, as the worker left it. */
const unsent = (status: string, lastError: string | null = null) => ({ status, lastError });

const inspection = (
  id: string,
  status: string,
  scheduledOn: string,
  jobber = true,
  submittedAt: string | null = null,
  send: ReturnType<typeof unsent> | null = null,
) => ({
  id,
  status,
  scheduledAt: day(scheduledOn),
  submittedAt: submittedAt ? new Date(submittedAt) : null,
  completedAt: null,
  jobberVisitId: jobber ? `visit-${id}` : null,
  jobberOutboundTasks: send ? [send] : [],
  assignments: [{ technician: { displayName: 'Sam Tech' } }],
});

const stop = (
  id: string,
  buildingId: string | null,
  status: string,
  options: {
    inspection?: ReturnType<typeof inspection> | null;
    scheduledOn?: string | null;
    leaseActive?: boolean;
    tenantBuildingId?: string | null;
    tenantId?: string;
    note?: string | null;
    type?: string;
    jobberJobId?: string;
    send?: ReturnType<typeof unsent>;
  } = {},
) => ({
  id,
  propertywareBuildingId: buildingId,
  propertywareTenantId: options.tenantId ?? `t-${buildingId ?? options.tenantBuildingId}`,
  status,
  scheduledOn: options.scheduledOn ? day(options.scheduledOn) : null,
  inspectionType: options.type ?? 'HVAC',
  jobberVisitId: null,
  jobberJobId: options.jobberJobId ?? null,
  jobberTasks: options.send ? [options.send] : [],
  blockedMessage: options.note ?? null,
  assignedTechnician: options.scheduledOn ? { displayName: 'Plan Tech' } : null,
  tenant: { isActive: options.leaseActive ?? true, propertywareBuildingId: options.tenantBuildingId ?? buildingId },
  inspection: options.inspection ?? null,
});

const STOPS = [
  // Sent in at 8:30 p.m. Texas on its day, which is the next day in UTC.
  stop('s-review', 'REVIEW', 'PUBLISHED', {
    inspection: inspection('i-review', 'REVIEW_REQUIRED', '2026-10-06', true, '2026-10-07T01:30:00Z'),
  }),
  stop('s-done', 'DONE', 'PUBLISHED', { inspection: inspection('i-done', 'COMPLETED', '2026-09-22') }),
  stop('s-late', 'LATE', 'PUBLISHED', { inspection: inspection('i-late', 'SCHEDULED', '2026-11-16', false) }),
  // Its day is yesterday in UTC but today in Texas.
  stop('s-today', 'TODAY', 'PUBLISHED', { inspection: inspection('i-today', 'SCHEDULED', '2026-11-19') }),
  stop('s-noday', 'NODAY', 'UNSCHEDULED'),
  // No building on the stop: the lease says where it is.
  stop('s-blocked', null, 'BLOCKED', { tenantBuildingId: 'BLOCKED', note: 'Choose the unit.' }),
  // Its inspection was cancelled: the stop is all there is.
  stop('s-cancelled', 'CANCELLED', 'PUBLISHED', { inspection: inspection('i-cancelled', 'CANCELLED', '2026-11-10') }),
  stop('s-excluded', 'EXCLUDED', 'EXCLUDED', { note: 'Its Jobber visit was deleted on 2026-11-12.' }),
  // Visited for its old tenant; a new lease began since.
  stop('s-old', 'NEWLEASE', 'PUBLISHED', {
    inspection: inspection('i-old', 'REVIEW_REQUIRED', '2026-10-07'),
    leaseActive: false,
    tenantId: 't-NEWLEASE-old',
    type: 'OCCUPIED',
  }),
  // Taken out of the plan, then booked again straight in Jobber.
  stop('s-rebooked', 'REBOOKED', 'EXCLUDED'),
  // Booked now, and an old lease's visit still on Jobber's Unscheduled list.
  stop('s-current', 'LEFTOVER', 'PUBLISHED', { inspection: inspection('i-current', 'SCHEDULED', '2026-11-25') }),
  stop('s-leftover', 'LEFTOVER', 'UNSCHEDULED', { leaseActive: false, tenantId: 't-LEFTOVER-old' }),
  // A new tenant; the old lease's visit still waits for its day on Jobber's Unscheduled list.
  stop('s-carry', 'CARRY', 'UNSCHEDULED', { leaseActive: false, tenantId: 't-CARRY-old' }),
  // A new tenant; the old lease's visit is booked.
  stop('s-booked-old', 'BOOKEDOLD', 'PUBLISHED', {
    inspection: inspection('i-booked-old', 'SCHEDULED', '2026-11-24'),
    leaseActive: false,
    tenantId: 't-BOOKEDOLD-old',
  }),
  // Out of the package now, still booked.
  stop('s-gone', 'GONE', 'PUBLISHED', { inspection: inspection('i-gone', 'SCHEDULED', '2026-11-25') }),
  // Out of the package, its visit long done: nothing to act on.
  stop('s-gone-done', 'GONEDONE', 'PUBLISHED', { inspection: inspection('i-gone-done', 'COMPLETED', '2026-10-01') }),
];

const JOBBER_VISITS = [
  {
    id: 'j-rebooked',
    propertywareBuildingId: 'REBOOKED',
    status: 'REVIEW_REQUIRED',
    scheduledAt: day('2026-10-21'),
    inspectionType: 'HVAC',
    jobberVisitId: 'visit-j-rebooked',
    jobberVisitTitle: 'Somewhere - Zone 1 - Q4 2026 Tenant Benefit Package',
    jobberOutboundTasks: [],
    assignments: [],
  },
];

/** Visits Jobber completed under the programme's name that no inspection holds, as the sync kept them. */
const doneInJobber = (buildingId: string, title: string, startAt: string, jobNumber = '21079') => ({
  buildingId,
  title,
  startAt,
  completedAt: startAt.replace(/T\d\d/, 'T23'),
  jobNumber,
  technician: 'Jo Field',
});

const DONE_IN_JOBBER = [
  // The quarter's filter change and pest control, booked beside a move-in.
  doneInJobber('JOBBERDONE', 'Somewhere - Zone 4 - Q4 TBP Filter Change + Pest Control', '2026-11-19T15:00:00Z'),
  // No year, done a few days before the quarter began: the coming Q4.
  doneInJobber('EARLYQ4', 'Zone 1 - Q4 TBP Filter Change + Pest Control', '2026-09-29T15:00:00Z', '20658'),
  // Last quarter's, done late: not this quarter's.
  doneInJobber('NODAY', 'Zone 2 - Q3 TBP Filter Change + Pest Control', '2026-10-02T15:00:00Z'),
  // Done here already, with a report: the report speaks for it.
  doneInJobber('DONE', 'Zone 2 - Q4 Tenant Benefit Package', '2026-11-30T15:00:00Z'),
];

const tenancy = (
  buildingId: string,
  options: { id?: string; enrolled?: string; active?: boolean; zone?: string; firstSyncedAt?: string } = {},
) => ({
  id: options.id ?? `t-${buildingId}`,
  propertywareBuildingId: buildingId,
  isActive: options.active ?? true,
  tbpEnrollment: options.enrolled ?? 'Yes',
  zone: options.zone ?? 'Zone 2',
  deactivatedAt: null,
  firstSyncedAt: new Date(options.firstSyncedAt ?? '2026-09-04T08:00:00Z'),
});

const TENANCIES = [
  ...['REVIEW', 'DONE', 'LATE', 'TODAY', 'NODAY', 'BLOCKED', 'CANCELLED', 'EXCLUDED', 'REBOOKED', 'LEFTOVER', 'CARRY', 'BOOKEDOLD'].map((id) =>
    tenancy(id),
  ),
  tenancy('NEWLEASE', { id: 't-NEWLEASE-old', active: false }),
  tenancy('NEWLEASE', { firstSyncedAt: '2026-11-14T08:00:00Z' }),
  // Joined after the quarter was built: in no plan.
  tenancy('JOINER', { zone: 'Zone 3', firstSyncedAt: '2026-10-20T08:00:00Z' }),
  // Joined after it too, and Jobber did their visits.
  tenancy('JOBBERDONE', { firstSyncedAt: '2026-11-18T08:00:00Z' }),
  tenancy('EARLYQ4', { firstSyncedAt: '2026-09-25T08:00:00Z' }),
  // Two enrolled units.
  tenancy('UNITS', { id: 't-UNITS-1' }),
  tenancy('UNITS', { id: 't-UNITS-2' }),
  tenancy('GONE', { enrolled: 'No' }),
  tenancy('GONEDONE', { active: false }),
  // Zone 5 is not the package.
  tenancy('FAR', { zone: 'Zone 5' }),
];

type In = { in?: string[]; not?: null };

function build(options: { plan?: typeof Q4 | null } = {}) {
  const plan = options.plan === undefined ? Q4 : options.plan;
  const only = (ids: In | undefined, id: string | null) => !ids?.in || (id !== null && ids.in.includes(id));
  const prisma = {
    tbpQuarterPlan: {
      findFirst: jest.fn(({ where }: { where: { id: string; organizationId: string } }) =>
        Promise.resolve(plan && where.id === plan.id && where.organizationId === ORG ? plan : null),
      ),
    },
    tbpQuarterPlanStop: { findMany: jest.fn().mockResolvedValue(STOPS) },
    inspection: { findMany: jest.fn().mockResolvedValue(JOBBER_VISITS) },
    $queryRaw: jest.fn().mockResolvedValue(DONE_IN_JOBBER),
    propertywareTenant: {
      findMany: jest.fn(({ where }: { where: { isActive?: boolean; propertywareBuildingId: In } }) =>
        Promise.resolve(
          TENANCIES.filter(
            (row) =>
              (where.isActive === undefined || row.isActive === where.isActive) &&
              only(where.propertywareBuildingId, row.propertywareBuildingId),
          ),
        ),
      ),
    },
    propertyServiceStatus: { findMany: jest.fn().mockResolvedValue([]) },
    propertywareBuilding: {
      findMany: jest.fn(({ where }: { where: { id: In } }) =>
        Promise.resolve(
          [...new Set(TENANCIES.map((row) => row.propertywareBuildingId))]
            .filter((id) => only(where.id, id))
            .map((id) => ({ id, addressLine1: `${id} Oak St`, name: id, city: 'Houston' })),
        ),
      ),
    },
  };
  return { service: new QuarterCoverageService(prisma as unknown as PrismaService), prisma };
}

const placeOf = async (buildingId: string) => {
  const coverage = await build().service.coverage(ORG, Q4.id, NOW);
  return coverage.properties.find((property) => property.buildingId === buildingId);
};

describe('a quarter’s coverage', () => {
  it('reads the day in Texas', async () => {
    const coverage = await build().service.coverage(ORG, Q4.id, NOW);

    expect(coverage).toMatchObject({ planId: 'plan-q4', quarterYear: 2026, quarterNumber: 4, today: '2026-11-19' });
  });

  it('puts a submitted visit under completed, waiting for review, and a finished one as finished', async () => {
    expect(await placeOf('REVIEW')).toMatchObject({
      group: 'COMPLETED',
      detail: 'IN_REVIEW',
      visit: expect.objectContaining({ finishedOn: '2026-10-06' }),
    });
    expect(await placeOf('DONE')).toMatchObject({
      group: 'COMPLETED',
      detail: 'FINISHED',
      visit: expect.objectContaining({ inspectionId: 'i-done', scheduledOn: '2026-09-22', technician: 'Sam Tech' }),
    });
  });

  it('gives a visit no finishing day until it is done', async () => {
    expect((await placeOf('LATE'))?.visit?.finishedOn).toBeNull();
  });

  it('puts a booked visit under scheduled, and calls it past its day only once the Texas day has gone', async () => {
    expect(await placeOf('LATE')).toMatchObject({
      group: 'SCHEDULED',
      detail: 'PAST_DUE',
      visit: expect.objectContaining({ bookedInJobber: false }),
    });
    expect(await placeOf('TODAY')).toMatchObject({ group: 'SCHEDULED', detail: 'UPCOMING' });
  });

  it('puts a visit with no booking under not scheduled, saying why', async () => {
    expect(await placeOf('NODAY')).toMatchObject({ group: 'NOT_SCHEDULED', detail: 'NO_DAY' });
    expect(await placeOf('BLOCKED')).toMatchObject({
      group: 'NOT_SCHEDULED',
      detail: 'NEEDS_PERSON',
      visit: expect.objectContaining({ stopId: 's-blocked', note: 'Choose the unit.' }),
    });
    // A cancelled inspection is no visit.
    expect(await placeOf('CANCELLED')).toMatchObject({
      group: 'NOT_SCHEDULED',
      detail: 'NOT_SENT',
      visit: expect.objectContaining({ inspectionId: null, inspectionStatus: null }),
    });
  });

  it('puts a property with no visit, or only one taken out, under none', async () => {
    expect(await placeOf('JOINER')).toEqual({
      buildingId: 'JOINER',
      address: 'JOINER Oak St',
      city: 'Houston',
      zone: 'Zone 3',
      leases: 1,
      firstOnReport: '2026-10-20T08:00:00.000Z',
      group: 'NONE',
      detail: 'NOT_PLANNED',
      visit: null,
      previousLeaseOpen: 0,
      missingLeases: 1,
      missingLeaseAction: 'ADD',
    });
    expect(await placeOf('EXCLUDED')).toMatchObject({
      group: 'NONE',
      detail: 'EXCLUDED',
      visit: expect.objectContaining({ note: 'Its Jobber visit was deleted on 2026-11-12.' }),
    });
  });

  it('counts the visit an ended lease had: the property was visited this quarter', async () => {
    expect(await placeOf('NEWLEASE')).toMatchObject({
      group: 'COMPLETED',
      leases: 1,
      firstOnReport: '2026-11-14T08:00:00.000Z',
      visit: expect.objectContaining({ inspectionId: 'i-old', previousLease: true, inspectionType: 'OCCUPIED' }),
    });
  });

  it('counts a visit booked straight in Jobber under the programme’s name over a stop taken out', async () => {
    const { service, prisma } = build();
    const coverage = await service.coverage(ORG, Q4.id, NOW);

    expect(coverage.properties.find((property) => property.buildingId === 'REBOOKED')).toMatchObject({
      group: 'COMPLETED',
      detail: 'IN_REVIEW',
      visit: expect.objectContaining({ inspectionId: 'j-rebooked', stopId: null, fromJobber: true, bookedInJobber: true }),
    });
    expect(prisma.inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tbpPlanStop: { is: null },
          status: { not: 'CANCELLED' },
          AND: [
            { jobberVisitTitle: { contains: 'tenant benefit package', mode: 'insensitive' } },
            { jobberVisitTitle: { contains: 'Q4 2026', mode: 'insensitive' } },
          ],
        }),
      }),
    );
  });

  it('counts a visit Jobber completed under the programme’s name that never became an inspection', async () => {
    expect(await placeOf('JOBBERDONE')).toMatchObject({
      group: 'COMPLETED',
      detail: 'FINISHED',
      // Jobber did it: adding it to the plan would send somebody twice.
      missingLeases: 1,
      missingLeaseAction: null,
      visit: {
        stopId: null,
        inspectionId: null,
        inspectionType: null,
        scheduledOn: '2026-11-19',
        technician: 'Jo Field',
        inspectionStatus: null,
        finishedOn: '2026-11-19',
        stopStatus: null,
        bookedInJobber: true,
        fromJobber: true,
        previousLease: false,
        note: null,
        doneInJobber: { jobNumber: '21079' },
      },
    });
    expect(await placeOf('EARLYQ4')).toMatchObject({
      group: 'COMPLETED',
      visit: expect.objectContaining({ scheduledOn: '2026-09-29', doneInJobber: { jobNumber: '20658' } }),
    });
  });

  it('leaves a Jobber visit naming another quarter out, and a report on file over a visit done only in Jobber', async () => {
    expect(await placeOf('NODAY')).toMatchObject({ group: 'NOT_SCHEDULED', visit: expect.objectContaining({ doneInJobber: null }) });
    expect(await placeOf('DONE')).toMatchObject({
      group: 'COMPLETED',
      visit: expect.objectContaining({ inspectionId: 'i-done', doneInJobber: null }),
    });
  });

  it('reads Jobber’s completed visits from what the sync kept, leaving any an inspection holds to it', async () => {
    const { service, prisma } = build();
    await service.coverage(ORG, Q4.id, NOW);

    const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join('?');
    expect(values).toEqual([
      ORG,
      '(tenant benefit package|\\mtbp\\M)',
      // A quarter either side, for a title that names no year.
      '2026-07-01T00:00:00.000Z',
      '2027-04-01T00:00:00.000Z',
    ]);
    expect(sql).toContain('FROM "JobberVisitImport" visit');
    expect(sql).toContain('link.status = \'LINKED\'');
    expect(sql).toContain('visit."inspectionId" IS NULL');
    expect(sql).toContain("visit.payload->>'visitStatus' = 'COMPLETED'");
    expect(sql).toContain('inspection."jobberVisitId" = visit."jobberVisitId"');
  });

  it('counts the enrolled leases the plan has no stop for -- an excluded stop is one it has', async () => {
    const coverage = await build().service.coverage(ORG, Q4.id, NOW);
    const missing = Object.fromEntries(coverage.properties.map((property) => [property.buildingId, property.missingLeases]));

    expect(missing).toMatchObject({ JOINER: 1, UNITS: 2, NEWLEASE: 1, EXCLUDED: 0, REBOOKED: 0, BLOCKED: 0, LEFTOVER: 0 });
  });

  it('says what adding a property would do: add, carry an ended lease’s waiting visit over, or nothing beside one booked', async () => {
    const coverage = await build().service.coverage(ORG, Q4.id, NOW);
    const action = Object.fromEntries(coverage.properties.map((property) => [property.buildingId, property.missingLeaseAction]));

    expect(action).toMatchObject({
      JOINER: 'ADD',
      UNITS: 'ADD',
      // Visited for the old lease: a second visit is the office's call.
      NEWLEASE: 'ADD',
      CARRY: 'CARRY_OVER',
      BOOKEDOLD: 'ALREADY_BOOKED',
      // Every lease has a stop.
      LEFTOVER: null,
      EXCLUDED: null,
    });
    expect(coverage.properties.find((property) => property.buildingId === 'CARRY')).toMatchObject({
      group: 'NOT_SCHEDULED',
      detail: 'NO_DAY',
      visit: expect.objectContaining({ stopId: 's-carry', previousLease: true }),
    });
  });

  it('says when an ended lease’s visit is still waiting beside the current one', async () => {
    expect(await placeOf('LEFTOVER')).toMatchObject({
      group: 'SCHEDULED',
      visit: expect.objectContaining({ stopId: 's-current' }),
      previousLeaseOpen: 1,
    });
  });

  it('lists every property in the package once, by group, and none outside it', async () => {
    const coverage = await build().service.coverage(ORG, Q4.id, NOW);

    expect(coverage.properties.map((property) => property.buildingId)).toEqual([
      'REVIEW',
      'NEWLEASE',
      'REBOOKED',
      'DONE',
      'EARLYQ4',
      'JOBBERDONE',
      'LATE',
      'TODAY',
      'BOOKEDOLD',
      'LEFTOVER',
      'BLOCKED',
      'CARRY',
      'NODAY',
      'CANCELLED',
      'JOINER',
      'UNITS',
      'EXCLUDED',
    ]);
    expect(coverage.properties.find((property) => property.buildingId === 'UNITS')).toMatchObject({ leases: 2, group: 'NONE' });
  });

  it('lists a property out of the package whose visit is still booked, and not one whose visit is done', async () => {
    const coverage = await build().service.coverage(ORG, Q4.id, NOW);

    expect(coverage.leftWithOpenVisit).toEqual([
      {
        buildingId: 'GONE',
        address: 'GONE Oak St',
        city: 'Houston',
        visit: expect.objectContaining({ inspectionId: 'i-gone', scheduledOn: '2026-11-25' }),
      },
    ]);
  });

  /** The tab says a planned visit has nothing in Jobber to cancel, so one that is there must speak for the property. */
  it('names the visit Jobber has over one only planned, at a property out of the package', async () => {
    const { service, prisma } = build();
    prisma.tbpQuarterPlanStop.findMany.mockResolvedValue([
      stop('s-unit-1', 'GONE', 'PLANNED', { scheduledOn: '2026-11-20' }),
      stop('s-unit-2', 'GONE', 'UNSCHEDULED'),
    ]);

    expect((await service.coverage(ORG, Q4.id, NOW)).leftWithOpenVisit.map((leaver) => leaver.visit.stopId)).toEqual(['s-unit-2']);
  });

  describe('a visit Jobber does not have', () => {
    const NOT_LINKED = 'This property is not linked to a Jobber property.';
    const TWO_LINKED = 'This property is linked to more than one Jobber property.';
    const booked = (id: string, scheduledOn: string, send: ReturnType<typeof unsent> | null, status = 'SCHEDULED') =>
      inspection(id, status, scheduledOn, false, null, send);
    const covered = async (stops: unknown[]) => {
      const { service, prisma } = build();
      prisma.tbpQuarterPlanStop.findMany.mockResolvedValue(stops);
      return { coverage: await service.coverage(ORG, Q4.id, NOW), prisma };
    };
    const sendAt = (coverage: Awaited<ReturnType<typeof covered>>['coverage'], buildingId: string) =>
      coverage.properties.find((property) => property.buildingId === buildingId)?.visit?.jobberSend;

    it('says whether it waits its turn, is tried again, or was given up on, and why', async () => {
      const { coverage } = await covered([
        stop('s-1', 'REVIEW', 'PUBLISHED', { inspection: booked('i-1', '2026-11-24', unsent('PENDING')) }),
        stop('s-2', 'CARRY', 'PUBLISHED', { inspection: booked('i-2', '2026-11-24', unsent('FAILED', NOT_LINKED)) }),
        stop('s-3', 'LATE', 'PUBLISHED', { inspection: booked('i-3', '2026-11-24', unsent('ABANDONED', TWO_LINKED)) }),
        // Nothing owed: not booked, and nobody can say why.
        stop('s-4', 'TODAY', 'PUBLISHED', { inspection: booked('i-4', '2026-11-24', null) }),
      ]);

      expect(sendAt(coverage, 'REVIEW')).toEqual({ state: 'WAITING', reason: null });
      expect(sendAt(coverage, 'CARRY')).toEqual({ state: 'RETRYING', reason: NOT_LINKED });
      expect(sendAt(coverage, 'LATE')).toEqual({ state: 'GAVE_UP', reason: TWO_LINKED });
      expect(sendAt(coverage, 'TODAY')).toBeNull();
    });

    it('says why one with no day never reached Jobber’s Unscheduled list', async () => {
      const { coverage } = await covered([stop('s-1', 'NODAY', 'UNSCHEDULED', { send: unsent('ABANDONED', NOT_LINKED) })]);

      expect(sendAt(coverage, 'NODAY')).toEqual({ state: 'GAVE_UP', reason: NOT_LINKED });
      expect(coverage.notSentToJobber.map((entry) => entry.visit.stopId)).toEqual(['s-1']);
    });

    it('lists every one given up on, the soonest first, even behind another unit’s booked visit', async () => {
      const { coverage } = await covered([
        stop('s-later', 'LATE', 'PUBLISHED', { inspection: booked('i-later', '2026-12-08', unsent('ABANDONED', NOT_LINKED)) }),
        stop('s-unit-1', 'UNITS', 'PUBLISHED', { inspection: inspection('i-unit-1', 'SCHEDULED', '2026-11-23'), tenantId: 't-UNITS-1' }),
        stop('s-unit-2', 'UNITS', 'PUBLISHED', {
          inspection: booked('i-unit-2', '2026-11-30', unsent('ABANDONED', TWO_LINKED)),
          tenantId: 't-UNITS-2',
        }),
        stop('s-again', 'CARRY', 'PUBLISHED', { inspection: booked('i-again', '2026-11-24', unsent('FAILED', NOT_LINKED)) }),
      ]);

      // The sooner one speaks for the building, so its row says nothing of the other.
      expect(sendAt(coverage, 'UNITS')).toBeNull();
      expect(coverage.notSentToJobber.map((entry) => [entry.buildingId, entry.visit.stopId, entry.visit.jobberSend?.reason])).toEqual([
        ['UNITS', 's-unit-2', TWO_LINKED],
        ['LATE', 's-later', NOT_LINKED],
      ]);
    });

    it('leaves out one done without Jobber, one taken out of the plan, one Jobber has, and a property that left', async () => {
      const refused = unsent('ABANDONED', NOT_LINKED);
      const { coverage } = await covered([
        stop('s-1', 'REVIEW', 'PUBLISHED', { inspection: booked('i-1', '2026-11-10', refused, 'REVIEW_REQUIRED') }),
        stop('s-2', 'EXCLUDED', 'EXCLUDED', { send: refused }),
        stop('s-3', 'LATE', 'PUBLISHED', { inspection: inspection('i-3', 'SCHEDULED', '2026-11-24', true, null, refused) }),
        stop('s-4', 'GONE', 'PUBLISHED', { inspection: booked('i-4', '2026-11-24', refused) }),
      ]);

      expect(coverage.notSentToJobber).toEqual([]);
      expect(['REVIEW', 'EXCLUDED', 'LATE'].map((buildingId) => sendAt(coverage, buildingId))).toEqual([null, null, null]);
    });

    it('leaves out one the office put in Jobber by hand since, waiting there or done: sending it again would send somebody twice', async () => {
      const refused = (id: string) => booked(id, '2026-11-24', unsent('ABANDONED', TWO_LINKED));
      const { coverage } = await covered([
        // `JOBBER_VISITS` and `DONE_IN_JOBBER` hold the ones made by hand.
        stop('s-1', 'REBOOKED', 'PUBLISHED', { inspection: refused('i-1') }),
        stop('s-2', 'JOBBERDONE', 'PUBLISHED', { inspection: refused('i-2') }),
      ]);

      expect(coverage.notSentToJobber).toEqual([]);
      expect(['REBOOKED', 'JOBBERDONE'].map((buildingId) => sendAt(coverage, buildingId))).toEqual([null, null]);
    });

    it('shows the visit made by hand, when both still wait for their day', async () => {
      const { service, prisma } = build();
      prisma.tbpQuarterPlanStop.findMany.mockResolvedValue([
        stop('s-1', 'REBOOKED', 'PUBLISHED', { inspection: booked('i-1', '2026-11-24', unsent('ABANDONED', TWO_LINKED)) }),
      ]);
      prisma.inspection.findMany.mockResolvedValue([{ ...JOBBER_VISITS[0]!, status: 'SCHEDULED', scheduledAt: day('2026-12-02') }]);
      const coverage = await service.coverage(ORG, Q4.id, NOW);

      expect(coverage.properties.find((property) => property.buildingId === 'REBOOKED')).toMatchObject({
        detail: 'UPCOMING',
        visit: { inspectionId: 'j-rebooked', bookedInJobber: true, jobberSend: null },
      });
      expect(coverage.notSentToJobber).toEqual([]);
    });

    it('keeps a building past its day for a refused unit, whatever the plan booked for another', async () => {
      const { coverage } = await covered([
        stop('s-unit-1', 'UNITS', 'PUBLISHED', { inspection: inspection('i-unit-1', 'SCHEDULED', '2026-12-01'), tenantId: 't-UNITS-1' }),
        stop('s-unit-2', 'UNITS', 'PUBLISHED', {
          inspection: booked('i-unit-2', '2026-11-10', unsent('ABANDONED', TWO_LINKED)),
          tenantId: 't-UNITS-2',
        }),
      ]);

      expect(coverage.properties.find((property) => property.buildingId === 'UNITS')).toMatchObject({
        detail: 'PAST_DUE',
        visit: { stopId: 's-unit-2', jobberSend: { state: 'GAVE_UP', reason: TWO_LINKED } },
      });
    });

    it('lists a new tenant’s, though the property was visited for the old one', async () => {
      const { coverage } = await covered([
        stop('s-old', 'REVIEW', 'PUBLISHED', {
          inspection: inspection('i-old', 'COMPLETED', '2026-10-07'),
          leaseActive: false,
          tenantId: 't-old',
        }),
        stop('s-new', 'REVIEW', 'PUBLISHED', { inspection: booked('i-new', '2026-11-24', unsent('ABANDONED', NOT_LINKED)) }),
      ]);

      expect(coverage.notSentToJobber.map((entry) => entry.visit.stopId)).toEqual(['s-new']);
    });

    it('says why on its row, but does not list, one the plan cannot send again: already started, or not the plan’s', async () => {
      const refused = unsent('ABANDONED', NOT_LINKED);
      const { service, prisma } = build();
      prisma.tbpQuarterPlanStop.findMany.mockResolvedValue([
        stop('s-1', 'REVIEW', 'PUBLISHED', { inspection: booked('i-1', '2026-11-19', refused, 'IN_PROGRESS') }),
      ]);
      prisma.inspection.findMany.mockResolvedValue([
        { ...JOBBER_VISITS[0]!, status: 'SCHEDULED', scheduledAt: day('2026-12-02'), jobberVisitId: null, jobberOutboundTasks: [refused] },
      ]);
      const coverage = await service.coverage(ORG, Q4.id, NOW);

      const said = { state: 'GAVE_UP', reason: NOT_LINKED };
      expect(['REVIEW', 'REBOOKED'].map((buildingId) => sendAt(coverage, buildingId))).toEqual([said, said]);
      expect(coverage.notSentToJobber).toEqual([]);
    });

    it('says how it stands for a property that left, and names the one Jobber has when there is one', async () => {
      const refused = unsent('ABANDONED', NOT_LINKED);
      const only = await covered([stop('s-1', 'GONE', 'PUBLISHED', { inspection: booked('i-1', '2026-11-24', refused) })]);
      expect(only.coverage.leftWithOpenVisit.map((entry) => entry.visit.jobberSend)).toEqual([{ state: 'GAVE_UP', reason: NOT_LINKED }]);

      const both = await covered([
        stop('s-1', 'GONE', 'PUBLISHED', { inspection: booked('i-1', '2026-11-24', refused) }),
        stop('s-2', 'GONE', 'PUBLISHED', { inspection: inspection('i-2', 'SCHEDULED', '2026-12-08'), tenantId: 't-GONE-2' }),
      ]);
      expect(both.coverage.leftWithOpenVisit.map((entry) => entry.visit.stopId)).toEqual(['s-2']);
    });

    it('leaves out an ended lease’s, unless it is the only visit its property has', async () => {
      const refused = (id: string, day: string) => booked(id, day, unsent('ABANDONED', NOT_LINKED));
      const ended = { leaseActive: false, tenantId: 't-old' };
      const { coverage } = await covered([
        stop('s-now', 'REVIEW', 'PUBLISHED', { inspection: inspection('i-now', 'SCHEDULED', '2026-11-23') }),
        stop('s-old', 'REVIEW', 'PUBLISHED', { inspection: refused('i-old', '2026-11-24'), ...ended }),
        stop('s-only', 'CARRY', 'PUBLISHED', { inspection: refused('i-only', '2026-11-25'), ...ended }),
      ]);

      expect(coverage.notSentToJobber.map((entry) => entry.visit.stopId)).toEqual(['s-only']);
    });

    it('reads only this organization’s bookings still owed, never a note or a completion', async () => {
      const { prisma } = await covered([]);
      const { select } = prisma.tbpQuarterPlanStop.findMany.mock.calls[0]![0];
      const direct = prisma.inspection.findMany.mock.calls[0]![0].select;

      const bookings = { organizationId: ORG, kind: { in: ['TBP_VISIT_CREATE', 'VISIT_CREATE'] }, status: { not: 'SENT' } };
      expect(select.inspection.select.jobberOutboundTasks.where).toEqual(bookings);
      expect(direct.jobberOutboundTasks.where).toEqual(bookings);
      expect(select.jobberTasks.where).toEqual({ ...bookings, kind: { in: ['TBP_JOB_UNSCHEDULED'] } });
    });
  });

  /** Unscheduled here, and Jobber never took it: the stop keeps its job but has no visit number, and Jobber still has the old day. */
  it.each(['FAILED', 'PLANNED'])('counts a %s visit Jobber was asked to take off its day, and has not, as in Jobber', async (status) => {
    const { service, prisma } = build();
    prisma.tbpQuarterPlanStop.findMany.mockResolvedValue([
      stop('s-unit-1', 'GONE', 'PLANNED', { scheduledOn: '2026-11-20' }),
      stop('s-unit-2', 'GONE', status, { scheduledOn: '2026-12-01', jobberJobId: 'job-2' }),
    ]);

    expect((await service.coverage(ORG, Q4.id, NOW)).leftWithOpenVisit.map((leaver) => leaver.visit)).toEqual([
      expect.objectContaining({ stopId: 's-unit-2', bookedInJobber: true }),
    ]);
  });

  it('still lists one whose visits are all only planned, by the soonest', async () => {
    const { service, prisma } = build();
    prisma.tbpQuarterPlanStop.findMany.mockResolvedValue([
      stop('s-unit-1', 'GONE', 'PLANNED', { scheduledOn: '2026-12-01' }),
      stop('s-unit-2', 'GONE', 'PLANNED', { scheduledOn: '2026-11-20' }),
    ]);

    expect((await service.coverage(ORG, Q4.id, NOW)).leftWithOpenVisit).toEqual([
      expect.objectContaining({ buildingId: 'GONE', visit: expect.objectContaining({ stopId: 's-unit-2', inspectionId: null, bookedInJobber: false }) }),
    ]);
  });

  it('reads the quarter a benefit-package title names, with or without its year', () => {
    expect(benefitPackageQuarter('Zone 1 - Q4 2026 Tenant Benefit Package', '2026-11-16')).toBe('Q4 2026');
    expect(benefitPackageQuarter('Zone 2 - Q4 Tenant Benefit Package', '2026-11-30')).toBe('Q4 2026');
    expect(benefitPackageQuarter('Zone 3 - Q4 TBP Pest Control + Filter Change', '2026-10-14')).toBe('Q4 2026');
    // Booked early, in the last days of the year before.
    expect(benefitPackageQuarter('Zone 1 - Q1 TBP Filter Change + Pest Control', '2026-12-28')).toBe('Q1 2027');
    // The year written wins, even a mistyped one.
    expect(benefitPackageQuarter('Zone 2 - Q1 2025 Tenant Benefit Package', '2026-01-28')).toBe('Q1 2025');
    // Not the programme, or no quarter named.
    expect(benefitPackageQuarter('Zone 1 - Q4 Filter Drop', '2026-11-16')).toBeNull();
    expect(benefitPackageQuarter('Zone 1 - TBP Filter Change', '2026-11-16')).toBeNull();
    expect(benefitPackageQuarter('Zone 1 - General Maintenance - #44705', '2026-11-16')).toBeNull();
    expect(benefitPackageQuarter(null, '2026-11-16')).toBeNull();
  });

  it('refuses a plan of another organization', async () => {
    await expect(build().service.coverage('org-2', Q4.id, NOW)).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    await expect(build({ plan: null }).service.coverage(ORG, Q4.id, NOW)).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
  });
});
