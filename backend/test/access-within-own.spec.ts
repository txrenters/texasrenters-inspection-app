import { UserRole } from '@texasrenters/shared';

import { AccessService } from '../src/admin/access.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';

/**
 * Nobody hands out access they do not hold themselves.
 *
 * `users:manage` let its holder give anyone any role, and `roles:manage` let
 * its holder put any permission into a role (whole-project review, finding 8,
 * 2026-12-18). Either was a way to every permission in the catalog.
 */
const organizationId = '10000000-0000-4000-8000-000000000001';

/** An office manager: may manage users and roles, and review findings. */
const manager: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000003',
  authUserId: 'auth-manager',
  organizationId,
  displayName: 'Office Manager',
  roles: [],
  permissions: ['users:manage', 'roles:manage', 'findings:review'],
  mustChangePassword: false,
  principalType: 'USER',
};
const systemAdmin: AuthenticatedUser = {
  ...manager,
  id: '10000000-0000-4000-8000-000000000002',
  roles: [UserRole.SYSTEM_ADMIN],
};

const roles = {
  reviewer: { id: 'role-reviewer', name: 'Reviewer', permissions: ['findings:review'] },
  owner: { id: 'role-owner', name: 'Owner', permissions: ['findings:review', 'ai:configure'] },
};

function target(held: Array<(typeof roles)[keyof typeof roles]>) {
  return {
    id: 'user-2',
    email: 'u2@example.com',
    displayName: 'User Two',
    isActive: true,
    createdAt: new Date(),
    memberships: [],
    roleAssignments: held.map((role) => ({ role })),
  };
}

function setUp(held: Array<(typeof roles)[keyof typeof roles]> = []) {
  const tx = {
    organizationMember: { createMany: jest.fn() },
    userRoleAssignment: { deleteMany: jest.fn(), createMany: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const prisma = {
    userProfile: { findFirst: jest.fn().mockResolvedValue(target(held)), findUnique: jest.fn() },
    userRoleAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
    role: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(Object.values(roles).filter((role) => where.id.in.includes(role.id))),
      ),
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(Object.values(roles).find((role) => role.id === where.id) ?? null),
      ),
      create: jest.fn(({ data }: { data: { name: string; permissions: string[] } }) =>
        Promise.resolve({ id: 'role-new', ...data, createdAt: new Date(),
          updatedAt: new Date(),
          _count: { assignments: 0 } }),
      ),
      update: jest.fn(({ data }: { data: { permissions?: string[] } }) =>
        Promise.resolve({
          ...roles.owner,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
          _count: { assignments: 0 },
        }),
      ),
    },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const identities = { createWebUserIdentity: jest.fn(), identityExists: jest.fn() };
  const service = new AccessService(prisma as never, identities as never, new PresenceService());
  return { service, prisma, tx, identities };
}

const beyond = { status: 403, code: 'ACCESS_BEYOND_OWN' };

describe('giving a person roles', () => {
  it('refuses a role that reaches further than the caller, and names what', async () => {
    const { service, tx } = setUp();

    await expect(
      service.setUserRoles(manager, 'user-2', { roleIds: [roles.owner.id] }),
    ).rejects.toMatchObject({ ...beyond, message: expect.stringContaining('ai:configure') });
    expect(tx.userRoleAssignment.deleteMany).not.toHaveBeenCalled();
    expect(tx.userRoleAssignment.createMany).not.toHaveBeenCalled();
  });

  it('gives a role the caller holds all of', async () => {
    const { service, tx } = setUp();

    await service.setUserRoles(manager, 'user-2', { roleIds: [roles.reviewer.id] });

    expect(tx.userRoleAssignment.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ roleId: roles.reviewer.id })],
      }),
    );
  });

  it('leaves a stronger role the person already holds, while adding another', async () => {
    const { service, tx } = setUp([roles.owner]);

    await service.setUserRoles(manager, 'user-2', {
      roleIds: [roles.owner.id, roles.reviewer.id],
    });

    expect(tx.userRoleAssignment.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({ roleId: roles.owner.id }),
          expect.objectContaining({ roleId: roles.reviewer.id }),
        ],
      }),
    );
  });

  it('does not hold a system administrator to it', async () => {
    const { service, tx } = setUp();

    await service.setUserRoles(systemAdmin, 'user-2', { roleIds: [roles.owner.id] });

    expect(tx.userRoleAssignment.createMany).toHaveBeenCalled();
  });

  it('refuses a new account made with a role beyond the caller, before anything is created', async () => {
    const { service, prisma, identities } = setUp();

    await expect(
      service.createUser(manager, {
        email: 'new@example.com',
        displayName: 'New Person',
        roleIds: [roles.owner.id],
      } as never),
    ).rejects.toMatchObject(beyond);
    expect(identities.createWebUserIdentity).not.toHaveBeenCalled();
    expect(prisma.userProfile.findUnique).not.toHaveBeenCalled();
  });
});

describe('writing a role', () => {
  it('refuses a new role holding a permission the caller lacks', async () => {
    const { service, prisma } = setUp();

    await expect(
      service.createRole(manager, {
        name: 'Everything',
        permissions: ['findings:review', 'ai:configure'],
      } as never),
    ).rejects.toMatchObject(beyond);
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  it('makes a role from the caller’s own permissions', async () => {
    const { service, prisma } = setUp();

    await service.createRole(manager, { name: 'Reviewer 2', permissions: ['findings:review'] } as never);

    expect(prisma.role.create).toHaveBeenCalled();
  });

  it('refuses adding a permission the caller lacks to a role', async () => {
    const { service, prisma } = setUp();

    await expect(
      service.updateRole(manager, roles.reviewer.id, {
        permissions: ['findings:review', 'ai:configure'],
      } as never),
    ).rejects.toMatchObject(beyond);
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  it('lets a stronger role be renamed or narrowed', async () => {
    const { service, prisma } = setUp();

    await service.updateRole(manager, roles.owner.id, { name: 'Owner (old)' } as never);
    await service.updateRole(manager, roles.owner.id, { permissions: ['ai:configure'] } as never);

    expect(prisma.role.update).toHaveBeenCalledTimes(2);
  });
});
