import { Reflector } from '@nestjs/core';
import { UserRole, answerProblem, answerableCount, standingAnswers, type ChecklistItem } from '@texasrenters/shared';

import { ChecklistAnswersController } from '../src/admin/checklist-answers.controller';
import { ChecklistAnswersService } from '../src/admin/checklist-answers.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * A checklist filled in on a visit (the office, 2026-12-22: "okay do it make
 * sure it is done"): each answer held to the line it answers, the visit's
 * own, the organization's own, and counted -- never quoted -- on the audit
 * log. Ids and wording invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const VISIT = '30000000-0000-4000-8000-000000000010';
const ME = '30000000-0000-4000-8000-000000000030';
const LIST = '30000000-0000-4000-8000-000000000040';
const AT = new Date('2026-12-22T16:00:00.000Z');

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

const line = (kind: ChecklistItem['kind'], label: string, options: string[] = []): ChecklistItem => ({ kind, label, options, required: false });
const ITEMS: ChecklistItem[] = [
  line('SECTION', 'Job#1:'),
  line('DROPDOWN', 'Description:', ['Repaired existing faucet', 'Needs a plumber']),
  line('SHORT_ANSWER', 'Time Spent:'),
  line('LONG_ANSWER', 'Other:'),
  line('CHECKBOX', 'Tenant was home'),
  line('NUMBER', 'Filters changed'),
  line('DATE', 'Come back on'),
  line('IMAGES', 'Photos'),
  line('SIGNATURE', 'Tenant signs'),
];

describe('an answer against its line', () => {
  const answer = (index: number, value: string | number | boolean, label = ITEMS[index]!.label) => ({ index, label, value });

  it('takes what each kind takes', () => {
    expect(answerProblem(ITEMS[1], answer(1, 'Needs a plumber'))).toBeNull();
    expect(answerProblem(ITEMS[2], answer(2, '45 minutes'))).toBeNull();
    expect(answerProblem(ITEMS[4], answer(4, true))).toBeNull();
    expect(answerProblem(ITEMS[5], answer(5, 2))).toBeNull();
    expect(answerProblem(ITEMS[6], answer(6, '2026-12-24'))).toBeNull();
  });

  it('refuses a choice the dropdown does not have, words for a number, and a date that is not one', () => {
    expect(answerProblem(ITEMS[1], answer(1, 'Painted the fence'))).toBe('Description: takes one of its choices.');
    expect(answerProblem(ITEMS[5], answer(5, 'two'))).toBe('Filters changed takes a number.');
    expect(answerProblem(ITEMS[6], answer(6, 'next week'))).toBe('Come back on takes a date.');
    expect(answerProblem(ITEMS[4], answer(4, 'yes'))).toBe('Tenant was home is ticked or not.');
  });

  it('refuses a section, pictures, a signature, a line that is gone, and a line that now says something else', () => {
    expect(answerProblem(ITEMS[0], answer(0, 'x'))).toMatch(/not answered here/);
    expect(answerProblem(ITEMS[7], answer(7, 'x'))).toMatch(/not answered here/);
    expect(answerProblem(ITEMS[8], answer(8, 'x'))).toMatch(/not answered here/);
    expect(answerProblem(ITEMS[40], { index: 40, label: 'Gone', value: 'x' })).toMatch(/not in the checklist any more/);
    expect(answerProblem(ITEMS[2], answer(2, '45 minutes', 'Hours:'))).toMatch(/not the question at that place any more/);
  });

  it('keeps only what stands and says something, and counts what can be answered here', () => {
    const answers = [answer(2, '45 minutes'), answer(3, '   '), answer(4, false), answer(5, 0), { index: 40, label: 'Gone', value: 'x' }];
    expect(standingAnswers(ITEMS, answers)).toEqual([answer(2, '45 minutes'), answer(5, 0)]);
    // Six of the nine lines: not the section, the pictures or the signature.
    expect(answerableCount(ITEMS)).toBe(6);
  });
});

