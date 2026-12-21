import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { compareJobberDay } from '../src/integrations/jobber/jobber-day';
import { layChanges, pendingOf, scheduleOf, type StoredVisitChange } from '../src/integrations/jobber/jobber-visit-change';
import { JobberVisitChangeService } from '../src/integrations/jobber/jobber-visit-change.service';
import { JobberVisitChangeWorker } from '../src/workers/jobber-sync/jobber-visit-change.worker';

/**
 * The Schedule's visit windows (2026-12-01). What matters most is what never
 * happens: a change made while the office is testing is not sent to Jobber --
 * not then, and not when the switch goes live -- and no change here touches an
 * inspection or asks a billed provider for anything.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const OTHER_ORG = '10000000-0000-4000-8000-000000000009';
const VISIT = 'visit-1';

const PEOPLE = [
  { id: 'user-ada', name: 'Ada Example', email: 'ada@example.test' },
  { id: 'user-ben', name: 'Ben Sample', email: 'ben@example.test' },
];

const payload = (over: Record<string, unknown> = {}) => ({
  id: VISIT,
  title: '12 Sample St - Zone 1 - General Maintenance',
  instructions: 'The kitchen tap drips.',
  startAt: '2026-12-01T06:00:00.000Z',
  endAt: '2026-12-02T05:59:00.000Z',
  allDay: true,
  completedAt: null,
  assignedUsers: { nodes: [{ id: 'user-ada', email: { raw: 'ada@example.test' }, name: { full: 'Ada Example' } }] },
  ...over,
});

function user(permissions: string[] = ['inspections:manage']): AuthenticatedUser {
  return {
    id: '10000000-0000-4000-8000-000000000002',
    authUserId: 'auth-office',
    organizationId: ORG,
    displayName: 'Office',
    roles: [UserRole.PROPERTY_ADMIN],
    permissions,
    mustChangePassword: false,
    principalType: 'USER',
  } as AuthenticatedUser;
}

const saved = { ...process.env };
const switches = (edits: string | undefined, { sync = true, pushes = true } = {}) => {
  if (edits === undefined) delete process.env.JOBBER_SCHEDULE_EDITS;
  else process.env.JOBBER_SCHEDULE_EDITS = edits;
  process.env.JOBBER_SYNC_ENABLED = sync ? 'true' : 'false';
  process.env.JOBBER_PUSH_EDITS_ENABLED = pushes ? 'true' : 'false';
  process.env.JOBBER_CLIENT_ID = 'id';
  process.env.JOBBER_CLIENT_SECRET = 'secret';
  process.env.JOBBER_OAUTH_REDIRECT_URI = 'https://example.test/callback';
  process.env.JOBBER_API_VERSION = '2025-01-20';
};
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});

function serviceSetup({
  visit = { inspectionId: null as string | null, payload: payload() } as Record<string, unknown> | null,
  existing = [] as Array<Record<string, unknown>>,
} = {}) {
  const prisma: Record<string, any> = {
    jobberVisitImport: {
      findFirst: jest.fn(async ({ where }: any) => (where.organizationId === ORG && where.jobberVisitId === VISIT ? visit : null)),
    },
    jobberVisitChange: {
      upsert: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue(existing),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    inspection: { update: jest.fn(), updateMany: jest.fn() },
    inspectionAssignment: { create: jest.fn(), updateMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue(PEOPLE),
    userProfile: { findMany: jest.fn().mockResolvedValue([]) },
  };
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const service = new JobberVisitChangeService(prisma as never);
  const audits = () => prisma.auditLog.create.mock.calls.map((call: any[]) => call[0].data);
  return { prisma, service, audits };
}

describe('the switch (JOBBER_SCHEDULE_EDITS)', () => {
  it.each([undefined, 'off', 'true', 'LIVE', 'Test', ''])('is off for %p, and a change is refused', async (value) => {
    switches(value);
    const { service, prisma } = serviceSetup();
    expect(service.mode()).toBeNull();
    await expect(service.request(user(), VISIT, 'TEAM', { jobberUserIds: [] })).rejects.toMatchObject({
      code: 'JOBBER_SCHEDULE_EDITS_OFF',
    });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('refuses a live change while sending to Jobber is switched off, instead of queueing it for ever', async () => {
    switches('live', { pushes: false });
    const { service, prisma } = serviceSetup();
    await expect(service.request(user(), VISIT, 'DETAILS', { title: 'A', instructions: '' })).rejects.toMatchObject({
      code: 'JOBBER_PUSHES_OFF',
    });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('reads no changes at all while off', async () => {
    switches(undefined);
    const { service, prisma } = serviceSetup();
    expect(await service.changes(ORG, [VISIT])).toEqual([]);
    expect(await service.movedOnto(ORG, '2026-12-01')).toEqual([]);
    expect(prisma.jobberVisitChange.findMany).not.toHaveBeenCalled();
  });
});

/** The office, 2026-12-03: "can we make the card likee draggable? the same as in jobber". */
describe('who a column on the Schedule is in Jobber', () => {
  it('gives each person the technician here with their email, of this organization only', async () => {
    const { service, prisma } = serviceSetup();
    prisma.userProfile.findMany.mockResolvedValue([{ id: 'tech-ada', email: 'Ada@Example.test' }]);

    expect(await service.peopleWithTechnicians(ORG)).toEqual([
      { jobberUserId: 'user-ada', name: 'Ada Example', email: 'ada@example.test', technicianId: 'tech-ada' },
      { jobberUserId: 'user-ben', name: 'Ben Sample', email: 'ben@example.test', technicianId: null },
    ]);
    expect(prisma.userProfile.findMany.mock.calls[0][0].where).toMatchObject({
      isActive: true,
      email: { in: ['ada@example.test', 'ben@example.test'], mode: 'insensitive' },
      memberships: { some: { organizationId: ORG, role: 'INSPECTION_TECHNICIAN' } },
    });
  });

  it('names nobody for an email two people in Jobber share, and reads no technicians when Jobber gave no emails', async () => {
    const twins = serviceSetup();
    twins.prisma.$queryRaw.mockResolvedValue([
      { id: 'user-ada', name: 'Ada Example', email: 'shared@example.test' },
      { id: 'user-old', name: 'Ada Example (old)', email: 'shared@example.test' },
    ]);
    twins.prisma.userProfile.findMany.mockResolvedValue([{ id: 'tech-ada', email: 'shared@example.test' }]);
    expect((await twins.service.peopleWithTechnicians(ORG)).map((person) => person.technicianId)).toEqual([null, null]);

    const bare = serviceSetup();
    bare.prisma.$queryRaw.mockResolvedValue([{ id: 'user-x', name: 'No Email', email: null }]);
    expect(await bare.service.peopleWithTechnicians(ORG)).toEqual([
      { jobberUserId: 'user-x', name: 'No Email', email: null, technicianId: null },
    ]);
    expect(bare.prisma.userProfile.findMany).not.toHaveBeenCalled();
  });
});

