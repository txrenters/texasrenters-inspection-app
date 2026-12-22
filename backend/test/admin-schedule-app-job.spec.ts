import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { AdminService } from '../src/admin/admin.service';
import { PresenceService } from '../src/realtime/presence.service';
import { ZERO_EVIDENCE } from './support/prisma-evidence';

/**
 * The Schedule's small window with "Send to Jobber" off: a maintenance job
 * kept in this app, with nothing asked of Jobber. People, addresses and ids
 * invented.
 */

const user: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000003',
  authUserId: 'auth-coordinator',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Coordinator',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
};

const property = {
  id: '20000000-0000-4000-8000-000000000001',
  organizationId: user.organizationId,
  externalId: 'pw-building-1',
  name: 'Sample House',
  addressLine1: '100 Main Street',
  addressLine2: null,
  city: 'Houston',
  state: 'TX',
  postalCode: '77001',
  portfolio: { id: 'portfolio-1', name: 'Active Portfolio', isActive: true },
  isActive: true,
};

function build() {
  const tx = {
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue(property) },
    propertywareUnit: { findFirst: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    propertywareLease: { findFirst: jest.fn() },
    propertyArea: { findMany: jest.fn().mockResolvedValue([]) },
    areaChecklistItem: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    inspection: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'repair-1' }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    jobberConnection: { findUnique: jest.fn() },
    jobberOutboundTask: { create: jest.fn() },
    checklist: { findMany: jest.fn().mockResolvedValue([]) },
    visitExtras: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    ...ZERO_EVIDENCE,
    inspection: { findFirst: jest.fn().mockResolvedValue({ id: 'repair-1', assignments: [] }) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  return { service: new AdminService(prisma as never, new PresenceService()), tx };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  requestKey: '40000000-0000-4000-8000-000000000001',
  propertywareBuildingId: property.id,
  title: 'Fix the back gate latch',
  instructions: 'Gate sticks. Bring the long screws.',
  date: '2026-12-16',
  ...overrides,
});

describe('a job from the Schedule window, kept in this app', () => {
  // The office, 2026-12-22, of Jobber's "Automatically attach to new jobs": "can we have this feature in our app?"
  it('puts the checklists marked Auto attach on it as it is made, and writes no row when there are none', async () => {
    const none = build();
    await none.service.createScheduleJob(user, body());
    expect(none.tx.checklist.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: user.organizationId, autoAttachJobs: true } }),
    );
    expect(none.tx.visitExtras.create).not.toHaveBeenCalled();

    const some = build();
    some.tx.checklist.findMany.mockResolvedValue([{ id: 'checklist-1' }, { id: 'checklist-2' }]);
    await some.service.createScheduleJob(user, body());
    expect(some.tx.visitExtras.create).toHaveBeenCalledWith({
      data: { inspectionId: 'repair-1', organizationId: user.organizationId, checklists: ['checklist-1', 'checklist-2'] },
    });
  });

  it('makes a maintenance job with the title and instructions typed, on the day, Anytime', async () => {
    const { service, tx } = build();
    await expect(service.createScheduleJob(user, body())).resolves.toEqual({ inspectionId: 'repair-1' });

    const written = tx.inspection.create.mock.calls[0][0].data;
    expect(written).toMatchObject({
      inspectionType: 'MAINTENANCE',
      source: 'MANUAL',
      jobberVisitTitle: 'Fix the back gate latch',
      jobberVisitDetails: 'Gate sticks. Bring the long screws.',
      scheduledStartAt: null,
      scheduledEndAt: null,
      allowTechnicianAreaCapture: true,
      createdById: user.id,
    });
    expect(written.scheduledAt.toISOString().slice(0, 10)).toBe('2026-12-16');
    expect(written.jobberVisitId).toBeUndefined();
  });

  it('asks nothing of Jobber and queues nothing for it', async () => {
    const { service, tx } = build();
    await service.createScheduleJob(user, body());
    expect(tx.jobberConnection.findUnique).not.toHaveBeenCalled();
    expect(tx.jobberOutboundTask.create).not.toHaveBeenCalled();
  });

  it('keeps a start time as the Texas clock, and the length as when it ends', async () => {
    const { service, tx } = build();
    await service.createScheduleJob(user, body({ startTime: '09:30', durationHours: 1.5 }));
    const written = tx.inspection.create.mock.calls[0][0].data;
    // Central Standard Time in December: six hours behind UTC.
    expect(written.scheduledStartAt.toISOString()).toBe('2026-12-16T15:30:00.000Z');
    expect(written.scheduledEndAt.toISOString()).toBe('2026-12-16T17:00:00.000Z');
  });

  it('needs only the property: no title and no instructions are left empty, not invented', async () => {
    const { service, tx } = build();
    await service.createScheduleJob(user, body({ title: '  ', instructions: '' }));
    const written = tx.inspection.create.mock.calls[0][0].data;
    expect(written.jobberVisitTitle).toBeNull();
    expect(written.jobberVisitDetails).toBeNull();
  });

  it('refuses a body without a property, and makes nothing', async () => {
    const { service, tx } = build();
    await expect(service.createScheduleJob(user, body({ propertywareBuildingId: 'nowhere' }))).rejects.toMatchObject({
      status: 400,
      code: 'SCHEDULE_APP_JOB_INVALID',
    });
    expect(tx.inspection.create).not.toHaveBeenCalled();
  });
});
