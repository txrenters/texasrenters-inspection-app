import { Reflector } from '@nestjs/core';
import { UserRole } from '@texasrenters/shared';

import { VisitExtrasController } from '../src/admin/visit-extras.controller';
import { VisitExtrasService } from '../src/admin/visit-extras.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22: "can we also add checklists and line items? this one is for in
 * app test only"): written whole, the organization's own, never for a visit
 * Jobber has, and every change on the audit log. Ids and prices invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const VISIT = '30000000-0000-4000-8000-000000000010';
const ME = '30000000-0000-4000-8000-000000000030';
const MAINTENANCE = '30000000-0000-4000-8000-000000000040';
const HVAC = '30000000-0000-4000-8000-000000000041';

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

const line = (over: Record<string, unknown> = {}) => ({ name: 'Filter Change', description: '', quantity: 2, unitPriceCents: 3999, ...over });
const question = (label: string) => ({ kind: 'SHORT_ANSWER', label, options: [], required: false });

/** The organization's checklists: Maintenance asks two things under one section, HVAC one. */
const CHECKLISTS = [
  { id: MAINTENANCE, name: 'Maintenance', items: [{ kind: 'SECTION', label: 'Job#1:', options: [], required: false }, question('Time Spent:'), question('Other:')] },
  { id: HVAC, name: 'HVAC Inspection', items: [question('Filter size')] },
];

type Row = { checklists: string[]; lineItems: unknown };

function harness({ visit = { id: VISIT, jobberVisitId: null as string | null } as { id: string; jobberVisitId: string | null } | null, row = null as Row | null } = {}) {
  let held = row;
  const within = (where: { id?: { in: string[] } }) => CHECKLISTS.filter((checklist) => where.id?.in.includes(checklist.id));
  const inspection = { findFirst: jest.fn(async () => visit) };
  const visitExtras = {
    findFirst: jest.fn(async () => held),
    upsert: jest.fn(async ({ update }: { update: Row }) => {
      held = update;
      return held;
    }),
  };
  const checklist = {
    count: jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) => within(where).length),
    findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) => within(where)),
  };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  // What has been filled in on the visit: one answer on HVAC that stands, one against a line that is not there.
  const visitChecklistAnswers = {
    findMany: jest.fn(async () => [
      { checklistId: HVAC, answers: [{ index: 0, label: 'Filter size', value: '16x25x1' }, { index: 7, label: 'Gone', value: 'x' }] },
    ]),
  };
  const tx = { inspection, visitExtras, checklist, visitChecklistAnswers, auditLog };
  const prisma = { ...tx, $transaction: jest.fn(async (work: (db: typeof tx) => Promise<void>) => work(tx)) };
  return { service: new VisitExtrasService(prisma as never), inspection, visitExtras, checklist, auditLog };
}

