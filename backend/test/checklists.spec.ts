import { Reflector } from '@nestjs/core';
import { UserRole } from '@texasrenters/shared';

import { ChecklistsController } from '../src/admin/checklists.controller';
import { ChecklistsService } from '../src/admin/checklists.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * The office's own checklists (the office, 2026-12-22, with Jobber's Settings
 * > Checklists on screen: "can we have this feature in our app?"): made,
 * changed and deleted by the organization that owns them, validated going in,
 * and each change on the audit log. Ids and wording invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const ME = '30000000-0000-4000-8000-000000000030';
const ID = '30000000-0000-4000-8000-000000000040';
const AT = new Date('2026-12-22T15:00:00.000Z');

const user: AuthenticatedUser = {
  id: ME,
  authUserId: 'auth-me',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'] as AuthenticatedUser['permissions'],
  mustChangePassword: false,
  principalType: 'USER',
};

const section = (label: string) => ({ kind: 'SECTION', label, options: [], required: false });
const input = (over: Record<string, unknown> = {}) => ({
  name: 'Maintenance',
  autoAttachJobs: true,
  items: [
    section('Job#1:'),
    { kind: 'DROPDOWN', label: 'Description:', options: ['Repaired existing faucet', 'Needs a plumber'], required: false },
    { kind: 'SHORT_ANSWER', label: 'Time Spent:', options: [], required: false },
  ],
  ...over,
});

function harness({ existing = null as ReturnType<typeof input> | null, count = 0, createFails = null as unknown } = {}) {
  const stored = existing ? { id: ID, ...existing, updatedAt: AT } : null;
  const checklist = {
    findMany: jest.fn(async () => (stored ? [stored] : [])),
    findFirst: jest.fn(async () => stored),
    count: jest.fn(async () => count),
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      if (createFails) throw createFails;
      return { id: ID, name: data.name, autoAttachJobs: data.autoAttachJobs, items: data.items, updatedAt: AT };
    }),
    update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: ID, ...data, updatedAt: AT })),
    delete: jest.fn().mockResolvedValue({}),
  };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { checklist, auditLog };
  const prisma = { ...tx, $transaction: jest.fn(async (work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  return { service: new ChecklistsService(prisma as never), checklist, auditLog };
}

describe('the office’s checklists', () => {
  it('lists the organization’s own, by name', async () => {
    const { service, checklist } = harness({ existing: input() });
    await expect(service.list(user)).resolves.toEqual([{ id: ID, ...input(), updatedAt: AT.toISOString() }]);
    expect(checklist.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: ORG }, orderBy: { name: 'asc' } }));
  });

  it('makes one for the organization, with its sections and questions, and writes who did', async () => {
    const { service, checklist, auditLog } = harness();
    await expect(service.create(user, input({ name: '  Maintenance  ' }))).resolves.toMatchObject({ id: ID, name: 'Maintenance', autoAttachJobs: true });
    expect(checklist.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { organizationId: ORG, name: 'Maintenance', autoAttachJobs: true, items: input().items } }),
    );
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organizationId: ORG, actorUserId: ME, action: 'CHECKLIST_CREATED', entityType: 'Checklist', entityId: ID }),
    });
  });

  it('says a name is taken, where the database refuses a second of it', async () => {
    const { Prisma } = jest.requireActual('@prisma/client');
    const taken = new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
    const { service } = harness({ createFails: taken });
    await expect(service.create(user, input())).rejects.toMatchObject({ status: 409, code: 'CHECKLIST_NAME_TAKEN' });
  });

  it('makes no more than an account holds', async () => {
    const { service, checklist } = harness({ count: 100 });
    await expect(service.create(user, input())).rejects.toMatchObject({ status: 409, code: 'CHECKLIST_LIMIT' });
    expect(checklist.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no name', input({ name: ' ' })],
    ['a question with no words', input({ items: [{ kind: 'CHECKBOX', label: '', options: [], required: false }] })],
    ['a dropdown with no choices', input({ items: [{ kind: 'DROPDOWN', label: 'Pick', options: [], required: false }] })],
    ['choices on a question that is not a dropdown', input({ items: [{ kind: 'NUMBER', label: 'Hours', options: ['1'], required: false }] })],
    ['a kind of question there is not', input({ items: [{ kind: 'VIDEO', label: 'Film it', options: [], required: false }] })],
    ['more lines than a checklist holds', input({ items: Array.from({ length: 101 }, () => section('Again')) })],
  ])('refuses %s, and stores nothing', async (_what, body) => {
    const { service, checklist } = harness();
    await expect(service.create(user, body)).rejects.toMatchObject({ status: 400, code: 'CHECKLIST_INVALID' });
    expect(checklist.create).not.toHaveBeenCalled();
  });

  it('changes one, and writes what it was and became', async () => {
    const { service, checklist, auditLog } = harness({ existing: input() });
    const to = input({ name: 'Repairs', autoAttachJobs: false });
    await expect(service.update(user, ID, to)).resolves.toMatchObject({ id: ID, name: 'Repairs', autoAttachJobs: false });
    expect(checklist.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ID, organizationId: ORG } }));
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'CHECKLIST_CHANGED', metadata: { from: input(), to } }),
    });
  });

  it('writes nothing for a save that changes nothing', async () => {
    const { service, checklist, auditLog } = harness({ existing: input() });
    await service.update(user, ID, input());
    expect(checklist.update).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('answers 404 for another organization’s, on a change and on a delete', async () => {
    const { service, checklist } = harness();
    await expect(service.update(user, ID, input())).rejects.toMatchObject({ status: 404, code: 'CHECKLIST_NOT_FOUND' });
    await expect(service.remove(user, ID)).rejects.toMatchObject({ status: 404, code: 'CHECKLIST_NOT_FOUND' });
    expect(checklist.update).not.toHaveBeenCalled();
    expect(checklist.delete).not.toHaveBeenCalled();
  });

  it('deletes one, and writes its name', async () => {
    const { service, checklist, auditLog } = harness({ existing: input() });
    await expect(service.remove(user, ID)).resolves.toEqual({ id: ID });
    expect(checklist.delete).toHaveBeenCalledWith({ where: { id: ID } });
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'CHECKLIST_DELETED', metadata: { from: { name: 'Maintenance' } } }),
    });
  });
});

/** The guards the routes really carry, run as `client-errors-access.spec.ts` runs them. */
describe('who may read and change the checklists', () => {
  const allowed = (handler: 'list' | 'create' | 'update' | 'remove', permissions: string[]) => {
    const method = ChecklistsController.prototype[handler];
    const guards = Reflect.getMetadata('__guards__', ChecklistsController) as (new (reflector: Reflector) => { canActivate(context: never): boolean })[];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user, permissions } }) }),
      getHandler: () => method,
      getClass: () => ChecklistsController,
    } as never;
    return guards.filter((guard) => guard.name !== 'ApiAuthGuard').every((guard) => new guard(new Reflector()).canActivate(context));
  };

  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata('__guards__', ChecklistsController) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('lets somebody who reads visits list them, and change none', () => {
    expect(allowed('list', ['inspections:read'])).toBe(true);
    for (const handler of ['create', 'update', 'remove'] as const)
      expect(() => allowed(handler, ['inspections:read'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
  });

  it('lets somebody who manages visits make, change and delete them', () => {
    for (const handler of ['create', 'update', 'remove'] as const) expect(allowed(handler, ['inspections:manage'])).toBe(true);
  });
});
