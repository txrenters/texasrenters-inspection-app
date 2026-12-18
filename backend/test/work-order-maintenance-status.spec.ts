import {
  CLOSED_WORK_ORDER_STATUSES,
  maintenanceStatusCounts,
  maintenanceStatusOf,
  workOrdersAtMaintenanceStatus,
} from '../src/work-orders/work-order-maintenance-status';
import { workOrderStanding } from '../src/work-orders/work-order-standing';

/**
 * The Work orders list by its Maintenance status column (the office,
 * 2026-12-18: "add a filter in table like ... maintenance status filter").
 * The status is the maintenance app's own words in each work order's last
 * hand-off. Everything here is invented.
 */
const ORG = '10000000-0000-4000-8000-000000000001';

describe("the work orders at one of the maintenance app's statuses", () => {
  it("is one read of this app's own hand-offs, kept to the organization, whatever the case typed", async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'wo-1' }, { id: 'wo-2' }]) };

    await expect(workOrdersAtMaintenanceStatus(prisma as never, ORG, ' scheduled ')).resolves.toEqual(['wo-1', 'wo-2']);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    // What was typed is a value of the query, never part of its text.
    expect(sql.values).toEqual(expect.arrayContaining([ORG, ' scheduled ']));
    expect(sql.sql).not.toContain('scheduled');
    expect(sql.sql).toContain('"WorkOrderImport"');
    expect(sql.sql).toContain(`w."status" = 'PROCESSED'`);
    expect(sql.sql).toContain(`i."source" = 'WORK_ORDER'`);
    // Each work order's last hand-off, not every one it ever had.
    expect(sql.sql).toContain('DISTINCT ON (w."inspectionId")');
    expect(sql.sql).toContain('w."lastReceivedAt" DESC');
    expect(sql.sql).toContain('LOWER(h."status") = LOWER(BTRIM(');
    // A closed work order is at "Closed", not at the service status it was left at.
    expect(sql.sql).toContain(`LOWER(BTRIM(w."payload"->'work_order'->>'status')) = ANY(`);
    expect(sql.values).toContainEqual(CLOSED_WORK_ORDER_STATUSES);
  });
});

describe('what the Maintenance status column reads', () => {
  it('is the service status while the work order is open', () => {
    expect(maintenanceStatusOf({ status: 'Open', service_status: ' Scheduled ' })).toBe('Scheduled');
    expect(maintenanceStatusOf({ status: null, service_status: 'New' })).toBe('New');
    expect(maintenanceStatusOf({ status: 'Open', service_status: '' })).toBeNull();
    expect(maintenanceStatusOf(null)).toBeNull();
  });

  it('is the work order status once the maintenance app closed it, whatever the service status was left at', () => {
    expect(maintenanceStatusOf({ status: 'Closed', service_status: 'New' })).toBe('Closed');
    expect(maintenanceStatusOf({ status: ' canceled by tenant ', service_status: 'Scheduled' })).toBe('canceled by tenant');
    expect(workOrderStanding({ work_order: { status: 'Closed', service_status: 'New' } })).toMatchObject({
      serviceStatus: 'Closed',
      finished: false,
    });
    // Finished is still judged by the service status, not hidden by the close.
    expect(
      workOrderStanding({ work_order: { status: 'Closed', service_status: 'COMPLETED - VERIFIED - WAITING ON BILL' } }),
    ).toMatchObject({ serviceStatus: 'Closed', finished: true });
  });
});

describe('the statuses to choose from', () => {
  it('is one read, the most common first, each with how many work orders are at it', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        { status: 'Scheduled', count: 61 },
        { status: 'Assigned - Waiting on Scheduling', count: 12 },
      ]),
    };

    await expect(maintenanceStatusCounts(prisma as never, ORG)).resolves.toEqual([
      { status: 'Scheduled', count: 61 },
      { status: 'Assigned - Waiting on Scheduling', count: 12 },
    ]);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(sql.values).toContain(ORG);
    expect(sql.sql).toContain('GROUP BY LOWER(h."status")');
    expect(sql.sql).toContain('h."status" IS NOT NULL');
  });
});
