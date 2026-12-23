import { TbpStopStatus } from '@prisma/client';

import type { AuthenticatedRequest } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { PlanPublishCheckController } from '../src/planning/plan-publish-check.controller';
import { PlanPublishCheckService } from '../src/planning/plan-publish-check.service';
import { QuarterCoverageService } from '../src/planning/quarter-coverage.service';

/**
 * What the Publish window says before a quarter is booked (the office,
 * 2026-12-23): the Group maker had 406 properties and Publish said 397, because
 * the draft was as it was built in October and nothing said so. Counted against
 * the real Coverage reading, so the two never differ. Places invented.
 */

const ORG = 'org-1';
const PLAN = { id: 'plan-1', quarterYear: 2027, quarterNumber: 1, generatedAt: new Date('2026-10-05T14:00:00Z') };

interface Lease {
  id: string;
  building: string;
  isActive?: boolean;
  enrolled?: string;
}

interface Stop {
  id: string;
  building: string | null;
  lease: string;
  status?: TbpStopStatus;
  scheduledOn?: string | null;
  inspection?: boolean;
}

type In = { in?: string[]; not?: null };

/** The rows a `where` of `publishable` lets through, as Postgres would. */
interface StopWhere {
  organizationId: string;
  planId: string;
  inspectionId?: null;
  OR?: { status: TbpStopStatus | { in: TbpStopStatus[] }; scheduledOn?: { not: null } }[];
}