function harness({
  visit = { id: VISIT } as { id: string } | null,
  onVisit = [LIST] as string[],
  checklist = { id: LIST, name: 'Maintenance', items: ITEMS } as { id: string; name: string; items: unknown } | null,
  saved = null as null | { answers: unknown; savedById: string | null; updatedAt: Date },
} = {}) {
  let held = saved;
  const inspection = { findFirst: jest.fn(async () => visit) };
  const visitExtras = { findFirst: jest.fn(async () => ({ checklists: onVisit })) };
  const checklists = { findFirst: jest.fn(async () => checklist) };
  const visitChecklistAnswers = {
    findFirst: jest.fn(async () => held),
    upsert: jest.fn(async ({ update }: { update: { answers: unknown; savedById: string | null } }) => {
      held = { ...update, updatedAt: AT };
      return held;
    }),
  };
  const userProfile = { findFirst: jest.fn(async () => ({ displayName: 'Ada Lane' })) };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { inspection, visitExtras, checklist: checklists, visitChecklistAnswers, userProfile, auditLog };
  const prisma = { ...tx, $transaction: jest.fn(async (work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  return { service: new ChecklistAnswersService(prisma as never), inspection, visitExtras, checklists, visitChecklistAnswers, auditLog };
}

const filled = [
  { index: 1, label: 'Description:', value: 'Needs a plumber' },
  { index: 2, label: 'Time Spent:', value: '45 minutes' },
  { index: 4, label: 'Tenant was home', value: true },
];

describe('a checklist filled in on a visit', () => {
  it('reads one that is on the visit, empty until it is filled in, by the caller’s organization', async () => {
    const { service, inspection, checklists } = harness();
    await expect(service.read(user, VISIT, LIST)).resolves.toEqual({
      checklist: { id: LIST, name: 'Maintenance', items: ITEMS },
      answers: [],
      savedAt: null,
      savedBy: null,
    });
    expect(inspection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: VISIT, organizationId: ORG } }));
    expect(checklists.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: LIST, organizationId: ORG } }));
  });

  it('answers 404 for another organization’s visit, and for a checklist that is not on the visit, without reading the checklist', async () => {
    const other = harness({ visit: null });
    await expect(other.service.read(user, VISIT, LIST)).rejects.toMatchObject({ status: 404, code: 'INSPECTION_NOT_FOUND' });
    const notOn = harness({ onVisit: [] });
    await expect(notOn.service.read(user, VISIT, LIST)).rejects.toMatchObject({ status: 404, code: 'CHECKLIST_NOT_ON_VISIT' });
    await expect(notOn.service.save(user, VISIT, LIST, { answers: filled })).rejects.toMatchObject({ status: 404 });
    expect(notOn.checklists.findFirst).not.toHaveBeenCalled();
    expect(notOn.visitChecklistAnswers.upsert).not.toHaveBeenCalled();
  });

  it('saves the answers, says who saved them, and writes how many on the audit log but never what', async () => {
    const { service, visitChecklistAnswers, auditLog } = harness();
    await expect(service.save(user, VISIT, LIST, { answers: [...filled].reverse() })).resolves.toEqual({
      checklist: { id: LIST, name: 'Maintenance', items: ITEMS },
      answers: filled,
      savedAt: AT.toISOString(),
      savedBy: 'Ada Lane',
    });
    expect(visitChecklistAnswers.upsert).toHaveBeenCalledWith({
      where: { inspectionId_checklistId: { inspectionId: VISIT, checklistId: LIST } },
      create: { inspectionId: VISIT, checklistId: LIST, organizationId: ORG, answers: filled, savedById: ME },
      update: { answers: filled, savedById: ME },
    });
    const audit = auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      organizationId: ORG,
      actorUserId: ME,
      action: 'VISIT_CHECKLIST_ANSWERED',
      entityType: 'Inspection',
      entityId: VISIT,
      metadata: { checklistId: LIST, answeredBefore: 0, answered: 3 },
    });
    expect(JSON.stringify(audit)).not.toContain('plumber');
  });

  it('takes an answer away when its box is emptied or unticked', async () => {
    const { service, visitChecklistAnswers } = harness({ saved: { answers: filled, savedById: ME, updatedAt: AT } });
    const result = await service.save(user, VISIT, LIST, {
      answers: [filled[0], { index: 2, label: 'Time Spent:', value: '' }, { index: 4, label: 'Tenant was home', value: false }],
    });
    expect(result.answers).toEqual([filled[0]]);
    expect(visitChecklistAnswers.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { answers: [filled[0]], savedById: ME } }));
  });

  it('writes nothing for a save that changes nothing', async () => {
    const { service, visitChecklistAnswers, auditLog } = harness({ saved: { answers: filled, savedById: ME, updatedAt: AT } });
    await service.save(user, VISIT, LIST, { answers: filled });
    expect(visitChecklistAnswers.upsert).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses the whole save when one answer is not one its line takes, and stores nothing', async () => {
    const { service, visitChecklistAnswers } = harness();
    await expect(
      service.save(user, VISIT, LIST, { answers: [...filled, { index: 5, label: 'Filters changed', value: 'two' }] }),
    ).rejects.toMatchObject({ status: 400, code: 'CHECKLIST_ANSWER_REFUSED', message: 'Filters changed takes a number.' });
    await expect(service.save(user, VISIT, LIST, { answers: [{ index: 1, label: 'Description:', value: 'Painted the fence' }] })).rejects.toMatchObject({
      code: 'CHECKLIST_ANSWER_REFUSED',
    });
    await expect(service.save(user, VISIT, LIST, { answers: [{ index: 7, label: 'Photos', value: 'x' }] })).rejects.toMatchObject({
      code: 'CHECKLIST_ANSWER_REFUSED',
    });
    expect(visitChecklistAnswers.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['no answers at all', {}],
    ['a question answered twice', { answers: [filled[1], filled[1]] }],
    ['an answer that is a list', { answers: [{ index: 2, label: 'Time Spent:', value: ['a'] }] }],
    ['an answer with no place', { answers: [{ label: 'Time Spent:', value: 'a' }] }],
  ])('refuses %s', async (_what, body) => {
    const { service, visitChecklistAnswers } = harness();
    await expect(service.save(user, VISIT, LIST, body)).rejects.toMatchObject({ status: 400, code: 'CHECKLIST_ANSWERS_INVALID' });
    expect(visitChecklistAnswers.upsert).not.toHaveBeenCalled();
  });

  it('does not put an old answer under a question written since', async () => {
    const edited = ITEMS.map((item, index) => (index === 2 ? line('SHORT_ANSWER', 'Hours on site:') : item));
    const { service } = harness({
      checklist: { id: LIST, name: 'Maintenance', items: edited },
      saved: { answers: filled, savedById: ME, updatedAt: AT },
    });
    const result = await service.read(user, VISIT, LIST);
    expect(result.answers).toEqual([filled[0], filled[2]]);
  });
});

/** The guards the routes really carry, run as `client-errors-access.spec.ts` runs them. */
describe('who may read and fill in a checklist', () => {
  const allowed = (handler: 'read' | 'save', permissions: string[]) => {
    const method = ChecklistAnswersController.prototype[handler];
    const guards = Reflect.getMetadata('__guards__', ChecklistAnswersController) as (new (reflector: Reflector) => { canActivate(context: never): boolean })[];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user, permissions } }) }),
      getHandler: () => method,
      getClass: () => ChecklistAnswersController,
    } as never;
    return guards.filter((guard) => guard.name !== 'ApiAuthGuard').every((guard) => new guard(new Reflector()).canActivate(context));
  };

  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata('__guards__', ChecklistAnswersController) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('lets somebody who reads visits read it, and only somebody who manages them fill it in', () => {
    expect(allowed('read', ['inspections:read'])).toBe(true);
    expect(() => allowed('save', ['inspections:read'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
    expect(allowed('save', ['inspections:manage'])).toBe(true);
  });
});
