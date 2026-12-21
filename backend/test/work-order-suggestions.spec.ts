import { SUGGESTIONS_LISTED, WorkOrderSuggestionsService } from '../src/work-orders/work-order-suggestions.service';

/**
 * The Schedule's "AI suggestions" card (2026-12-01): the matcher's stored
 * readings for work orders nobody is on yet, each with the day the office's
 * rules put it on. What matters is what it never does -- ask an AI, assign
 * anybody, or read another organization's -- and that work already done, or a
 * suggestion nobody could act on, is not offered. 2026-11-30 is a Monday.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-30T18:00:00.000Z'); // midday Monday in Texas

const building = (over: Record<string, unknown> = {}) => ({
  name: 'Sample House',
  addressLine1: '12 Sample St',
  latitude: 29.76,
  longitude: -95.37,
  geofence: null,
  ...over,
});

const row = (over: Record<string, unknown> = {}, inspection: Record<string, unknown> = {}, order: Record<string, unknown> = {}) => ({
  inspectionId: '20000000-0000-4000-8000-000000000001',
  outcome: 'SUGGESTED',
  reason: 'Ada Example holds Plumbing at Major and is 4 miles away.',
  summary: 'The kitchen tap drips.',
  confidence: 88,
  scope: 'MINOR',
  technician: { id: 'tech-ada', displayName: 'Ada Example', isActive: true, email: 'Ada@Example.test' },
  inspection: {
    scheduledAt: new Date('2026-12-02T00:00:00.000Z'),
    createdAt: new Date('2026-11-30T15:00:00.000Z'),
    jobberJobId: null,
    propertywareBuildingId: 'building-1',
    propertywareBuilding: building(),
    workOrderImports: [
      {
        workOrderNumber: 9001,
        payload: {
          work_order: { approved_date: '2026-11-30', cost_estimate: 120, created_date: '2026-11-30T15:00:00Z', is_emergency: false, ...order },
          approval: null,
        },
      },
    ],
    ...inspection,
  },
  ...over,
});

function setup(
  rows: unknown[],
  { jobVisits = [] as unknown[], assigned = [] as unknown[], jobberWork = [] as unknown[], links = [] as unknown[] } = {},
) {
  const prisma: Record<string, any> = {
    workOrderTriage: { findMany: jest.fn().mockResolvedValue(rows), update: jest.fn(), create: jest.fn() },
    jobberVisitImport: { findMany: jest.fn().mockResolvedValue(jobVisits) },
    inspectionAssignment: { findMany: jest.fn().mockResolvedValue(assigned), create: jest.fn(), updateMany: jest.fn() },
    jobberPropertyLink: { findMany: jest.fn().mockResolvedValue(links) },
    inspection: { update: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue(jobberWork),
  };
  return { prisma, service: new WorkOrderSuggestionsService(prisma as never) };
}

const saved = process.env.WORK_ORDER_AUTO_ASSIGN;
afterEach(() => {
  if (saved === undefined) delete process.env.WORK_ORDER_AUTO_ASSIGN;
  else process.env.WORK_ORDER_AUTO_ASSIGN = saved;
});

describe("the matcher's suggestions for work orders still waiting", () => {
  it('reads this organization only: work still to happen that nobody is on', async () => {
    const { service, prisma } = setup([]);
    await service.list(ORG, NOW);
    const query = prisma.workOrderTriage.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      organizationId: ORG,
      outcome: { in: ['SUGGESTED', 'NO_FIT', 'LOW_CONFIDENCE'] },
      inspection: {
        organizationId: ORG,
        status: 'SCHEDULED',
        assignments: { none: { isCurrent: true } },
        // Nor one whose notes or messages say it is done, unless somebody said "Not done" (2026-12-10).
        NOT: { workOrderDoneReading: { is: { outcome: 'DONE', dismissedAt: null } } },
      },
    });
    // With nothing to suggest, nothing else is read.
    expect(prisma.jobberVisitImport.findMany).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('says who would be sent, why, and on which day by the rules', async () => {
    const { service } = setup([row()]);
    const { items, more } = await service.list(ORG, NOW);
    expect(more).toBe(false);
    expect(items).toEqual([
      {
        inspectionId: '20000000-0000-4000-8000-000000000001',
        workOrderNumber: 9001,
        property: '12 Sample St',
        buildingId: 'building-1',
        date: '2026-12-02',
        kind: 'SUGGESTED',
        technician: { id: 'tech-ada', name: 'Ada Example' },
        reason: 'Ada Example holds Plumbing at Major and is 4 miles away.',
        summary: 'The kitchen tap drips.',
        confidence: 88,
        scope: 'MINOR',
        approved: true,
        estimate: 120,
        emergency: false,
        created: '2026-11-30',
        // Not before it is 24 hours old; due 4 business days after Monday.
        suggestedDate: '2026-12-01',
        dueBy: '2026-12-04',
        overdue: false,
        dayRule: 'EARLIEST',
        near: null,
      },
    ]);
  });

  it('only reads: no reading is made or changed, and nobody is assigned', async () => {
    const { service, prisma } = setup([row(), row({ outcome: 'NO_FIT', technician: null })]);
    await service.list(ORG, NOW);
    expect(prisma.workOrderTriage.update).not.toHaveBeenCalled();
    expect(prisma.workOrderTriage.create).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.updateMany).not.toHaveBeenCalled();
    expect(prisma.inspection.update).not.toHaveBeenCalled();
  });

  it('reads a fixed handful of times however many are listed', async () => {
    const many = Array.from({ length: 30 }, (_, index) => row({ inspectionId: `i-${index}` }, { jobberJobId: `job-${index}` }));
    const { service, prisma } = setup(many);
    await service.list(ORG, NOW);
    expect(prisma.workOrderTriage.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.jobberVisitImport.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.inspectionAssignment.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('work already done is not suggested (2026-12-01)', () => {
  const visit = (over: Record<string, unknown>) => ({
    jobberJobId: 'job-1',
    payload: { id: 'v-1', startAt: '2026-11-30T15:00:00.000Z', completedAt: null, ...over },
  });

  it('leaves out a work order whose Jobber job has nothing left to do', async () => {
    const { service, prisma } = setup([row({}, { jobberJobId: 'job-1' })], {
      jobVisits: [visit({ completedAt: '2026-11-30T17:00:00.000Z' })],
    });
    expect((await service.list(ORG, NOW)).items).toEqual([]);
    expect(prisma.jobberVisitImport.findMany.mock.calls[0][0].where).toEqual({ organizationId: ORG, jobberJobId: { in: ['job-1'] } });
  });

  it('keeps one whose Jobber visit is still to do, and one with a second visit still open', async () => {
    const open = setup([row({}, { jobberJobId: 'job-1' })], { jobVisits: [visit({})] });
    expect((await open.service.list(ORG, NOW)).items).toHaveLength(1);
    const half = setup([row({}, { jobberJobId: 'job-1' })], {
      jobVisits: [
        visit({ completedAt: '2026-11-30T17:00:00.000Z' }),
        visit({ id: 'v-2', startAt: '2026-12-02T15:00:00.000Z' }),
      ],
    });
    expect((await half.service.list(ORG, NOW)).items).toHaveLength(1);
  });

  // The office, 2026-12-21, #45018 on Kevin's day and still listed: "already scheduled yet it still shows in ai suggestions".
  it("leaves out one whose Jobber visit is on a coming day with somebody on it, and keeps one whose day has passed", async () => {
    const team = { assignedUsers: { nodes: [{ id: 'u-1', name: { full: 'Kevin Example' }, email: { raw: 'kevin@example.test' } }] } };
    const booked = setup([row({}, { jobberJobId: 'job-1' })], { jobVisits: [visit({ startAt: '2026-12-01T15:00:00.000Z', ...team })] });
    expect((await booked.service.list(ORG, NOW)).items).toEqual([]);
    const missed = setup([row({}, { jobberJobId: 'job-1' })], { jobVisits: [visit({ startAt: '2026-11-27T15:00:00.000Z', ...team })] });
    expect((await missed.service.list(ORG, NOW)).items).toHaveLength(1);
  });

  it('leaves out one the maintenance app marked completed', async () => {
    const { service } = setup([row({}, {}, { completed_date: '2026-11-30' })]);
    expect((await service.list(ORG, NOW)).items).toEqual([]);
  });

  it('still fills the list when the first ones read turn out to be done', async () => {
    const done = Array.from({ length: 10 }, (_, index) => row({ inspectionId: `done-${index}` }, {}, { completed_date: '2026-11-29' }));
    const waiting = Array.from({ length: SUGGESTIONS_LISTED + 1 }, (_, index) => row({ inspectionId: `i-${index}` }));
    const { service } = setup([...done, ...waiting]);
    const { items, more } = await service.list(ORG, NOW);
    expect(items).toHaveLength(SUGGESTIONS_LISTED);
    expect(items.every((item) => item.inspectionId.startsWith('i-'))).toBe(true);
    expect(more).toBe(true);
  });
});

describe('the day it is suggested for', () => {
  it('is the same day for an emergency, and emergencies come first', async () => {
    const { service } = setup([
      row({ inspectionId: 'routine' }),
      row({ inspectionId: 'urgent' }, {}, { is_emergency: true }),
    ]);
    const { items } = await service.list(ORG, NOW);
    expect(items.map((item) => item.inspectionId)).toEqual(['urgent', 'routine']);
    expect(items[0]).toMatchObject({ emergency: true, suggestedDate: '2026-11-30', dueBy: '2026-11-30', dayRule: 'EMERGENCY', overdue: false });
  });

  it("is the day the technician already has work nearby: their inspections here, and their Jobber work", async () => {
    const nearby = { name: 'Near', addressLine1: '9 Near Rd', latitude: 29.803, longitude: -95.37, geofence: null };
    const { service, prisma } = setup([row()], {
      assigned: [
        {
          technicianId: 'tech-ada',
          inspection: { scheduledAt: new Date('2026-12-03T00:00:00.000Z'), propertywareBuildingId: 'building-near', propertywareBuilding: nearby },
        },
      ],
    });
    const { items } = await service.list(ORG, NOW);
    expect(items[0]).toMatchObject({ suggestedDate: '2026-12-03', dayRule: 'CLUSTER' });
    expect(items[0]?.near).toMatchObject({ buildingId: 'building-near', property: '9 Near Rd' });
    // Only the suggested technicians, only this organization, only the days the rules can reach.
    const where = prisma.inspectionAssignment.findMany.mock.calls[0][0].where;
    expect(where.technicianId).toEqual({ in: ['tech-ada'] });
    expect(where.inspection.organizationId).toBe(ORG);
    expect(where.inspection.scheduledAt).toEqual({ gte: new Date('2026-11-30T00:00:00.000Z'), lte: new Date('2026-12-04T00:00:00.000Z') });

    const jobber = setup([row()], {
      jobberWork: [
        {
          payload: {
            id: 'v-9',
            startAt: '2026-12-02T15:00:00.000Z',
            completedAt: null,
            property: { id: 'jp-1' },
            assignedUsers: { nodes: [{ id: 'u-1', email: { raw: 'ada@example.test' }, name: { full: 'Ada Example' } }] },
          },
        },
      ],
      links: [{ jobberPropertyId: 'jp-1', propertywareBuildingId: 'building-near', propertywareBuilding: nearby }],
    });
    const second = await jobber.service.list(ORG, NOW);
    expect(second.items[0]).toMatchObject({ suggestedDate: '2026-12-02', dayRule: 'CLUSTER' });
    expect(jobber.prisma.jobberPropertyLink.findMany.mock.calls[0][0].where.organizationId).toBe(ORG);
  });

  it("uses the office's corrected centre for a property when there is one", async () => {
    const moved = building({ latitude: 31, longitude: -97, geofence: { latitude: 29.76, longitude: -95.37 } });
    const nearby = { name: 'Near', addressLine1: '9 Near Rd', latitude: 29.803, longitude: -95.37, geofence: null };
    const { service } = setup([row({}, { propertywareBuilding: moved })], {
      assigned: [
        {
          technicianId: 'tech-ada',
          inspection: { scheduledAt: new Date('2026-12-02T00:00:00.000Z'), propertywareBuildingId: 'building-near', propertywareBuilding: nearby },
        },
      ],
    });
    expect((await service.list(ORG, NOW)).items[0]).toMatchObject({ suggestedDate: '2026-12-02', dayRule: 'CLUSTER' });
  });

  it('falls back to the day the work order arrived here when the hand-off gave no created date', async () => {
    const { service } = setup([row({}, {}, { created_date: null })]);
    expect((await service.list(ORG, NOW)).items[0]).toMatchObject({ created: '2026-11-30', suggestedDate: '2026-12-01' });
  });
});

describe('who it suggests', () => {
  it('carries why nobody was picked, and still says the day', async () => {
    const { service, prisma } = setup([
      row({ outcome: 'NO_FIT', technician: null, reason: 'Nobody holds Roofing at Major.' }),
      row({ outcome: 'LOW_CONFIDENCE', technician: null, confidence: 40, reason: 'The AI was 40% sure.' }),
    ]);
    const { items } = await service.list(ORG, NOW);
    expect(items.map((item) => [item.kind, item.technician, item.reason, item.suggestedDate])).toEqual([
      ['NO_FIT', null, 'Nobody holds Roofing at Major.', '2026-12-01'],
      ['LOW_CONFIDENCE', null, 'The AI was 40% sure.', '2026-12-01'],
    ]);
    // Nobody suggested: nobody's day is read.
    expect(prisma.inspectionAssignment.findMany).not.toHaveBeenCalled();
  });

  it('does not offer somebody who has since left, or whose account is gone', async () => {
    const { service } = setup([
      row({ technician: { id: 'tech-gone', displayName: 'Gone Sample', isActive: false, email: 'gone@example.test' } }),
      row({ technician: null }),
    ]);
    const { items } = await service.list(ORG, NOW);
    for (const item of items) {
      expect(item.kind).toBe('NO_FIT');
      expect(item.technician).toBeNull();
      expect(item.reason).toContain('no longer active');
    }
  });

  it('says a work order is not approved, has no estimate, or arrived with no number', async () => {
    const { service } = setup([
      row({}, { propertywareBuilding: null, workOrderImports: [{ workOrderNumber: null, payload: { work_order: {}, approval: { rule: 'sent_unapproved' } } }] }),
      row({ scope: 'HUGE' }, { propertywareBuilding: null, workOrderImports: [] }),
    ]);
    const { items } = await service.list(ORG, NOW);
    expect(items[0]).toMatchObject({ property: 'Property snapshot', workOrderNumber: null, approved: false, estimate: null });
    expect(items[1]).toMatchObject({ workOrderNumber: null, scope: null, estimate: null });
  });

  it('says whether the matcher only suggests or assigns by itself', async () => {
    const { service } = setup([]);
    delete process.env.WORK_ORDER_AUTO_ASSIGN;
    expect((await service.list(ORG, NOW)).mode).toBe('suggest');
    process.env.WORK_ORDER_AUTO_ASSIGN = 'calendar';
    expect((await service.list(ORG, NOW)).mode).toBe('calendar');
  });
});
