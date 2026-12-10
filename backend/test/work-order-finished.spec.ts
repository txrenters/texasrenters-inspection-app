import { WorkOrderDoneOutcome } from '@prisma/client';

import { finishedNotDoneInJobber, isFinishedServiceStatus, reportedDoneOf, unassignedWorkOrdersAlreadyDone } from '../src/work-orders/work-order-finished';
import { workOrderStanding } from '../src/work-orders/work-order-standing';

/**
 * Work orders the maintenance app has as finished whose Jobber job nobody
 * completed (the office, 2026-12-08: "some user do not update the status in
 * jobber, thats why there is some data inconsistency in work order").
 */

const ORG = '10000000-0000-4000-8000-000000000001';

describe('whether the maintenance app has a work order as finished', () => {
  it('reads the statuses the office named as finished', () => {
    expect(isFinishedServiceStatus('COMPLETED - VERIFIED - WAITING ON BILL')).toBe(true);
    expect(isFinishedServiceStatus('SERVICE COMPLETED - CALL TENANT FOR FOLLOWUP')).toBe(true);
    expect(isFinishedServiceStatus('  Completed')).toBe(true);
  });

  it('does not read one still in hand as finished, nor one that only mentions the word', () => {
    expect(isFinishedServiceStatus('Assigned - Waiting on Scheduling')).toBe(false);
    expect(isFinishedServiceStatus('Scheduled - not completed yet')).toBe(false);
    expect(isFinishedServiceStatus('')).toBe(false);
    expect(isFinishedServiceStatus(null)).toBe(false);
  });

  it("carries the maintenance app's words on the work order, and whether they mean finished", () => {
    expect(workOrderStanding({ work_order: { service_status: ' COMPLETED - VERIFIED - WAITING ON BILL ' } })).toMatchObject({
      serviceStatus: 'COMPLETED - VERIFIED - WAITING ON BILL',
      finished: true,
    });
    expect(workOrderStanding({ work_order: { service_status: 'Assigned - Waiting on Scheduling' } })).toMatchObject({
      serviceStatus: 'Assigned - Waiting on Scheduling',
      finished: false,
    });
    // A completed date finishes it whatever the status says.
    expect(workOrderStanding({ work_order: { service_status: null, completed_date: '2026-12-01T00:00:00+00:00' } })).toMatchObject({
      serviceStatus: null,
      finished: true,
    });
    expect(workOrderStanding(null)).toMatchObject({ serviceStatus: null, finished: false });
  });
});

describe('the list of them', () => {
  it("is one read of this app's own tables, kept to the organization", async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'wo-1' }, { id: 'wo-2' }]) };

    await expect(finishedNotDoneInJobber(prisma as never, ORG)).resolves.toEqual(['wo-1', 'wo-2']);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(sql.values).toContain(ORG);
    expect(sql.sql).toContain('"WorkOrderImport"');
    expect(sql.sql).toContain('"JobberVisitImport"');
    expect(sql.sql).toContain(`i."source" = 'WORK_ORDER'`);
  });
});

/**
 * A work order already done is not waiting for a technician (the office,
 * 2026-12-09, with work order 44763 -- "COMPLETED - VERIFIED - WAITING ON BILL"
 * in the maintenance app and still under Unassigned: "if we can detect if the
 * job is complete somehow do not show it there").
 */
describe('the unassigned work orders that are already done', () => {
  it("is one read of this app's own tables: finished in the maintenance app, or completed in Jobber", async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'wo-1' }]) };

    await expect(unassignedWorkOrdersAlreadyDone(prisma as never, ORG)).resolves.toEqual(['wo-1']);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = prisma.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(sql.values).toContain(ORG);
    expect(sql.sql).toContain(`i."source" = 'WORK_ORDER'`);
    // Only the ones the Unassigned list would show: still to come, nobody on them.
    expect(sql.sql).toContain('"InspectionAssignment"');
    expect(sql.values).toContainEqual(expect.arrayContaining(['SCHEDULED']));
    // Either way of knowing it is done.
    expect(sql.sql).toContain(`'service_status'`);
    expect(sql.sql).toContain(`'completed_date'`);
    expect(sql.sql).toContain(`'completedAt'`);
  });
});

/**
 * A work order whose notes or messages say the work was done (the office,
 * 2026-12-10, with work order 44871: "Job is complete." in a vendor's note,
 * "Open / Scheduled" in the maintenance app).
 */
describe('a work order its notes say is done', () => {
  it('counts on both lists while the reading stands, and not once somebody said "Not done"', async () => {
    for (const read of [finishedNotDoneInJobber, unassignedWorkOrdersAlreadyDone]) {
      const prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
      await read(prisma as never, ORG);
      const sql = (prisma.$queryRaw.mock.calls[0][0] as { sql: string }).sql;
      expect(sql).toContain('"WorkOrderDoneReading"');
      expect(sql).toContain(`r."outcome" = 'DONE'`);
      expect(sql).toContain('r."dismissedAt" IS NULL');
    }
  });

  it('carries the sentence and its date to the lists, and nothing once set aside', () => {
    const reading = {
      outcome: WorkOrderDoneOutcome.DONE,
      quote: 'Job is complete.',
      quoteSource: 'NOTE',
      saidOn: new Date('2026-12-02T18:00:00.000Z'),
      dismissedAt: null,
    };
    expect(reportedDoneOf(reading)).toEqual({ quote: 'Job is complete.', source: 'NOTE', saidOn: '2026-12-02T18:00:00.000Z' });
    expect(reportedDoneOf({ ...reading, quoteSource: 'MESSAGES', saidOn: null })).toEqual({
      quote: 'Job is complete.',
      source: 'MESSAGES',
      saidOn: null,
    });
    expect(reportedDoneOf({ ...reading, dismissedAt: new Date() })).toBeNull();
    expect(reportedDoneOf({ ...reading, outcome: WorkOrderDoneOutcome.NOT_DONE, quote: null })).toBeNull();
    expect(reportedDoneOf(null)).toBeNull();
  });
});