describe('a visit’s checklists and line items', () => {
  it('reads a visit that has none as empty, by the caller’s organization', async () => {
    const { service, inspection } = harness();
    await expect(service.read(user, VISIT)).resolves.toEqual({ checklists: [], lineItems: [] });
    expect(inspection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: VISIT, organizationId: ORG } }));
  });

  it('answers 404 for a visit of another organization, on a read and on a save', async () => {
    const { service, visitExtras } = harness({ visit: null });
    await expect(service.read(user, VISIT)).rejects.toMatchObject({ status: 404, code: 'INSPECTION_NOT_FOUND' });
    await expect(service.save(user, VISIT, { checklistIds: [], lineItems: [line()] })).rejects.toMatchObject({ status: 404 });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
  });

  it('saves the checklists by id and the line items whole, and writes what they were and became', async () => {
    const { service, visitExtras, checklist, auditLog } = harness();
    const lineItems = [line(), line({ name: 'Example Labor', description: 'Hourly labor charge', quantity: 1.5, unitPriceCents: 6000 })];
    const to = { checklistIds: [MAINTENANCE], lineItems };
    await expect(service.save(user, VISIT, to)).resolves.toEqual({
      checklists: [{ id: MAINTENANCE, name: 'Maintenance', questions: 2, answered: 0 }],
      lineItems,
    });
    // Only the organization's own checklists are counted as known.
    expect(checklist.count).toHaveBeenCalledWith({ where: { organizationId: ORG, id: { in: [MAINTENANCE] } } });
    expect(visitExtras.upsert).toHaveBeenCalledWith({
      where: { inspectionId: VISIT },
      create: { inspectionId: VISIT, organizationId: ORG, checklists: [MAINTENANCE], lineItems },
      update: { checklists: [MAINTENANCE], lineItems },
    });
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: ORG,
        actorUserId: ME,
        action: 'VISIT_EXTRAS_CHANGED',
        entityType: 'Inspection',
        entityId: VISIT,
        metadata: { from: { checklistIds: [], lineItems: [] }, to },
      }),
    });
  });

  it('writes nothing for a save that changes nothing', async () => {
    const { service, visitExtras, auditLog } = harness({ row: { checklists: [HVAC], lineItems: [line()] } });
    await service.save(user, VISIT, { checklistIds: [HVAC], lineItems: [line()] });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a checklist that is not the organization’s, or is no more', async () => {
    const { service, visitExtras } = harness();
    await expect(
      service.save(user, VISIT, { checklistIds: [MAINTENANCE, '30000000-0000-4000-8000-000000000099'], lineItems: [] }),
    ).rejects.toMatchObject({ status: 400, code: 'VISIT_EXTRAS_CHECKLIST_UNKNOWN' });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
  });

  it('refuses a visit Jobber has: its checklists and line items are Jobber’s', async () => {
    const { service, visitExtras } = harness({ visit: { id: VISIT, jobberVisitId: 'v-1' } });
    await expect(service.save(user, VISIT, { checklistIds: [MAINTENANCE], lineItems: [] })).rejects.toMatchObject({
      status: 409,
      code: 'VISIT_EXTRAS_JOBBER_VISIT',
    });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['a checklist id that is not an id', { checklistIds: ['Maintenance'], lineItems: [] }],
    ['a checklist twice', { checklistIds: [MAINTENANCE, MAINTENANCE], lineItems: [] }],
    ['a line item with no name', { checklistIds: [], lineItems: [line({ name: '  ' })] }],
    ['a negative quantity', { checklistIds: [], lineItems: [line({ quantity: -1 })] }],
    ['a quantity of three decimals', { checklistIds: [], lineItems: [line({ quantity: 1.234 })] }],
    ['a price that is not whole cents', { checklistIds: [], lineItems: [line({ unitPriceCents: 39.99 })] }],
    ['a negative price', { checklistIds: [], lineItems: [line({ unitPriceCents: -1 })] }],
    ['more line items than a visit holds', { checklistIds: [], lineItems: Array.from({ length: 51 }, () => line()) }],
  ])('refuses %s, and stores nothing', async (_what, body) => {
    const { service, visitExtras } = harness();
    await expect(service.save(user, VISIT, body)).rejects.toMatchObject({ status: 400, code: 'VISIT_EXTRAS_INVALID' });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
  });

  it('leaves out a checklist deleted since and a stored line that no longer passes', async () => {
    const { service } = harness({
      row: { checklists: [HVAC, '30000000-0000-4000-8000-000000000099'], lineItems: [line(), { name: 'Broken', quantity: 'two' }] },
    });
    await expect(service.read(user, VISIT)).resolves.toEqual({
      // One of its answers still stands; the other was for a line the checklist no longer has.
      checklists: [{ id: HVAC, name: 'HVAC Inspection', questions: 1, answered: 1 }],
      lineItems: [line()],
    });
  });
});

/** The guards the routes really carry, run as `client-errors-access.spec.ts` runs them. */
describe('who may read and change them', () => {
  const allowed = (handler: 'read' | 'save', permissions: string[]) => {
    const method = VisitExtrasController.prototype[handler];
    const guards = Reflect.getMetadata('__guards__', VisitExtrasController) as (new (reflector: Reflector) => { canActivate(context: never): boolean })[];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user, permissions } }) }),
      getHandler: () => method,
      getClass: () => VisitExtrasController,
    } as never;
    return guards.filter((guard) => guard.name !== 'ApiAuthGuard').every((guard) => new guard(new Reflector()).canActivate(context));
  };

  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata('__guards__', VisitExtrasController) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('lets somebody who reads visits read them, and not change them', () => {
    expect(allowed('read', ['inspections:read'])).toBe(true);
    expect(() => allowed('save', ['inspections:read'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
  });

  it('lets somebody who manages visits change them', () => {
    expect(allowed('save', ['inspections:manage'])).toBe(true);
  });
});
