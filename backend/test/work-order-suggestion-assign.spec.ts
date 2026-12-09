import { UserRole } from '@texasrenters/shared';

import { AdminService } from '../src/admin/admin.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';
import { WorkOrderSuggestionAssignService } from '../src/work-orders/work-order-suggestion-assign.service';

/**
 * Assign on a suggestion's card in the Schedule's Unscheduled panel (the
 * office, 2026-12-10: "what if we put the automated assign technician here
 * ... do it, but do not send the assigned to the jobber first"). A person
 * presses it; who and which day are the stored suggestion's; nothing goes to
 * Jobber. Everything invented.
 */

const user: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000002',
  authUserId: 'auth-admin',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Office',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:assign'],
  mustChangePassword: false,
  principalType: 'USER',
};
const WORK_ORDER = '20000000-0000-4000-8000-000000000001';

const suggestion = (over: Record<string, unknown> = {}) => ({
  inspectionId: WORK_ORDER,
  workOrderNumber: 9001,
  kind: 'SUGGESTED',
  technician: { id: 'tech-ada', name: 'Ada Example' },
  approved: true,
  confidence: 88,
  dayRule: 'CLUSTER',
  emergency: false,
  suggestedDate: '2026-12-11',
  ...over,
});

describe('acting on a suggestion', () => {
  const setup = (items: unknown[]) => {
    const suggestions = { list: jest.fn().mockResolvedValue({ mode: 'suggest', items, more: false }) };
    const admin = { assignSuggestedWorkOrder: jest.fn().mockResolvedValue({ id: 'assignment-1' }) };
    return { admin, suggestions, service: new WorkOrderSuggestionAssignService(suggestions as never, admin as never) };
  };

  it('assigns who and the day the stored suggestion names, and says nothing went to Jobber', async () => {
    const { admin, suggestions, service } = setup([suggestion()]);

    await expect(service.accept(user, WORK_ORDER)).resolves.toEqual({
      inspectionId: WORK_ORDER,
      technician: { id: 'tech-ada', name: 'Ada Example' },
      date: '2026-12-11',
      sentToJobber: false,
    });

    expect(suggestions.list).toHaveBeenCalledWith(user.organizationId);
    expect(admin.assignSuggestedWorkOrder).toHaveBeenCalledWith(user, WORK_ORDER, 'tech-ada', '2026-12-11', {
      workOrderNumber: 9001,
      confidence: 88,
      dayRule: 'CLUSTER',
      emergency: false,
    });
  });

  it.each([
    ['one with no suggestion still waiting', [], 'WORK_ORDER_SUGGESTION_GONE'],
    ['one nobody was picked for', [suggestion({ kind: 'NO_FIT', technician: null })], 'WORK_ORDER_SUGGESTION_HAS_NOBODY'],
    ['one the matcher was not sure of', [suggestion({ kind: 'LOW_CONFIDENCE' })], 'WORK_ORDER_SUGGESTION_HAS_NOBODY'],
    // Approving the cost is not this button's to do.
    ['one not approved yet', [suggestion({ approved: false })], 'WORK_ORDER_NOT_APPROVED'],
  ])('refuses %s, and assigns nobody', async (_name, items, code) => {
    const { admin, service } = setup(items);

    await expect(service.accept(user, WORK_ORDER)).rejects.toMatchObject({ code });
    expect(admin.assignSuggestedWorkOrder).not.toHaveBeenCalled();
  });
});

describe('the assignment it makes', () => {
  const setup = (inspection: unknown = { status: 'SCHEDULED', source: 'WORK_ORDER', scheduledAt: new Date('2026-12-01T00:00:00.000Z') }) => {
    const tx = {
      inspection: { findFirst: jest.fn().mockResolvedValue(inspection), update: jest.fn().mockResolvedValue({}) },
      inspectionAssignment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'assignment-1', technician: { id: 'tech-ada' } }),
      },
      userProfile: { findFirst: jest.fn().mockResolvedValue({ id: 'tech-ada' }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      jobberOutboundTask: { create: jest.fn(), upsert: jest.fn(), findFirst: jest.fn() },
    };
    const prisma = { ...tx, $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)) };
    const service = new AdminService(prisma as never, new PresenceService());
    const assign = () => service.assignSuggestedWorkOrder(user, WORK_ORDER, 'tech-ada', '2026-12-11', { confidence: 88 });
    return { assign, tx };
  };

  it('puts the technician on it and the work order on the day, in the name of whoever pressed it', async () => {
    const { assign, tx } = setup();

    await assign();

    expect(tx.inspection.findFirst.mock.calls[0][0].where).toEqual({ id: WORK_ORDER, organizationId: user.organizationId });
    expect(tx.inspectionAssignment.create.mock.calls[0][0].data).toMatchObject({
      inspectionId: WORK_ORDER,
      technicianId: 'tech-ada',
      assignedById: user.id,
      reason: 'Assigned from the AI suggestion',
    });
    expect(tx.inspection.update).toHaveBeenCalledWith({
      where: { id: WORK_ORDER },
      data: { scheduledAt: new Date('2026-12-11T00:00:00.000Z') },
    });
  });

  it('leaves an audit row saying what was acted on, and that Jobber was not told', async () => {
    const { assign, tx } = setup();

    await assign();

    expect(tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
      organizationId: user.organizationId,
      actorUserId: user.id,
      action: 'WORK_ORDER_SUGGESTION_ASSIGNED',
      entityId: WORK_ORDER,
      metadata: {
        assignmentId: 'assignment-1',
        technicianId: 'tech-ada',
        scheduledOn: '2026-12-11',
        previousScheduledOn: '2026-12-01',
        sentToJobber: false,
        confidence: 88,
      },
    });
  });

  it('queues nothing for Jobber', async () => {
    const { assign, tx } = setup();

    await assign();

    for (const call of Object.values(tx.jobberOutboundTask)) expect(call).not.toHaveBeenCalled();
  });

  it('keeps whoever is already on it, and changes nothing', async () => {
    const { assign, tx } = setup();
    tx.inspectionAssignment.findFirst.mockResolvedValue({ id: 'held' });

    await expect(assign()).rejects.toMatchObject({ code: 'INSPECTION_ALREADY_ASSIGNED' });
    expect(tx.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(tx.inspection.update).not.toHaveBeenCalled();
  });

  it.each([
    ['one no longer scheduled', { status: 'CANCELLED', source: 'WORK_ORDER', scheduledAt: new Date('2026-12-01T00:00:00.000Z') }, 'WORK_ORDER_NOT_WAITING'],
    ['an inspection, which is not a work order', { status: 'SCHEDULED', source: 'JOBBER', scheduledAt: new Date('2026-12-01T00:00:00.000Z') }, 'WORK_ORDER_NOT_WAITING'],
    ["another organization's, which it cannot see", null, 'INSPECTION_NOT_FOUND'],
  ])('refuses %s', async (_name, inspection, code) => {
    const { assign, tx } = setup(inspection);

    await expect(assign()).rejects.toMatchObject({ code });
    expect(tx.inspectionAssignment.create).not.toHaveBeenCalled();
  });
});