function build(leases: Lease[], stops: Stop[]) {
  const only = (ids: In | undefined, id: string | null) => !ids?.in || (id !== null && ids.in.includes(id));
  const leaseOf = new Map(leases.map((lease) => [lease.id, lease]));
  const rows = stops.map((stop) => ({
    id: stop.id,
    propertywareBuildingId: stop.building,
    propertywareTenantId: stop.lease,
    status: stop.status ?? TbpStopStatus.PLANNED,
    scheduledOn: stop.scheduledOn === null ? null : new Date(`${stop.scheduledOn ?? '2027-01-05'}T00:00:00.000Z`),
    inspectionType: 'OCCUPIED',
    jobberVisitId: null,
    jobberTasks: [],
    blockedMessage: null,
    assignedTechnician: null,
    inspectionId: stop.inspection ? `i-${stop.id}` : null,
    tenant: { isActive: leaseOf.get(stop.lease)?.isActive ?? true, propertywareBuildingId: stop.building },
    inspection: stop.inspection
      ? { id: `i-${stop.id}`, status: 'SCHEDULED', scheduledAt: new Date(), submittedAt: null, completedAt: null, jobberVisitId: null, jobberOutboundTasks: [], assignments: [] }
      : null,
  }));
  const tenancies = leases.map((lease) => ({
    id: lease.id,
    propertywareBuildingId: lease.building,
    isActive: lease.isActive ?? true,
    tbpEnrollment: lease.enrolled ?? 'Yes',
    zone: 'Zone 1',
    deactivatedAt: null,
    firstSyncedAt: new Date('2026-09-04T08:00:00Z'),
  }));
  const prisma = {
    tbpQuarterPlan: {
      findFirst: jest.fn(({ where }: { where: { id: string; organizationId: string } }) =>
        Promise.resolve(where.id === PLAN.id && where.organizationId === ORG ? PLAN : null),
      ),
    },
    tbpQuarterPlanStop: {
      findMany: jest.fn(({ where }: { where: StopWhere }) =>
        Promise.resolve(
          rows.filter(
            (row) =>
              (where.inspectionId === undefined || row.inspectionId === null) &&
              (!where.OR ||
                where.OR.some(
                  (one) =>
                    (typeof one.status === 'string' ? row.status === one.status : one.status.in.includes(row.status)) &&
                    (!one.scheduledOn || row.scheduledOn !== null),
                )),
          ),
        ),
      ),
    },
    inspection: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    propertywareTenant: {
      findMany: jest.fn(({ where }: { where: { isActive?: boolean; propertywareBuildingId: In } }) =>
        Promise.resolve(
          tenancies.filter(
            (row) =>
              (where.isActive === undefined || row.isActive === where.isActive) &&
              only(where.propertywareBuildingId, row.propertywareBuildingId),
          ),
        ),
      ),
    },
    propertyServiceStatus: { findMany: jest.fn().mockResolvedValue([]) },
    propertywareBuilding: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const client = prisma as unknown as PrismaService;
  return { service: new PlanPublishCheckService(client, new QuarterCoverageService(client)), prisma };
}

describe('what publishing a quarter would leave out', () => {
  it('is nothing on a plan that still matches the package', async () => {
    const { service } = build([{ id: 't-a', building: 'A' }], [{ id: 's-a', building: 'A', lease: 't-a' }]);

    expect(await service.check(ORG, PLAN.id)).toEqual({
      planId: 'plan-1',
      builtAt: '2026-10-05T14:00:00.000Z',
      bookable: 1,
      joined: 0,
      left: { properties: 0, stopIds: [] },
      previousLease: 0,
    });
  });

  /** Q1 2027 on 23 December: 397 visits in the draft, 408 properties in the package. */
  it('says who joined and who left the quarter the office asked about', async () => {
    const here = Array.from({ length: 379 }, (_, index) => `here-${index}`);
    const newLease = Array.from({ length: 6 }, (_, index) => `renewed-${index}`);
    const gone = Array.from({ length: 10 }, (_, index) => `gone-${index}`);
    const joined = Array.from({ length: 23 }, (_, index) => `joined-${index}`);
    const { service } = build(
      [
        ...[...here, ...joined].map((building) => ({ id: `t-${building}`, building })),
        ...newLease.flatMap((building) => [
          { id: `t-${building}`, building, isActive: false },
          { id: `t-${building}-new`, building },
        ]),
        ...gone.map((building) => ({ id: `t-${building}`, building, isActive: false })),
      ],
      [
        ...[...here, ...newLease, ...gone].map((building) => ({ id: `s-${building}`, building, lease: `t-${building}` })),
        // One of them is a building of three leases.
        { id: 's-gone-0b', building: 'gone-0', lease: 't-gone-0' },
        { id: 's-gone-0c', building: 'gone-0', lease: 't-gone-0' },
      ],
    );

    const check = await service.check(ORG, PLAN.id);

    expect(check).toMatchObject({ bookable: 385, joined: 23, previousLease: 6, left: { properties: 10 } });
    expect(check.left.stopIds).toHaveLength(12);
    expect(check.bookable + check.left.stopIds.length).toBe(397);
  });

  it('counts only visits publishing would book: not one booked already, nor one left out', async () => {
    const { service } = build(
      [{ id: 't-gone', building: 'GONE', enrolled: 'No' }],
      [
        { id: 's-booked', building: 'GONE', lease: 't-gone', status: TbpStopStatus.PUBLISHED, inspection: true },
        { id: 's-excluded', building: 'GONE', lease: 't-gone', status: TbpStopStatus.EXCLUDED },
        { id: 's-in-jobber', building: 'GONE', lease: 't-gone', status: TbpStopStatus.UNSCHEDULED, scheduledOn: null },
        // These three it would: with no day, given one since, and one it could not book last time.
        { id: 's-no-day', building: 'GONE', lease: 't-gone', status: TbpStopStatus.BLOCKED, scheduledOn: null },
        { id: 's-redated', building: 'GONE', lease: 't-gone', status: TbpStopStatus.UNSCHEDULED },
        { id: 's-failed', building: 'GONE', lease: 't-gone', status: TbpStopStatus.FAILED },
      ],
    );

    const check = await service.check(ORG, PLAN.id);

    expect(check.left).toEqual({ properties: 1, stopIds: ['s-no-day', 's-redated', 's-failed'] });
    expect(check.bookable).toBe(0);
  });

  /** Taken out by somebody: a decision, not a property the plan has missed. */
  it('does not call a property joined when its visit was left out of the quarter', async () => {
    const { service } = build(
      [{ id: 't-a', building: 'A' }],
      [{ id: 's-a', building: 'A', lease: 't-a', status: TbpStopStatus.EXCLUDED }],
    );

    expect((await service.check(ORG, PLAN.id)).joined).toBe(0);
  });

  it('finds no plan of another organization, and reads nothing for it', async () => {
    const { service, prisma } = build([], []);

    await expect(service.check('org-2', PLAN.id)).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    expect(prisma.tbpQuarterPlanStop.findMany).not.toHaveBeenCalled();
  });
});

describe('the console asking', () => {
  it('is answered for the caller’s own organization', async () => {
    const check = jest.fn().mockResolvedValue({});
    const controller = new PlanPublishCheckController({ check } as unknown as PlanPublishCheckService);

    await controller.get({ user: { organizationId: ORG } } as unknown as AuthenticatedRequest, PLAN.id);

    expect(check).toHaveBeenCalledWith(ORG, PLAN.id);
  });
});
