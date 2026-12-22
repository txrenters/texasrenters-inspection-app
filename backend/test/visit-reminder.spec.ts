import { UserRole, visitReminderDue } from '@texasrenters/shared';

import { reminderWords, VisitReminderService } from '../src/admin/visit-reminder.service';
import type { AuthenticatedUser } from '../src/common/auth';
import { MobilePushService } from '../src/realtime/mobile-push.service';

/**
 * Jobber's "Team reminder" on a visit only this app has (the office,
 * 2026-12-22: "okay do it"): one of Jobber's times or none, never for a visit
 * Jobber has, on the audit log, and sent once to whoever is on the visit when
 * its moment comes. Ids and hours invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const VISIT = '30000000-0000-4000-8000-000000000010';
const ME = '30000000-0000-4000-8000-000000000030';
const TECH = '30000000-0000-4000-8000-000000000050';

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

type Row = { reminderMinutes: number | null; reminderSentFor: Date | null };

function harness({ jobberVisitId = null as string | null, found = true, row = null as Row | null } = {}) {
  let held = row;
  const inspection = { findFirst: jest.fn(async () => (found ? { id: VISIT, jobberVisitId } : null)) };
  const visitExtras = {
    findFirst: jest.fn(async () => held),
    upsert: jest.fn(async ({ update }: { update: Row }) => {
      held = { ...(held ?? { reminderMinutes: null, reminderSentFor: null }), ...update };
      return held;
    }),
    findMany: jest.fn(),
    updateMany: jest.fn(),
  };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const prisma = { inspection, visitExtras, auditLog, $transaction: jest.fn(async (run: (tx: unknown) => unknown) => run({ inspection, visitExtras, auditLog })) };
  const push = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new VisitReminderService(prisma as never, push as never);
  return { service, visitExtras, auditLog, push };
}

describe('a visit’s team reminder', () => {
  it('has none until one is set', async () => {
    expect(await harness().service.read(user, VISIT)).toEqual({ minutesBefore: null, sentFor: null });
  });

  it('keeps one of Jobber’s times, with who set it on the audit log', async () => {
    const { service, visitExtras, auditLog } = harness();
    expect(await service.save(user, VISIT, { minutesBefore: 30 })).toEqual({ minutesBefore: 30, sentFor: null });
    expect(visitExtras.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { inspectionId: VISIT, organizationId: ORG, reminderMinutes: 30, reminderSentFor: null } }),
    );
    expect(auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'VISIT_REMINDER_CHANGED', entityId: VISIT, metadata: { from: null, to: 30 } });
  });

  it('forgets what was sent when the time is changed, and writes nothing when it is not', async () => {
    const { service, visitExtras, auditLog } = harness({ row: { reminderMinutes: 30, reminderSentFor: new Date('2026-12-22T15:00:00Z') } });
    await service.save(user, VISIT, { minutesBefore: 30 });
    expect(visitExtras.upsert).not.toHaveBeenCalled();
    expect(await service.save(user, VISIT, { minutesBefore: null })).toEqual({ minutesBefore: null, sentFor: null });
    expect(auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a time that is not one of Jobber’s, a visit Jobber has, and a visit of nobody’s', async () => {
    await expect(harness().service.save(user, VISIT, { minutesBefore: 45 })).rejects.toMatchObject({ code: 'VISIT_REMINDER_INVALID' });
    await expect(harness().service.save(user, VISIT, {})).rejects.toMatchObject({ code: 'VISIT_REMINDER_INVALID' });
    await expect(harness({ jobberVisitId: 'v-1' }).service.save(user, VISIT, { minutesBefore: 30 })).rejects.toMatchObject({
      code: 'VISIT_REMINDER_JOBBER_VISIT',
    });
    await expect(harness({ found: false }).service.read(user, VISIT)).rejects.toMatchObject({ code: 'INSPECTION_NOT_FOUND' });
  });
});

describe('when a reminder is due', () => {
  const start = new Date('2026-12-22T20:00:00.000Z');
  const at = (minutesFromStart: number) => new Date(start.getTime() + minutesFromStart * 60_000);

  it('is from its moment until a few minutes after, and never late', () => {
    expect(visitReminderDue(start, 30, at(-31))).toBe(false);
    expect(visitReminderDue(start, 30, at(-30))).toBe(true);
    expect(visitReminderDue(start, 30, at(-26))).toBe(true);
    expect(visitReminderDue(start, 30, at(-24))).toBe(false);
    expect(visitReminderDue(start, 0, at(0))).toBe(true);
    expect(visitReminderDue(start, 0, at(6))).toBe(false);
  });

  it('says which visit and when, on the Texas clock', () => {
    expect(reminderWords('Water heater', start, 30)).toBe('Water heater starts at 2:00 PM.');
    expect(reminderWords('  ', start, 0)).toBe('Your visit starts now.');
    expect(MobilePushService.copyFor('VISIT_REMINDER', 'Water heater starts at 2:00 PM.')).toMatchObject({
      title: 'Visit reminder',
      body: 'Water heater starts at 2:00 PM.',
    });
  });

  const due = (over: Partial<Row> = {}, technicianId: string | null = TECH) => ({
    inspectionId: VISIT,
    reminderMinutes: 30,
    reminderSentFor: null,
    ...over,
    inspection: { scheduledStartAt: start, jobberVisitTitle: 'Water heater', assignments: technicianId ? [{ technicianId }] : [] },
  });

  it('pushes once to whoever is on the visit, having claimed the row first', async () => {
    const { service, visitExtras, push } = harness();
    visitExtras.findMany.mockResolvedValue([due()]);
    visitExtras.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.sendDue(at(-30))).toBe(1);
    expect(visitExtras.updateMany.mock.calls[0][0].data).toEqual({ reminderSentFor: start });
    expect(push.send).toHaveBeenCalledWith('VISIT_REMINDER', TECH, VISIT, 'Water heater starts at 2:00 PM.');
    // Only this app's own visits still to come, with an hour and somebody on them, are read at all.
    const where = visitExtras.findMany.mock.calls[0][0].where;
    expect(where.reminderMinutes).toEqual({ not: null });
    expect(where.inspection).toMatchObject({ jobberVisitId: null, assignments: { some: { isCurrent: true } } });
  });

  it('sends nothing before its moment, after it was sent for this start, with nobody on it, or when another server claimed it', async () => {
    const early = harness();
    early.visitExtras.findMany.mockResolvedValue([due()]);
    expect(await early.service.sendDue(at(-45))).toBe(0);

    const already = harness();
    already.visitExtras.findMany.mockResolvedValue([due({ reminderSentFor: start })]);
    expect(await already.service.sendDue(at(-30))).toBe(0);

    const nobody = harness();
    nobody.visitExtras.findMany.mockResolvedValue([due({}, null)]);
    expect(await nobody.service.sendDue(at(-30))).toBe(0);

    const lost = harness();
    lost.visitExtras.findMany.mockResolvedValue([due()]);
    lost.visitExtras.updateMany.mockResolvedValue({ count: 0 });
    expect(await lost.service.sendDue(at(-30))).toBe(0);
    for (const one of [early, already, nobody, lost]) expect(one.push.send).not.toHaveBeenCalled();
  });

  it('reminds again of a visit moved to another hour', async () => {
    const { service, visitExtras, push } = harness();
    visitExtras.findMany.mockResolvedValue([due({ reminderSentFor: new Date('2026-12-22T17:00:00.000Z') })]);
    visitExtras.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.sendDue(at(-30))).toBe(1);
    expect(push.send).toHaveBeenCalledTimes(1);
  });
});
