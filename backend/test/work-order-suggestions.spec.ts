import { SUGGESTIONS_LISTED, WorkOrderSuggestionsService } from '../src/work-orders/work-order-suggestions.service';

/**
 * The Schedule's "AI suggestions" card (2026-12-01): the matcher's stored
 * readings for work orders nobody is on yet. What matters is what it never
 * does -- ask an AI, assign anybody, or read another organization's -- and
 * that a suggestion nobody could act on is not offered as one.
 */

const ORG = '10000000-0000-4000-8000-000000000001';

const row = (over: Record<string, unknown> = {}) => ({
  inspectionId: '20000000-0000-4000-8000-000000000001',
  outcome: 'SUGGESTED',
  reason: 'Ada Example holds Plumbing at Major and is 4 miles away.',
  summary: 'The kitchen tap drips.',
  confidence: 88,
  scope: 'MINOR',
  technician: { id: 'tech-ada', displayName: 'Ada Example', isActive: true },
  inspection: {
    scheduledAt: new Date('2026-12-02T00:00:00.000Z'),
    propertywareBuildingId: 'building-1',
    propertywareBuilding: { name: 'Sample House', addressLine1: '12 Sample St' },
    workOrderImports: [
      { workOrderNumber: 9001, payload: { work_order: { approved_date: '2026-11-30', cost_estimate: 120 }, approval: null } },
    ],
  },
  ...over,
});

function setup(rows: unknown[]) {
  const prisma: Record<string, any> = {
    workOrderTriage: { findMany: jest.fn().mockResolvedValue(rows), update: jest.fn(), create: jest.fn() },
    inspectionAssignment: { create: jest.fn(), updateMany: jest.fn() },
    inspection: { update: jest.fn() },
  };
  return { prisma, service: new WorkOrderSuggestionsService(prisma as never) };
}

const saved = process.env.WORK_ORDER_AUTO_ASSIGN;
afterEach(() => {
  if (saved === undefined) delete process.env.WORK_ORDER_AUTO_ASSIGN;
  else process.env.WORK_ORDER_AUTO_ASSIGN = saved;
});

describe("the matcher's suggestions for work orders still waiting", () => {
  it('reads this organization only: work still to happen that nobody is on, the soonest first', async () => {
    const { service, prisma } = setup([]);
    await service.list(ORG);
    const query = prisma.workOrderTriage.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      organizationId: ORG,
      outcome: { in: ['SUGGESTED', 'NO_FIT', 'LOW_CONFIDENCE'] },
      inspection: { organizationId: ORG, status: 'SCHEDULED', assignments: { none: { isCurrent: true } } },
    });
    expect(query.orderBy[0]).toEqual({ inspection: { scheduledAt: 'asc' } });
    expect(query.take).toBe(SUGGESTIONS_LISTED + 1);
  });

  it('says who would be sent and why, with the work order as the office knows it', async () => {
    const { service } = setup([row()]);
    const { items, more } = await service.list(ORG);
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
      },
    ]);
  });

  it('only reads: no reading is made or changed, and nobody is assigned', async () => {
    const { service, prisma } = setup([row(), row({ outcome: 'NO_FIT', technician: null })]);
    await service.list(ORG);
    await service.list(ORG);
    expect(prisma.workOrderTriage.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.workOrderTriage.update).not.toHaveBeenCalled();
    expect(prisma.workOrderTriage.create).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.updateMany).not.toHaveBeenCalled();
    expect(prisma.inspection.update).not.toHaveBeenCalled();
  });

  it('carries why nobody was picked', async () => {
    const { service } = setup([
      row({ outcome: 'NO_FIT', technician: null, reason: 'Nobody holds Roofing at Major.' }),
      row({ outcome: 'LOW_CONFIDENCE', technician: null, confidence: 40, reason: 'The AI was 40% sure.' }),
    ]);
    const { items } = await service.list(ORG);
    expect(items.map((item) => [item.kind, item.technician, item.reason])).toEqual([
      ['NO_FIT', null, 'Nobody holds Roofing at Major.'],
      ['LOW_CONFIDENCE', null, 'The AI was 40% sure.'],
    ]);
  });

  it('does not offer somebody who has since left, or whose account is gone', async () => {
    const { service } = setup([
      row({ technician: { id: 'tech-gone', displayName: 'Gone Sample', isActive: false } }),
      row({ technician: null }),
    ]);
    const { items } = await service.list(ORG);
    for (const item of items) {
      expect(item.kind).toBe('NO_FIT');
      expect(item.technician).toBeNull();
      expect(item.reason).toContain('no longer active');
    }
  });

  it('says a work order is not approved, has no estimate, or arrived with no number', async () => {
    const { service } = setup([
      row({
        inspection: {
          scheduledAt: new Date('2026-12-02T00:00:00.000Z'),
          propertywareBuilding: null,
          workOrderImports: [{ workOrderNumber: null, payload: { work_order: {}, approval: { rule: 'sent_unapproved' } } }],
        },
      }),
      row({ scope: 'HUGE', inspection: { scheduledAt: new Date('2026-12-03T00:00:00.000Z'), propertywareBuilding: null, workOrderImports: [] } }),
    ]);
    const { items } = await service.list(ORG);
    expect(items[0]).toMatchObject({ property: 'Property snapshot', workOrderNumber: null, approved: false, estimate: null });
    expect(items[1]).toMatchObject({ workOrderNumber: null, scope: null, estimate: null });
  });

  it('lists fifty and says there are more', async () => {
    const { service } = setup(Array.from({ length: SUGGESTIONS_LISTED + 1 }, (_, index) => row({ inspectionId: `i-${index}` })));
    const { items, more } = await service.list(ORG);
    expect(items).toHaveLength(SUGGESTIONS_LISTED);
    expect(more).toBe(true);
  });

  it('says whether the matcher only suggests or assigns by itself', async () => {
    const { service } = setup([]);
    delete process.env.WORK_ORDER_AUTO_ASSIGN;
    expect((await service.list(ORG)).mode).toBe('suggest');
    process.env.WORK_ORDER_AUTO_ASSIGN = 'calendar';
    expect((await service.list(ORG)).mode).toBe('calendar');
  });
});
