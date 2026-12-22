import { UserRole } from '@texasrenters/shared';

import { VisitScheduleLaterService } from '../src/admin/visit-schedule-later.service';
import type { AuthenticatedUser } from '../src/common/auth';

/**
 * Jobber's "Schedule later" on a visit only this app has (the office,
 * 2026-12-22: "when i click unscheduled later, it should not take off the
 * assign technician"): a mark on the visit and nothing else -- nobody is
 * taken off it -- never for a visit Jobber has, and on the audit log.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const VISIT = '30000000-0000-4000-8000-000000000010';

const user: AuthenticatedUser = {
  id: '30000000-0000-4000-8000-000000000030',
  authUserId: 'auth-me',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'] as AuthenticatedUser['permissions'],
  mustChangePassword: false,
  principalType: 'USER',
};

function harness({ jobberVisitId = null as string | null, found = true, later = false } = {}) {
  let held: { scheduleLater: boolean } | null = later ? { scheduleLater: true } : null;
  const inspection = { findFirst: jest.fn(async () => (found ? { id: VISIT, jobberVisitId } : null)), update: jest.fn() };
  const visitExtras = {
    findFirst: jest.fn(async () => held),
    upsert: jest.fn(async ({ update }: { update: { scheduleLater: boolean } }) => {
      held = update;
      return held;
    }),
  };
  const inspectionAssignment = { updateMany: jest.fn(), create: jest.fn() };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { inspection, visitExtras, inspectionAssignment, auditLog };
  const prisma = { ...tx, $transaction: jest.fn(async (run: (db: unknown) => unknown) => run(tx)) };
  return { service: new VisitScheduleLaterService(prisma as never), ...tx };
}

describe('scheduling a visit later', () => {
  it('is off until it is set', async () => {
    expect(await harness().service.read(user, VISIT)).toEqual({ later: false });
  });

  it('marks the visit and touches nothing else: nobody is taken off it, and its day is left as it is', async () => {
    const { service, visitExtras, inspection, inspectionAssignment, auditLog } = harness();
    expect(await service.save(user, VISIT, { later: true })).toEqual({ later: true });
    expect(visitExtras.upsert).toHaveBeenCalledWith({
      where: { inspectionId: VISIT },
      create: { inspectionId: VISIT, organizationId: ORG, scheduleLater: true },
      update: { scheduleLater: true },
    });
    expect(inspection.update).not.toHaveBeenCalled();
    expect(inspectionAssignment.updateMany).not.toHaveBeenCalled();
    expect(inspectionAssignment.create).not.toHaveBeenCalled();
    expect(auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'VISIT_SCHEDULE_LATER_CHANGED', metadata: { from: false, to: true } });
    expect(await service.read(user, VISIT)).toEqual({ later: true });
  });

  it('puts it back on its day, and writes nothing when nothing changes', async () => {
    const { service, visitExtras, auditLog } = harness({ later: true });
    await service.save(user, VISIT, { later: true });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
    expect(await service.save(user, VISIT, { later: false })).toEqual({ later: false });
    expect(auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a visit Jobber has, a body that does not say, and a visit of nobody’s', async () => {
    await expect(harness({ jobberVisitId: 'v-1' }).service.save(user, VISIT, { later: true })).rejects.toMatchObject({
      code: 'VISIT_SCHEDULE_LATER_JOBBER_VISIT',
    });
    // Taking off what was never on is nothing, even there: a booking clears it without asking whose the visit is.
    expect(await harness({ jobberVisitId: 'v-1' }).service.save(user, VISIT, { later: false })).toEqual({ later: false });
    await expect(harness().service.save(user, VISIT, {})).rejects.toMatchObject({ code: 'VISIT_SCHEDULE_LATER_INVALID' });
    await expect(harness({ found: false }).service.read(user, VISIT)).rejects.toMatchObject({ code: 'INSPECTION_NOT_FOUND' });
  });
});