describe('a change made in test', () => {
  beforeEach(() => switches('test'));

  it('is saved as a TEST row with who made it, and audited', async () => {
    const { service, prisma, audits } = serviceSetup();
    const result = await service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-ada', 'user-ben'] });
    expect(result).toEqual({ kind: 'TEAM', mode: 'test', queued: false });
    const call = prisma.jobberVisitChange.upsert.mock.calls[0][0];
    expect(call.where.organizationId_jobberVisitId_kind_mode).toEqual({
      organizationId: ORG,
      jobberVisitId: VISIT,
      kind: 'TEAM',
      mode: 'TEST',
    });
    expect(call.create.value).toEqual({ jobberUserIds: ['user-ada', 'user-ben'] });
    expect(audits()[0]).toMatchObject({
      action: 'SCHEDULE_VISIT_CHANGE_REQUESTED',
      entityId: VISIT,
      actorUserId: user().id,
      metadata: { kind: 'TEAM', mode: 'TEST' },
    });
  });

  it('touches no inspection and no assignment, so no technician hears of it', async () => {
    const { service, prisma } = serviceSetup({
      visit: { inspectionId: 'inspection-1', status: 'IMPORTED', payload: payload() },
    });
    await service.request(user(), VISIT, 'SCHEDULE', {
      startDate: '2026-12-03',
      endDate: '2026-12-03',
      startTime: '09:00',
      endTime: '10:30',
    });
    await service.request(user(), VISIT, 'TEAM', { jobberUserIds: [] });
    await service.request(user(), VISIT, 'COMPLETE', { completed: true });
    expect(prisma.inspection.update).not.toHaveBeenCalled();
    expect(prisma.inspection.updateMany).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.create).not.toHaveBeenCalled();
    expect(prisma.inspectionAssignment.updateMany).not.toHaveBeenCalled();
  });

  it('cannot be sent again: retry is refused', async () => {
    const { service } = serviceSetup();
    await expect(service.retry(user(), VISIT, 'TEAM')).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_TEST' });
  });

  it('may open a completed visit again; live may not', async () => {
    const { service } = serviceSetup();
    await expect(service.request(user(), VISIT, 'COMPLETE', { completed: false })).resolves.toMatchObject({ mode: 'test' });
    switches('live');
    await expect(service.request(user(), VISIT, 'COMPLETE', { completed: false })).rejects.toMatchObject({
      code: 'JOBBER_VISIT_REOPEN_IN_JOBBER',
    });
  });
});

