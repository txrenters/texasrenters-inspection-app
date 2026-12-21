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
    // Acting on a suggestion reads nothing of its own: the suggestion is the reading.
    return { admin, suggestions, service: new WorkOrderSuggestionAssignService(suggestions as never, admin as never, {} as never) };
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

/** The office, 2026-12-16: "can we make it like able to drag? in ai suggestion and unscheduled section?". */
describe("a card dragged onto a technician's day", () => {
  const NOW = new Date('2026-12-16T18:00:00.000Z');
  const TECH = '30000000-0000-4000-8000-000000000001';
  const setup = (handoff: unknown = { workOrderNumber: 9001, payload: { work_order: {}, approval: { rule: 'under_threshold' } } }) => {
    const prisma = { workOrderImport: { findFirst: jest.fn().mockResolvedValue(handoff) } };
    const admin = {
      assignSuggestedWorkOrder: jest.fn().mockResolvedValue({ id: 'assignment-1', technician: { id: TECH, displayName: 'Ada Example' } }),
    };
    const suggestions = { list: jest.fn() };
    return { admin, prisma, suggestions, service: new WorkOrderSuggestionAssignService(suggestions as never, admin as never, prisma as never) };
  };

  it('puts on it the technician and the day it was dropped on, as a drag, and says nothing went to Jobber where nothing was queued', async () => {
    const { admin, prisma, suggestions, service } = setup();

    await expect(service.place(user, WORK_ORDER, TECH, '2026-12-17', NOW)).resolves.toEqual({
      inspectionId: WORK_ORDER,
      technician: { id: TECH, name: 'Ada Example' },
      date: '2026-12-17',
      sentToJobber: false,
    });

    // Its own organization's hand-off, and nothing else read: the suggestions are not listed for a drop.
    expect(prisma.workOrderImport.findFirst.mock.calls[0][0].where).toMatchObject({
      organizationId: user.organizationId,
      inspectionId: WORK_ORDER,
    });
    expect(suggestions.list).not.toHaveBeenCalled();
    expect(admin.assignSuggestedWorkOrder).toHaveBeenCalledWith(
      user,
      WORK_ORDER,
      TECH,
      '2026-12-17',
      { workOrderNumber: 9001, placedBy: 'DRAG', approvedWhenPlaced: true },
      { action: 'WORK_ORDER_PLACED_ON_SCHEDULE', reason: 'Dragged onto the Schedule' },
    );
  });

  it('takes today', async () => {
    const { admin, service } = setup();

    await service.place(user, WORK_ORDER, TECH, '2026-12-16', NOW);

    expect(admin.assignSuggestedWorkOrder).toHaveBeenCalled();
  });

  it('refuses a day already past, and reads nothing', async () => {
    const { admin, prisma, service } = setup();

    await expect(service.place(user, WORK_ORDER, TECH, '2026-12-15', NOW)).rejects.toMatchObject({ code: 'SCHEDULED_DAY_PAST' });
    expect(prisma.workOrderImport.findFirst).not.toHaveBeenCalled();
    expect(admin.assignSuggestedWorkOrder).not.toHaveBeenCalled();
  });

  // The office, 2026-12-16: "doesnt matter if approve or not". A person's drag places it; it approves nothing.
  it('places one the maintenance app sent unapproved too, and the audit row says it was not approved', async () => {
    const { admin, service } = setup({ workOrderNumber: 9001, payload: { work_order: {}, approval: { rule: 'sent_unapproved' } } });

    await expect(service.place(user, WORK_ORDER, TECH, '2026-12-17', NOW)).resolves.toMatchObject({ sentToJobber: false });
    expect(admin.assignSuggestedWorkOrder.mock.calls[0][4]).toEqual({ workOrderNumber: 9001, placedBy: 'DRAG', approvedWhenPlaced: false });
  });
});

