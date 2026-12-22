import { Reflector } from '@nestjs/core';
import { UserRole } from '@texasrenters/shared';

import { ItSwitchesController } from '../src/admin/it-switches.controller';
import { ItSwitchesService } from '../src/admin/it-switches.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * IT tools > Switches (the office, 2026-12-22: "can we have toggle button on
 * for switching on ... put it in it tools"): off until turned on, one
 * organization's own, and every turn on the audit log. Ids invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const ME = '30000000-0000-4000-8000-000000000030';

const user: AuthenticatedUser = {
  id: ME,
  authUserId: 'auth-me',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['system:manage'] as AuthenticatedUser['permissions'],
  mustChangePassword: false,
  principalType: 'USER',
};

function harness(stored: { appVisitScheduleLater: boolean } | null) {
  let row = stored;
  const itSwitches = {
    findUnique: jest.fn(async () => row),
    upsert: jest.fn(async ({ update }: { update: { appVisitScheduleLater: boolean } }) => {
      row = { ...row, ...update };
      return row;
    }),
  };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { itSwitches, auditLog };
  const prisma = { itSwitches, $transaction: jest.fn(async (work: (db: typeof tx) => Promise<void>) => work(tx)) };
  return { service: new ItSwitchesService(prisma as never), itSwitches, auditLog };
}

describe('IT tools switches', () => {
  it('reads every switch as off for an organization that has turned none', async () => {
    const { service, itSwitches } = harness(null);
    await expect(service.read(user)).resolves.toEqual({ appVisitScheduleLater: false });
    expect(itSwitches.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: ORG } }));
  });

  it('turns a switch on for the organization and writes who did it', async () => {
    const { service, itSwitches, auditLog } = harness(null);
    await expect(service.set(user, 'appVisitScheduleLater', true)).resolves.toEqual({ appVisitScheduleLater: true });
    expect(itSwitches.upsert).toHaveBeenCalledWith({
      where: { organizationId: ORG },
      create: { organizationId: ORG, appVisitScheduleLater: true },
      update: { appVisitScheduleLater: true },
    });
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: ORG,
        actorUserId: ME,
        action: 'IT_SWITCH_CHANGED',
        entityType: 'ItSwitches',
        metadata: { switch: 'appVisitScheduleLater', from: false, to: true },
      }),
    });
  });

  it('turns it off again', async () => {
    const { service, auditLog } = harness({ appVisitScheduleLater: true });
    await expect(service.set(user, 'appVisitScheduleLater', false)).resolves.toEqual({ appVisitScheduleLater: false });
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: { switch: 'appVisitScheduleLater', from: true, to: false } }),
    });
  });

  it('writes nothing for a turn that changes nothing', async () => {
    const { service, itSwitches, auditLog } = harness({ appVisitScheduleLater: true });
    await service.set(user, 'appVisitScheduleLater', true);
    expect(itSwitches.upsert).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a switch it does not have, so no other column can be written by name', async () => {
    const { service, itSwitches } = harness(null);
    await expect(service.set(user, 'organizationId', true)).rejects.toMatchObject({ code: 'IT_SWITCH_UNKNOWN' });
    expect(itSwitches.upsert).not.toHaveBeenCalled();
  });
});

/** The guards the routes really carry, run as `client-errors-access.spec.ts` runs them. */
describe('who may read and turn the switches', () => {
  const allowed = (handler: 'read' | 'set', permissions: string[]) => {
    const method = ItSwitchesController.prototype[handler];
    const guards = (Reflect.getMetadata('__guards__', method) ?? Reflect.getMetadata('__guards__', ItSwitchesController)) as (new (
      reflector: Reflector,
    ) => { canActivate(context: never): boolean })[];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user, permissions } }) }),
      getHandler: () => method,
      getClass: () => ItSwitchesController,
    } as never;
    return guards.filter((guard) => guard.name !== 'ApiAuthGuard').every((guard) => new guard(new Reflector()).canActivate(context));
  };

  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata('__guards__', ItSwitchesController) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('lets somebody who reads the Schedule read them, and not turn one', () => {
    expect(allowed('read', ['inspections:read'])).toBe(true);
    expect(() => allowed('set', ['inspections:read', 'inspections:manage'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
  });

  it('lets system:manage turn one', () => {
    expect(allowed('set', ['system:manage'])).toBe(true);
  });
});