describe('what a change is refused for', () => {
  beforeEach(() => switches('test'));

  it("is 404 for another organization's visit, on every kind", async () => {
    const { service, prisma } = serviceSetup();
    const stranger = { ...user(), organizationId: OTHER_ORG } as AuthenticatedUser;
    for (const [kind, body] of [
      ['TEAM', { jobberUserIds: [] }],
      ['SCHEDULE', { startDate: '2026-12-03', endDate: '2026-12-03', startTime: null, endTime: null }],
      ['DETAILS', { title: 'A', instructions: '' }],
      ['COMPLETE', { completed: true }],
      ['DELETE', {}],
    ] as const)
      await expect(service.request(stranger, VISIT, kind, body)).rejects.toMatchObject({ code: 'JOBBER_VISIT_NOT_FOUND' });
    await expect(service.editable(OTHER_ORG, VISIT)).rejects.toMatchObject({ code: 'JOBBER_VISIT_NOT_FOUND' });
    await expect(service.withdraw(stranger, VISIT, 'TEAM')).rejects.toMatchObject({ code: 'JOBBER_VISIT_NOT_FOUND' });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('will not delete a visit that is an inspection here', async () => {
    const { service, prisma } = serviceSetup({
      visit: { inspectionId: 'inspection-1', status: 'IMPORTED', payload: payload() },
    });
    await expect(service.request(user(), VISIT, 'DELETE', {})).rejects.toMatchObject({
      code: 'JOBBER_VISIT_IS_AN_INSPECTION',
    });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  // The office, 2026-12-21, of the Edit visit window's Schedule later: "when click, it should go to unscheduled
  // card section". The sync deletes an inspection whose visit Jobber has on no day, so an inspection's visit is
  // not unscheduled from here (the office chose "other visits only").
  it('will not take the day off a visit that is an inspection here, and still moves it to another day', async () => {
    const later = { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null, later: true };
    const { service, prisma } = serviceSetup({
      visit: { inspectionId: 'inspection-1', status: 'IMPORTED', payload: payload() },
    });
    await expect(service.request(user(), VISIT, 'SCHEDULE', later)).rejects.toMatchObject({
      status: 409,
      code: 'JOBBER_VISIT_IS_AN_INSPECTION',
    });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
    await expect(service.request(user(), VISIT, 'SCHEDULE', { ...later, later: false })).resolves.toMatchObject({ kind: 'SCHEDULE' });
  });

  it('takes the day off any other visit, one a work order follows too', async () => {
    const later = { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null, later: true };
    const { service, prisma } = serviceSetup({
      visit: { inspectionId: 'work-order-1', status: 'SKIPPED_NOT_SYNCED', payload: payload() },
    });
    await expect(service.request(user(), VISIT, 'SCHEDULE', later)).resolves.toMatchObject({ kind: 'SCHEDULE' });
    expect(prisma.jobberVisitChange.upsert.mock.calls[0][0].create.value).toMatchObject({ later: true });
  });

  // A work order follows a visit it is not (2026-12-04): the office could delete
  // that visit before the work order followed it, and still can.
  it('deletes a visit a work order follows, and offers Delete for it', async () => {
    const { service, prisma } = serviceSetup({
      visit: { inspectionId: 'work-order-1', status: 'SKIPPED_NOT_SYNCED', payload: payload() },
    });
    await expect(service.request(user(), VISIT, 'DELETE', {})).resolves.toMatchObject({ kind: 'DELETE' });
    expect(prisma.jobberVisitChange.upsert).toHaveBeenCalledTimes(1);
    await expect(service.editable(ORG, VISIT)).resolves.toMatchObject({ inspectionId: null });
  });

  it('will not put somebody Jobber does not have on a visit', async () => {
    const { service } = serviceSetup();
    await expect(service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-nobody'] })).rejects.toMatchObject({
      code: 'JOBBER_PERSON_UNKNOWN',
    });
  });

  it.each([
    ['an end before the start', { startDate: '2026-12-03', endDate: '2026-12-02', startTime: null, endTime: null }],
    ['one time without the other', { startDate: '2026-12-03', endDate: '2026-12-03', startTime: '09:00', endTime: null }],
    ['an end time not after the start', { startDate: '2026-12-03', endDate: '2026-12-03', startTime: '09:00', endTime: '09:00' }],
    ['a day that is not a day', { startDate: '12/03/2026', endDate: '2026-12-03', startTime: null, endTime: null }],
  ])('refuses %s', async (_name, body) => {
    const { service } = serviceSetup();
    await expect(service.request(user(), VISIT, 'SCHEDULE', body)).rejects.toMatchObject({
      code: 'JOBBER_VISIT_CHANGE_INVALID',
    });
  });

  it('refuses an empty title and the same person twice', async () => {
    const { service } = serviceSetup();
    await expect(service.request(user(), VISIT, 'DETAILS', { title: '  ', instructions: '' })).rejects.toMatchObject({
      code: 'JOBBER_VISIT_CHANGE_INVALID',
    });
    await expect(
      service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-ada', 'user-ada'] }),
    ).rejects.toMatchObject({ code: 'JOBBER_VISIT_CHANGE_INVALID' });
  });
});

describe('a change made live', () => {
  beforeEach(() => switches('live'));

  it('is queued as a LIVE row, re-armed when the office edits again', async () => {
    const { service, prisma } = serviceSetup();
    const result = await service.request(user(), VISIT, 'DETAILS', { title: 'New title', instructions: 'New words' });
    expect(result).toEqual({ kind: 'DETAILS', mode: 'live', queued: true });
    const call = prisma.jobberVisitChange.upsert.mock.calls[0][0];
    expect(call.where.organizationId_jobberVisitId_kind_mode.mode).toBe('LIVE');
    expect(call.update).toMatchObject({ status: 'PENDING', attempts: 0, lastError: null, sentAt: null });
  });

  it('asks only for LIVE rows of the visits named, never a test change', async () => {
    const { service, prisma } = serviceSetup();
    await service.changes(ORG, [VISIT]);
    expect(prisma.jobberVisitChange.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG,
      mode: 'LIVE',
      jobberVisitId: { in: [VISIT] },
    });
  });

  it('takes back a change not sent yet, and never one already sent', async () => {
    const { service, prisma, audits } = serviceSetup();
    await service.withdraw(user(), VISIT, 'TEAM');
    expect(prisma.jobberVisitChange.deleteMany.mock.calls[0][0].where).toMatchObject({
      mode: 'LIVE',
      status: { not: 'SENT' },
    });
    expect(audits()[0].action).toBe('SCHEDULE_VISIT_CHANGE_WITHDRAWN');
  });
});

/**
 * A first live test is for the people named and nobody else (the office,
 * 2026-12-02: "only ronil cajan"). JOBBER_SCHEDULE_EDITS_LIVE_ONLY narrows
 * `live`: a change is sent only for a visit that is theirs alone.
 */
describe('the guard on a first live test (JOBBER_SCHEDULE_EDITS_LIVE_ONLY)', () => {
  const only = (list: string) => {
    switches('live');
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = list;
  };
  const visitOf = (...ids: string[]) => ({
    inspectionId: null,
    payload: payload({
      assignedUsers: {
        nodes: ids.map((id) => ({ id, email: { raw: `${id.replace('user-', '')}@example.test` }, name: { full: id } })),
      },
    }),
  });
  const GUARDED = { code: 'JOBBER_SCHEDULE_EDITS_GUARDED' };
  const details = { title: 'New title', instructions: 'New words' };

  it("queues a change to a visit that is the named person's alone, by email or by Jobber id", async () => {
    only('Ada@Example.test');
    const byEmail = serviceSetup({ visit: visitOf('user-ada') });
    expect(await byEmail.service.request(user(), VISIT, 'DETAILS', details)).toEqual({ kind: 'DETAILS', mode: 'live', queued: true });

    only(' user-ada ,someone@else.test');
    const byId = serviceSetup({ visit: visitOf('user-ada') });
    expect(await byId.service.request(user(), VISIT, 'COMPLETE', { completed: true })).toMatchObject({ queued: true });
  });

  it.each([
    ['DETAILS', details],
    ['SCHEDULE', { startDate: '2026-12-03', endDate: '2026-12-03', startTime: null, endTime: null }],
    ['COMPLETE', { completed: true }],
    ['DELETE', {}],
    ['TEAM', { jobberUserIds: ['user-ada'] }],
  ] as const)("refuses %s on somebody else's visit, and writes nothing", async (kind, body) => {
    only('ada@example.test');
    const { service, prisma } = serviceSetup({ visit: visitOf('user-ben') });
    await expect(service.request(user(), VISIT, kind, body)).rejects.toMatchObject(GUARDED);
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a visit the named person shares with somebody else, and one nobody is on', async () => {
    only('ada@example.test');
    const shared = serviceSetup({ visit: visitOf('user-ada', 'user-ben') });
    await expect(shared.service.request(user(), VISIT, 'DETAILS', details)).rejects.toMatchObject(GUARDED);
    const empty = serviceSetup({ visit: visitOf() });
    await expect(empty.service.request(user(), VISIT, 'DETAILS', details)).rejects.toMatchObject(GUARDED);
    expect(shared.prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
    expect(empty.prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('lets the named person be put on a visit nobody is on, or taken off their own, and nobody else put on either', async () => {
    only('ada@example.test');
    const empty = serviceSetup({ visit: visitOf() });
    expect(await empty.service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-ada'] })).toMatchObject({ queued: true });
    const own = serviceSetup({ visit: visitOf('user-ada') });
    expect(await own.service.request(user(), VISIT, 'TEAM', { jobberUserIds: [] })).toMatchObject({ queued: true });

    const addsBen = serviceSetup({ visit: visitOf('user-ada') });
    await expect(addsBen.service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-ada', 'user-ben'] })).rejects.toMatchObject(GUARDED);
    const benOnEmpty = serviceSetup({ visit: visitOf() });
    await expect(benOnEmpty.service.request(user(), VISIT, 'TEAM', { jobberUserIds: ['user-ben'] })).rejects.toMatchObject(GUARDED);
    expect(addsBen.prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
    expect(benOnEmpty.prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('sends nothing for anybody when the name on it matches nobody', async () => {
    only('nobody@example.test');
    const { service, prisma } = serviceSetup({ visit: visitOf('user-ada') });
    await expect(service.request(user(), VISIT, 'DETAILS', details)).rejects.toMatchObject(GUARDED);
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('will not send a refused change again for a visit that is not theirs', async () => {
    only('ada@example.test');
    const { service, prisma } = serviceSetup({ visit: visitOf('user-ben') });
    await expect(service.retry(user(), VISIT, 'DETAILS')).rejects.toMatchObject(GUARDED);
    expect(prisma.jobberVisitChange.updateMany).not.toHaveBeenCalled();
  });

  it('does not touch test: a test change is kept for any visit, and still never sent', async () => {
    switches('test');
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'ada@example.test';
    const { service } = serviceSetup({ visit: visitOf('user-ben') });
    expect(await service.request(user(), VISIT, 'DETAILS', details)).toEqual({ kind: 'DETAILS', mode: 'test', queued: false });
  });

  it('is no guard at all with nobody named: live is for everyone, as before', async () => {
    only('  ,  ');
    const { service } = serviceSetup({ visit: visitOf('user-ben') });
    expect(await service.request(user(), VISIT, 'DETAILS', details)).toMatchObject({ queued: true });
  });

  /** The worker checks again on the line that sends: whose visit it is now, not when the change was queued. */
  const guardedWorker = (due: Array<Record<string, unknown>>, stored: unknown) => {
    const setup = workerSetup(due);
    setup.prisma.jobberVisitImport = { findFirst: jest.fn().mockResolvedValue(stored) };
    setup.prisma.$queryRaw = jest.fn().mockResolvedValue(PEOPLE);
    return setup;
  };

  it("the worker sends a change to the named person's visit", async () => {
    only('ada@example.test');
    const { worker, client, prisma } = guardedWorker([row({ kind: 'DETAILS', value: details })], visitOf('user-ada'));
    expect(await worker.run(ORG)).toMatchObject({ sent: 1, abandoned: 0 });
    expect(client.request).toHaveBeenCalledTimes(1);
    expect(prisma.jobberVisitImport.findFirst.mock.calls[0][0].where).toEqual({ organizationId: ORG, jobberVisitId: VISIT });
  });

  it('the worker gives up on a change whose visit became somebody else\'s, without calling Jobber', async () => {
    only('ada@example.test');
    const { worker, client, prisma } = guardedWorker([row({ kind: 'DETAILS', value: details })], visitOf('user-ben'));
    expect(await worker.run(ORG)).toMatchObject({ sent: 0, abandoned: 1 });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.jobberVisitChange.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'ABANDONED' });
  });

  it('the worker will not put anybody else on a visit, nor send for a visit it cannot read', async () => {
    only('ada@example.test');
    const addsBen = guardedWorker([row({ kind: 'TEAM', value: { jobberUserIds: ['user-ada', 'user-ben'] } })], visitOf('user-ada'));
    expect(await addsBen.worker.run(ORG)).toMatchObject({ sent: 0, abandoned: 1 });
    expect(addsBen.client.request).not.toHaveBeenCalled();

    const unread = guardedWorker([row({ kind: 'DETAILS', value: details })], null);
    expect(await unread.worker.run(ORG)).toMatchObject({ sent: 0, abandoned: 1 });
    expect(unread.client.request).not.toHaveBeenCalled();
  });

  it('the worker reads no visit and no people with nobody named', async () => {
    switches('live');
    const { worker, client, prisma } = guardedWorker([row({ kind: 'DETAILS', value: details })], visitOf('user-ben'));
    expect(await worker.run(ORG)).toMatchObject({ sent: 1 });
    expect(client.request).toHaveBeenCalledTimes(1);
    expect(prisma.jobberVisitImport.findFirst).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ worker */

function workerSetup(due: Array<Record<string, unknown>>, readBack: Record<string, unknown> | null = null) {
  const prisma: Record<string, any> = {
    jobberVisitChange: {
      findMany: jest.fn().mockResolvedValue(due),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    // The visit as the sync stored it when it was read back after a send.
    jobberVisitImport: { findFirst: jest.fn().mockResolvedValue(readBack ? { payload: readBack } : null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const client = { request: jest.fn().mockResolvedValue({}) };
  const sync = { syncVisit: jest.fn().mockResolvedValue({}) };
  const worker = new JobberVisitChangeWorker(prisma as never, client as never, sync as never);
  return { prisma, client, sync, worker };
}

const row = (over: Record<string, unknown>) => ({
  id: 'change-1',
  organizationId: ORG,
  jobberVisitId: VISIT,
  mode: 'LIVE',
  status: 'PENDING',
  attempts: 0,
  requestedById: user().id,
  updatedAt: new Date('2026-12-01T15:00:00.000Z'),
  ...over,
});

describe('the worker that sends to Jobber', () => {
  it.each([undefined, 'off', 'test'])('sends nothing, and reads nothing, with the switch at %p', async (value) => {
    switches(value);
    const { worker, prisma, client } = workerSetup([row({ kind: 'TEAM', value: { jobberUserIds: [] } })]);
    expect(await worker.run(ORG)).toEqual({ processed: 0, sent: 0, failed: 0, abandoned: 0 });
    expect(prisma.jobberVisitChange.findMany).not.toHaveBeenCalled();
    expect(client.request).not.toHaveBeenCalled();
  });

  it('selects LIVE rows only, so a test change is left behind at go-live', async () => {
    switches('live');
    const { worker, prisma } = workerSetup([]);
    await worker.run(ORG);
    expect(prisma.jobberVisitChange.findMany.mock.calls[0][0].where).toMatchObject({
      organizationId: ORG,
      mode: 'LIVE',
      status: { in: ['PENDING', 'FAILED'] },
    });
  });

  it('will not send a TEST row even if one were handed to it', async () => {
    switches('live');
    const { worker, client, prisma } = workerSetup([row({ mode: 'TEST', kind: 'TEAM', value: { jobberUserIds: [] } })]);
    const result = await worker.run(ORG);
    expect(client.request).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sent: 0, abandoned: 1 });
    expect(prisma.jobberVisitChange.updateMany.mock.calls[0][0].data.status).toBe('ABANDONED');
  });

  it('sends the whole team by Jobber id, and an empty list for nobody', async () => {
    switches('live');
    const { worker, client } = workerSetup([
      row({ kind: 'TEAM', value: { jobberUserIds: ['user-ada', 'user-ben'] } }),
      row({ id: 'change-2', jobberVisitId: 'visit-2', kind: 'TEAM', value: { jobberUserIds: [] } }),
    ]);
    await worker.run(ORG);
    expect(client.request.mock.calls[0][2]).toEqual({ visitId: VISIT, input: { assignedUserIds: ['user-ada', 'user-ben'] } });
    expect(client.request.mock.calls[1][2]).toEqual({ visitId: 'visit-2', input: { assignedUserIds: [] } });
  });

  it('sends a timed schedule with its times, and Anytime with none', async () => {
    switches('live');
    const { worker, client } = workerSetup([
      row({ kind: 'SCHEDULE', value: { startDate: '2026-12-03', endDate: '2026-12-03', startTime: '09:00', endTime: '10:30' } }),
      row({ id: 'change-2', kind: 'SCHEDULE', value: { startDate: '2026-12-03', endDate: '2026-12-05', startTime: null, endTime: null } }),
    ]);
    await worker.run(ORG);
    expect(client.request.mock.calls[0][2]).toEqual({
      id: VISIT,
      input: {
        startAt: { date: '2026-12-03', time: '09:00:00', timezone: 'America/Chicago' },
        endAt: { date: '2026-12-03', time: '10:30:00', timezone: 'America/Chicago' },
      },
    });
    expect(client.request.mock.calls[1][2]).toEqual({
      id: VISIT,
      input: {
        startAt: { date: '2026-12-03', timezone: 'America/Chicago' },
        endAt: { date: '2026-12-05', timezone: 'America/Chicago' },
      },
    });
  });

  // Schedule later (2026-12-21). Jobber's VisitEditScheduleInput is `startAt` and `endAt`, both optional, as its
  // schema read that day; whether a null clears the day is not in a schema, so the visit read back is what says.
  describe('Schedule later', () => {
    const later = { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null, later: true };

    it('sends Jobber no start and no end, reads the visit back once, and marks it sent when Jobber has it on no day', async () => {
      switches('live');
      const { worker, client, sync, prisma } = workerSetup([row({ kind: 'SCHEDULE', value: later })], payload({ startAt: null, endAt: null }));
      sync.syncVisit.mockResolvedValue({ visitsSeen: 1 });
      expect(await worker.run(ORG)).toMatchObject({ sent: 1, failed: 0, abandoned: 0 });
      expect(client.request.mock.calls[0][2]).toEqual({ id: VISIT, input: { startAt: null, endAt: null } });
      expect(client.request).toHaveBeenCalledTimes(1);
      expect(sync.syncVisit).toHaveBeenCalledTimes(1);
      expect(prisma.jobberVisitChange.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'SENT' });
    });

    it('gives up, and says so, when Jobber took the change and kept the visit on its day', async () => {
      switches('live');
      const { worker, prisma, client } = workerSetup([row({ kind: 'SCHEDULE', value: later })], payload());
      const sync = (worker as any).sync as { syncVisit: jest.Mock };
      sync.syncVisit.mockResolvedValue({ visitsSeen: 1 });
      expect(await worker.run(ORG)).toMatchObject({ sent: 0, abandoned: 1 });
      const data = prisma.jobberVisitChange.updateMany.mock.calls[0][0].data;
      expect(data.status).toBe('ABANDONED');
      expect(data.lastError).toMatch(/kept the visit on its day/);
      // Not sent again: another try would be answered the same.
      expect(client.request).toHaveBeenCalledTimes(1);
    });

    it('does not judge a visit it could not read back', async () => {
      switches('live');
      const unreadable = workerSetup([row({ kind: 'SCHEDULE', value: later })], payload());
      unreadable.sync.syncVisit.mockRejectedValue(new Error('Jobber is unreachable'));
      expect(await unreadable.worker.run(ORG)).toMatchObject({ sent: 1, abandoned: 0 });

      const gone = workerSetup([row({ kind: 'SCHEDULE', value: later })], payload());
      gone.sync.syncVisit.mockResolvedValue({ visitsSeen: 0 });
      expect(await gone.worker.run(ORG)).toMatchObject({ sent: 1, abandoned: 0 });
    });
  });

  it('sends the title and instructions, a completion, and a deletion', async () => {
    switches('live');
    const { worker, client, sync } = workerSetup([
      row({ kind: 'DETAILS', value: { title: 'New title', instructions: '' } }),
      row({ id: 'change-2', kind: 'COMPLETE', value: { completed: true } }),
      row({ id: 'change-3', kind: 'DELETE', value: {} }),
    ]);
    const result = await worker.run(ORG);
    expect(result).toMatchObject({ processed: 3, sent: 3 });
    expect(client.request.mock.calls[0][2]).toEqual({ id: VISIT, attributes: { title: 'New title', instructions: '' } });
    expect(client.request.mock.calls[1][2]).toEqual({ visitId: VISIT, input: { completedAt: '2026-12-01T15:00:00.000Z' } });
    expect(client.request.mock.calls[2][2]).toEqual({ visitIds: [VISIT] });
    // One mutation a change; the visit read back once each, and not after a deletion.
    expect(client.request).toHaveBeenCalledTimes(3);
    expect(sync.syncVisit.mock.calls).toEqual([
      [ORG, VISIT],
      [ORG, VISIT],
    ]);
  });

  it('marks a change sent only if nobody edited it meanwhile, and audits it', async () => {
    switches('live');
    const { worker, prisma } = workerSetup([row({ kind: 'COMPLETE', value: { completed: true } })]);
    await worker.run(ORG);
    const marked = prisma.jobberVisitChange.updateMany.mock.calls[0][0];
    expect(marked.where).toEqual({ id: 'change-1', updatedAt: new Date('2026-12-01T15:00:00.000Z') });
    expect(marked.data).toMatchObject({ status: 'SENT', attempts: 1, lastError: null });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'SCHEDULE_VISIT_CHANGE_SENT',
      entityId: VISIT,
      actorUserId: user().id,
    });
  });

  it("backs off when Jobber refuses, keeps Jobber's body out of the reason, and gives up at the sixth try", async () => {
    switches('live');
    const refused = { visitEditAssignedUsers: { userErrors: [{ message: 'secret provider words' }] } };
    const first = workerSetup([row({ kind: 'TEAM', value: { jobberUserIds: [] } })]);
    first.client.request.mockResolvedValue(refused);
    expect(await first.worker.run(ORG)).toMatchObject({ failed: 1, abandoned: 0 });
    const data = first.prisma.jobberVisitChange.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'FAILED', attempts: 1, lastError: 'Jobber rejected the change.' });
    expect(data.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(first.sync.syncVisit).not.toHaveBeenCalled();

    const last = workerSetup([row({ kind: 'TEAM', value: { jobberUserIds: [] }, attempts: 5, status: 'FAILED' })]);
    last.client.request.mockResolvedValue(refused);
    expect(await last.worker.run(ORG)).toMatchObject({ failed: 0, abandoned: 1 });
    expect(last.prisma.jobberVisitChange.updateMany.mock.calls[0][0].data.status).toBe('ABANDONED');
    expect(last.prisma.auditLog.create.mock.calls[0][0].data.action).toBe('SCHEDULE_VISIT_CHANGE_ABANDONED');
  });

  it('does not send a change twice because the visit could not be read back', async () => {
    switches('live');
    const { worker, sync, prisma } = workerSetup([row({ kind: 'COMPLETE', value: { completed: true } })]);
    sync.syncVisit.mockRejectedValue(new Error('Jobber is unreachable'));
    expect(await worker.run(ORG)).toMatchObject({ sent: 1, failed: 0 });
    expect(prisma.jobberVisitChange.updateMany).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------- laid over */

const people = new Map(PEOPLE.map((person) => [person.id, { jobberUserId: person.id, name: person.name, email: person.email }]));
const change = (kind: StoredVisitChange['kind'], value: unknown, over: Partial<StoredVisitChange> = {}): StoredVisitChange => ({
  jobberVisitId: VISIT,
  kind,
  mode: 'TEST',
  status: 'PENDING',
  value,
  lastError: null,
  updatedAt: new Date('2026-12-01T15:00:00.000Z'),
  ...over,
});

describe("the office's changes laid over Jobber's copy", () => {
  it('leaves the stored visit as Jobber sent it', () => {
    const stored = payload();
    const before = JSON.stringify(stored);
    layChanges(stored as never, [change('DETAILS', { title: 'Changed', instructions: 'Changed' })], people);
    expect(JSON.stringify(stored)).toBe(before);
  });

  it('shows the team, the title, the schedule and done as the office left them', () => {
    const laid = layChanges(
      payload() as never,
      [
        change('TEAM', { jobberUserIds: ['user-ben'] }),
        change('DETAILS', { title: 'Changed', instructions: 'New words' }),
        change('SCHEDULE', { startDate: '2026-12-03', endDate: '2026-12-03', startTime: '09:00', endTime: '10:30' }),
        change('COMPLETE', { completed: true }),
      ],
      people,
    );
    expect(laid.assignedUsers?.nodes.map((node) => node.email?.raw)).toEqual(['ben@example.test']);
    expect(laid.title).toBe('Changed');
    // 09:00 in Texas in December is 15:00 UTC.
    expect(laid.startAt).toBe('2026-12-03T15:00:00.000Z');
    expect(laid.allDay).toBe(false);
    expect(laid.completedAt).toBe('2026-12-01T15:00:00.000Z');
    expect(scheduleOf(laid)).toEqual({ startDate: '2026-12-03', endDate: '2026-12-03', startTime: '09:00', endTime: '10:30' });
  });

  it('shows a visit the office took the day off as having none, and reads one Jobber has on no day as Schedule later', () => {
    const laid = layChanges(
      payload() as never,
      [change('SCHEDULE', { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null, later: true })],
      people,
    );
    expect(laid.startAt).toBeNull();
    expect(laid.endAt).toBeNull();
    // The window opens on today's date with the box ticked: unticking it gives the visit that day.
    expect(scheduleOf(laid, '2026-12-21')).toEqual({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null, later: true });
  });

  it('reads a whole-day visit as Anytime', () => {
    expect(scheduleOf(payload() as never)).toEqual({
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      startTime: null,
      endTime: null,
    });
  });

  it('leaves out a stored change that no longer passes its schema', () => {
    const laid = layChanges(payload() as never, [change('DETAILS', { title: 7 })], people);
    expect(laid.title).toBe('12 Sample St - Zone 1 - General Maintenance');
  });

  it('says the worst of what is waiting, and why', () => {
    expect(pendingOf([])).toBeNull();
    expect(
      pendingOf([
        change('TEAM', {}, { mode: 'LIVE', status: 'PENDING' }),
        change('DELETE', {}, { mode: 'LIVE', status: 'FAILED', lastError: 'Jobber rejected the change.' }),
      ]),
    ).toEqual({
      mode: 'live',
      kinds: ['TEAM', 'DELETE'],
      status: 'FAILED',
      error: 'Jobber rejected the change.',
      deleted: true,
    });
  });
});

describe('the day with changes on it', () => {
  const technicians = [
    { id: 'tech-ada', displayName: 'Ada Example', email: 'ada@example.test' },
    { id: 'tech-ben', displayName: 'Ben Sample', email: 'ben@example.test' },
  ];
  const day = (visitPayload: unknown, pending: ReturnType<typeof pendingOf>, inspections: unknown[] = []) =>
    compareJobberDay({
      date: '2026-12-01',
      inspections: inspections as never,
      visits: [
        {
          jobberVisitId: VISIT,
          status: inspections.length ? 'IMPORTED' : 'SKIPPED_NOT_SYNCED',
          failureMessage: null,
          inspectionId: null,
          lastAttemptAt: null,
          payload: visitPayload as never,
          change: pending,
        },
      ],
      linkedElsewhere: new Map(),
      technicians,
      connection: null,
      pushesEnabled: false,
      scheduleEdits: 'test',
    });

  it('says which mode the windows are in, and off when nobody said', () => {
    expect(day(payload(), null).scheduleEdits).toBe('test');
    expect(
      compareJobberDay({
        date: '2026-12-01',
        inspections: [],
        visits: [],
        linkedElsewhere: new Map(),
        technicians,
        connection: null,
        pushesEnabled: false,
      }).scheduleEdits,
    ).toBe('off');
  });

  it("files other work under the team the office chose, and carries the change's tag", () => {
    const changes = [change('TEAM', { jobberUserIds: ['user-ben'] })];
    const result = day(layChanges(payload() as never, changes, people), pendingOf(changes));
    expect(result.otherWork[0]).toMatchObject({ technicianId: 'tech-ben', technicianIds: ['tech-ben'] });
    expect(result.otherWork[0]?.change).toMatchObject({ mode: 'test', kinds: ['TEAM'] });
  });

  it("draws an inspection's visit under the chosen team, not the inspection's own technician", () => {
    const changes = [change('TEAM', { jobberUserIds: ['user-ben'] })];
    const inspection = {
      id: 'inspection-1',
      status: 'SCHEDULED',
      inspectionType: 'OCCUPIED',
      scheduledStartAt: null,
      jobberVisitId: VISIT,
      property: '12 Sample St',
      technician: technicians[0],
      waitingKinds: [],
    };
    const result = day(layChanges(payload() as never, changes, people), pendingOf(changes), [inspection]);
    expect(result.rows[0]).toMatchObject({ technicianId: 'tech-ben', technicianIds: ['tech-ben'] });
    expect(result.rows[0]?.change?.kinds).toEqual(['TEAM']);
  });

  it('gives a visit the place the office dragged it to, not the one Jobber has', () => {
    const changes = [change('ORDER', { order: 2, over: 16 })];
    const result = day(layChanges(payload({ overrideOrder: 16 }) as never, changes, people), pendingOf(changes));
    expect(result.otherWork[0]).toMatchObject({ order: 2 });
    // Nothing is waiting to be sent, so the card carries no tag for it.
    expect(result.otherWork[0]?.change ?? null).toBeNull();
  });

  it('takes a visit moved to another day off this one', () => {
    const changes = [change('SCHEDULE', { startDate: '2026-12-04', endDate: '2026-12-04', startTime: null, endTime: null })];
    const result = day(layChanges(payload() as never, changes, people), pendingOf(changes));
    expect(result.otherWork).toEqual([]);
    expect(result.rows).toEqual([]);
  });
});

/**
 * The office, 2026-12-04, dragging cards up and down a person's Anytime list:
 * "when dragging the cards in calendar for route optimiziation, the map should
 * also change ... it follow the order of the card". The order is one more
 * change to a visit: kept here, laid over Jobber's, and sent when live.
 */
describe('a card dragged up or down the Anytime list', () => {
  const OTHER = 'visit-2';
  const two = () => {
    const setup = serviceSetup();
    setup.prisma.jobberVisitImport.findFirst.mockImplementation(async ({ where }: any) =>
      where.organizationId === ORG && [VISIT, OTHER].includes(where.jobberVisitId)
        ? { inspectionId: null, payload: payload({ id: where.jobberVisitId, overrideOrder: where.jobberVisitId === VISIT ? 4 : 9 }) }
        : null,
    );
    return setup;
  };
  const swapped = { visits: [{ jobberVisitId: VISIT, order: 9 }, { jobberVisitId: OTHER, order: 4 }] };

  it('saves the new place of every visit that moved, together, each audited with the place it had', async () => {
    switches('test');
    const { service, prisma, audits } = two();
    expect(await service.reorder(user(), swapped)).toEqual({ visits: 2, mode: 'test', queued: false });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.jobberVisitChange.upsert.mock.calls.map((call: any[]) => call[0].create)).toEqual([
      { organizationId: ORG, jobberVisitId: VISIT, kind: 'ORDER', mode: 'TEST', value: { order: 9, over: 4 }, requestedById: user().id },
      { organizationId: ORG, jobberVisitId: OTHER, kind: 'ORDER', mode: 'TEST', value: { order: 4, over: 9 }, requestedById: user().id },
    ]);
    expect(audits()).toHaveLength(2);
    expect(audits()[0]).toMatchObject({
      action: 'SCHEDULE_VISIT_CHANGE_REQUESTED',
      entityId: VISIT,
      actorUserId: user().id,
      metadata: { kind: 'ORDER', mode: 'TEST', value: { order: 9 }, replaced: { order: 4 } },
    });
  });

  it('saves none of them when one is not a visit of this organization, or the list is not an order', async () => {
    switches('test');
    const { service, prisma } = two();
    await expect(
      service.reorder(user(), { visits: [{ jobberVisitId: VISIT, order: 1 }, { jobberVisitId: 'visit-of-another', order: 2 }] }),
    ).rejects.toMatchObject({ code: 'JOBBER_VISIT_NOT_FOUND' });
    for (const body of [
      {},
      { visits: [] },
      { visits: [{ jobberVisitId: VISIT, order: 1.5 }] },
      { visits: [{ jobberVisitId: VISIT, order: -1 }] },
      { visits: [{ jobberVisitId: VISIT, order: 1 }, { jobberVisitId: VISIT, order: 2 }] },
    ])
      await expect(service.reorder(user(), body)).rejects.toMatchObject({ code: 'JOBBER_VISIT_CHANGE_INVALID' });
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  /** 2026-12-05: the first one sent came back "Jobber rejected the query". The order is this app's own from then on. */
  it('is refused while the switch is off; live it is saved for anybody, never queued, and the guard on what reaches Jobber does not apply', async () => {
    switches(undefined);
    const off = two();
    await expect(off.service.reorder(user(), swapped)).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_OFF' });

    switches('live');
    // Somebody else's visits, by the guard's list: nothing of this goes to Jobber, so it is not asked.
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'user-ben';
    const live = two();
    expect(await live.service.reorder(user(), swapped)).toEqual({ visits: 2, mode: 'live', queued: false });
    expect(live.prisma.jobberVisitChange.upsert).toHaveBeenCalledTimes(2);
  });

  it("gives way to Jobber's own order once somebody has dragged the visit there since", () => {
    const dragged = [change('ORDER', { order: 2, over: 16 })];
    // Jobber still has it where it was when the office dragged it here: the office's place stands.
    expect(layChanges(payload({ overrideOrder: 16 }) as never, dragged, people).overrideOrder).toBe(2);
    // Jobber has moved it since: Jobber's place is shown.
    expect(layChanges(payload({ overrideOrder: 5 }) as never, dragged, people).overrideOrder).toBe(5);
    // One with no place in Jobber when it was dragged, and still none.
    expect(layChanges(payload() as never, [change('ORDER', { order: 2, over: null })], people).overrideOrder).toBe(2);
    // One saved before Jobber's place was kept with it: Jobber refused those, and Jobber's order is shown.
    expect(layChanges(payload({ overrideOrder: 16 }) as never, [change('ORDER', { order: 2 })], people).overrideOrder).toBe(16);
  });

  it('says nothing is waiting for a visit whose only change is its place, and still says so for its other changes', () => {
    expect(pendingOf([change('ORDER', { order: 2 }, { mode: 'LIVE', status: 'ABANDONED', lastError: 'Jobber rejected the query.' })])).toBeNull();
    expect(
      pendingOf([change('ORDER', { order: 2 }, { mode: 'LIVE', status: 'ABANDONED' }), change('TEAM', {}, { mode: 'LIVE', status: 'PENDING' })]),
    ).toMatchObject({ kinds: ['TEAM'], status: 'PENDING' });
  });

  it("is laid over Jobber's order, which is where the calendar and the map read the day's order from", () => {
    const stored: Record<string, unknown> = payload({ overrideOrder: 16 });
    expect(layChanges(stored as never, [change('ORDER', { order: 2, over: 16 })], people).overrideOrder).toBe(2);
    expect(stored.overrideOrder).toBe(16);
  });

  it('is never sent to Jobber: the worker does not select it, and gives up on one handed to it without calling Jobber', async () => {
    switches('live');
    const { worker, client, prisma } = workerSetup([row({ kind: 'ORDER', value: { order: 9 } })]);
    expect(await worker.run(ORG)).toMatchObject({ processed: 1, sent: 0, abandoned: 1 });
    expect(prisma.jobberVisitChange.findMany.mock.calls[0][0].where).toMatchObject({ mode: 'LIVE', kind: { not: 'ORDER' } });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('is not sent from a test, whatever the switch says later', async () => {
    switches('live');
    const { worker, client } = workerSetup([row({ mode: 'TEST', kind: 'ORDER', value: { order: 9 } })]);
    expect(await worker.run(ORG)).toMatchObject({ sent: 0, abandoned: 1 });
    expect(client.request).not.toHaveBeenCalled();
  });
});