// The office, 2026-12-18: "just sync to jobber ... everything we do in inspection app it should also go to jobber".
describe('what an assignment owes Jobber', () => {
  const LIVE = {
    JOBBER_CLIENT_ID: 'client-id',
    JOBBER_CLIENT_SECRET: 'client-secret',
    JOBBER_API_VERSION: '2025-01-20',
    JOBBER_OAUTH_REDIRECT_URI: 'https://backend.example.com/api/v1/integrations/jobber/oauth/callback',
    JOBBER_SYNC_ENABLED: 'true',
    JOBBER_BOOKING_ENABLED: 'true',
    JOBBER_SCHEDULE_EDITS: 'live',
  };
  const live = async <T>(run: () => Promise<T>): Promise<T> => {
    const previous = { ...process.env };
    Object.assign(process.env, LIVE);
    try {
      return await run();
    } finally {
      process.env = previous;
    }
  };
  const setup = (jobberJobId: string | null) => {
    const order = { status: 'SCHEDULED', source: 'WORK_ORDER', scheduledAt: new Date('2026-12-01T00:00:00.000Z'), jobberJobId, jobberVisitId: null };
    const tx = {
      inspection: { findFirst: jest.fn().mockResolvedValue(order), update: jest.fn().mockResolvedValue({}) },
      inspectionAssignment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'assignment-1', technician: { id: 'tech-ada' } }),
      },
      userProfile: { findFirst: jest.fn().mockResolvedValue({ id: 'tech-ada' }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      jobberOutboundTask: { upsert: jest.fn().mockResolvedValue({ id: 'task-1' }) },
    };
    const prisma = { ...tx, $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)) };
    const service = new AdminService(prisma as never, new PresenceService());
    return { tx, assign: () => live(() => service.assignSuggestedWorkOrder(user, WORK_ORDER, 'tech-ada', '2026-12-11', { confidence: 88 })) };
  };

  it('queues its Jobber job’s visit in the same transaction, once, and says it was sent', async () => {
    const { assign, tx } = setup('job-1');

    await expect(assign()).resolves.toMatchObject({ id: 'assignment-1', sentToJobber: true });

    expect(tx.jobberOutboundTask.upsert).toHaveBeenCalledTimes(1);
    expect(tx.jobberOutboundTask.upsert.mock.calls[0][0].create).toMatchObject({
      organizationId: user.organizationId,
      inspectionId: WORK_ORDER,
      kind: 'WORK_ORDER_VISIT',
      jobberJobId: 'job-1',
      createdById: user.id,
    });
    expect(tx.auditLog.create.mock.calls[0][0].data.metadata).toMatchObject({ sentToJobber: true, scheduledOn: '2026-12-11' });
  });

  // The office, 2026-12-21, of work order 45050: "why this one not on jobber?" It queued nothing.
  it('queues a work order with no Jobber job too: its job is made in Jobber as it is sent', async () => {
    const { assign, tx } = setup(null);

    await expect(assign()).resolves.toMatchObject({ sentToJobber: true });
    expect(tx.jobberOutboundTask.upsert.mock.calls[0][0].create).toMatchObject({ kind: 'WORK_ORDER_VISIT', jobberJobId: null });
    expect(tx.auditLog.create.mock.calls[0][0].data.metadata).toMatchObject({ sentToJobber: true });
  });

  it('passes what the assignment said about Jobber on to the card that was dragged', async () => {
    const admin = {
      assignSuggestedWorkOrder: jest.fn().mockResolvedValue({ id: 'assignment-1', technician: { id: 'tech-ada', displayName: 'Ada Example' }, sentToJobber: true }),
      sendWorkOrderToJobber: jest.fn().mockResolvedValue({ inspectionId: WORK_ORDER, queued: true }),
    };
    const prisma = { workOrderImport: { findFirst: jest.fn().mockResolvedValue(null) } };
    const service = new WorkOrderSuggestionAssignService({ list: jest.fn() } as never, admin as never, prisma as never);

    await expect(service.place(user, WORK_ORDER, 'tech-ada', '2026-12-17', new Date('2026-12-16T18:00:00.000Z'))).resolves.toMatchObject({ sentToJobber: true });
    await expect(service.sendToJobber(user, WORK_ORDER)).resolves.toEqual({ inspectionId: WORK_ORDER, queued: true });
    expect(admin.sendWorkOrderToJobber).toHaveBeenCalledWith(user, WORK_ORDER);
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
    return { assign, service, tx };
  };

  it("says so when it was dragged there instead: the reason and the audit row are the drag's", async () => {
    const { service, tx } = setup();

    await service.assignSuggestedWorkOrder(
      user,
      WORK_ORDER,
      'tech-ada',
      '2026-12-11',
      { placedBy: 'DRAG' },
      { action: 'WORK_ORDER_PLACED_ON_SCHEDULE', reason: 'Dragged onto the Schedule' },
    );

    expect(tx.inspectionAssignment.create.mock.calls[0][0].data).toMatchObject({ assignedById: user.id, reason: 'Dragged onto the Schedule' });
    expect(tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: user.id,
      action: 'WORK_ORDER_PLACED_ON_SCHEDULE',
      metadata: { technicianId: 'tech-ada', scheduledOn: '2026-12-11', sentToJobber: false, placedBy: 'DRAG' },
    });
    for (const call of Object.values(tx.jobberOutboundTask)) expect(call).not.toHaveBeenCalled();
    // Whoever it is dropped on must be an active technician of this organization.
    expect(tx.userProfile.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'tech-ada',
      isActive: true,
      memberships: { some: { organizationId: user.organizationId } },
    });
  });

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

  it('leaves an audit row saying what was acted on, and that Jobber was not told where sending is switched off', async () => {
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
