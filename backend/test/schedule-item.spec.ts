import { Prisma } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { ScheduleItemService } from '../src/integrations/jobber/schedule-item.service';

/**
 * Tasks and events made on the Schedule (2026-12-01). The app's own records:
 * made only under the switch, kept to the organization and to the mode they
 * were made in, one item a press of Save, and never anything to do with an
 * inspection or with Jobber.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const OTHER_ORG = '10000000-0000-4000-8000-000000000009';
const ADA = '30000000-0000-4000-8000-000000000001';
const BEN = '30000000-0000-4000-8000-000000000002';
const KEY = '40000000-0000-4000-8000-000000000001';
const ITEM = '50000000-0000-4000-8000-000000000001';

function user(organizationId = ORG): AuthenticatedUser {
  return {
    id: '10000000-0000-4000-8000-000000000002',
    authUserId: 'auth-office',
    organizationId,
    displayName: 'Office',
    roles: [UserRole.PROPERTY_ADMIN],
    permissions: ['inspections:manage'],
    mustChangePassword: false,
    principalType: 'USER',
  } as AuthenticatedUser;
}

const saved = { ...process.env };
const edits = (value: string | undefined) => {
  if (value === undefined) delete process.env.JOBBER_SCHEDULE_EDITS;
  else process.env.JOBBER_SCHEDULE_EDITS = value;
};
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});

const stored = (over: Record<string, unknown> = {}) => ({
  id: ITEM,
  organizationId: ORG,
  kind: 'TASK',
  mode: 'TEST',
  title: 'Deliver the tall ladder',
  details: '',
  day: new Date('2026-12-01T00:00:00.000Z'),
  startTime: null,
  durationMinutes: 60,
  technicianIds: [ADA],
  completedAt: null,
  requestKey: KEY,
  ...over,
});

const BUILDING = '60000000-0000-4000-8000-000000000001';

function setup({ existing = null as Record<string, unknown> | null, rows = [] as Array<Record<string, unknown>> } = {}) {
  const prisma: Record<string, any> = {
    scheduleItem: {
      findFirst: jest.fn().mockResolvedValue(existing),
      findMany: jest.fn().mockResolvedValue(rows),
      create: jest.fn(async ({ data }: any) => stored({ ...data })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    userProfile: {
      findMany: jest.fn().mockResolvedValue([
        { id: ADA, displayName: 'Ada Example' },
        { id: BEN, displayName: 'Ben Sample' },
      ]),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    propertywareBuilding: {
      findFirst: jest.fn().mockResolvedValue({
        id: BUILDING,
        name: '12 Sample St',
        addressLine1: '12 Sample St',
        addressLine2: null,
        city: 'Testville',
        state: 'TX',
        postalCode: '00000',
      }),
    },
    inspection: { create: jest.fn(), update: jest.fn() },
    jobberOutboundTask: { create: jest.fn(), upsert: jest.fn() },
    jobberVisitChange: { upsert: jest.fn() },
  };
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const service = new ScheduleItemService(prisma as never);
  const audits = () => prisma.auditLog.create.mock.calls.map((call: any[]) => call[0].data);
  return { prisma, service, audits };
}

const task = (over: Record<string, unknown> = {}) => ({
  requestKey: KEY,
  kind: 'TASK',
  title: '  Deliver the tall ladder ',
  details: '',
  date: '2026-12-01',
  startTime: null,
  durationHours: 1,
  technicianIds: [ADA],
  ...over,
});

describe('with the switch off', () => {
  it.each([undefined, 'off', 'true'])('refuses to make, tick or delete anything (%p), and reads none', async (value) => {
    edits(value);
    const { service, prisma } = setup({ rows: [stored()] });
    await expect(service.create(user(), task())).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_OFF' });
    await expect(service.complete(user(), ITEM, { completed: true })).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_OFF' });
    await expect(service.remove(user(), ITEM)).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_OFF' });
    expect(await service.forDay(ORG, '2026-12-01', new Map())).toEqual([]);
    expect(prisma.scheduleItem.create).not.toHaveBeenCalled();
    expect(prisma.scheduleItem.findMany).not.toHaveBeenCalled();
  });
});

describe('making a task', () => {
  beforeEach(() => edits('test'));

  it('saves it for the organization in the mode the switch is at, and audits who', async () => {
    const { service, prisma, audits } = setup();
    const made = await service.create(user(), task({ startTime: '09:30', durationHours: 1.5 }));
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG,
      kind: 'TASK',
      mode: 'TEST',
      title: 'Deliver the tall ladder',
      day: new Date('2026-12-01T00:00:00.000Z'),
      startTime: '09:30',
      durationMinutes: 90,
      technicianIds: [ADA],
      requestKey: KEY,
      createdById: user().id,
    });
    expect(made).toMatchObject({
      kind: 'TASK',
      date: '2026-12-01',
      // 09:30 in Texas in December is 15:30 UTC.
      startAt: '2026-12-01T15:30:00.000Z',
      durationMinutes: 90,
      team: [{ technicianId: ADA, name: 'Ada Example' }],
      completed: false,
      mode: 'test',
    });
    expect(audits()[0]).toMatchObject({ action: 'SCHEDULE_ITEM_CREATED', entityType: 'ScheduleItem', actorUserId: user().id });
  });

  /** The office, 2026-12-03, of the Task tab: "add address here". */
  it("keeps where it is: this organization's property, and its address as the server reads it -- never one from the browser", async () => {
    edits('test');
    const { service, prisma, audits } = setup();
    const made = await service.create(user(), task({ propertywareBuildingId: BUILDING, address: '1 Made Up Rd' }));

    expect(prisma.propertywareBuilding.findFirst.mock.calls[0][0].where).toEqual({ id: BUILDING, organizationId: ORG });
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({
      propertywareBuildingId: BUILDING,
      address: '12 Sample St, Testville, TX 00000',
    });
    expect(made).toMatchObject({ address: '12 Sample St, Testville, TX 00000', buildingId: BUILDING });
    expect(audits()[0].metadata).toMatchObject({ propertywareBuildingId: BUILDING });
  });

  it('needs no address, and reads no property for a task without one', async () => {
    edits('test');
    const { service, prisma } = setup();
    const made = await service.create(user(), task());
    expect(prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({ propertywareBuildingId: null, address: null });
    expect(made.address).toBeNull();
  });

  it("refuses a property that is not this organization's, and an address on an event, and saves nothing", async () => {
    edits('test');
    const foreign = setup();
    foreign.prisma.propertywareBuilding.findFirst.mockResolvedValue(null);
    await expect(foreign.service.create(user(), task({ propertywareBuildingId: BUILDING }))).rejects.toMatchObject({ code: 'PROPERTY_NOT_FOUND' });
    expect(foreign.prisma.scheduleItem.create).not.toHaveBeenCalled();

    const event = setup();
    await expect(
      event.service.create(user(), task({ kind: 'EVENT', technicianIds: [], propertywareBuildingId: BUILDING })),
    ).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    expect(event.prisma.scheduleItem.create).not.toHaveBeenCalled();
  });

  it('makes one item for one press of Save: the same key again returns the first', async () => {
    const { service, prisma } = setup({ existing: stored() });
    const again = await service.create(user(), task());
    expect(again.id).toBe(ITEM);
    expect(prisma.scheduleItem.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('gives back the one that won when two presses arrive together', async () => {
    const { service, prisma } = setup();
    prisma.scheduleItem.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(stored());
    prisma.scheduleItem.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }),
    );
    expect((await service.create(user(), task())).id).toBe(ITEM);
  });

  it('is nothing to do with an inspection or with Jobber', async () => {
    edits('live');
    const { service, prisma } = setup();
    await service.create(user(), task());
    expect(prisma.scheduleItem.create.mock.calls[0][0].data.mode).toBe('LIVE');
    expect(prisma.inspection.create).not.toHaveBeenCalled();
    expect(prisma.jobberOutboundTask.create).not.toHaveBeenCalled();
    expect(prisma.jobberOutboundTask.upsert).not.toHaveBeenCalled();
    expect(prisma.jobberVisitChange.upsert).not.toHaveBeenCalled();
  });

  it('asks for the technicians of this organization only, and refuses anybody else', async () => {
    const { service, prisma } = setup();
    await expect(
      service.create(user(), task({ technicianIds: ['30000000-0000-4000-8000-0000000000ff'] })),
    ).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_PERSON_UNKNOWN' });
    expect(prisma.userProfile.findMany.mock.calls[0][0].where).toMatchObject({
      isActive: true,
      memberships: { some: { organizationId: ORG, role: 'INSPECTION_TECHNICIAN' } },
    });
    expect(prisma.scheduleItem.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no title', { title: '   ' }],
    ['no duration', { durationHours: 0 }],
    ['more than a day', { durationHours: 25 }],
    ['an odd number of minutes', { durationHours: 1.1 }],
    ['a time that is not a time', { startTime: '9am' }],
    ['a day that is not a day', { date: '12/01/2026' }],
    ['the same person twice', { technicianIds: [ADA, ADA] }],
    ['a key that is not a key', { requestKey: 'again' }],
    ['a kind it does not have', { kind: 'JOB' }],
  ])('refuses %s', async (_name, over) => {
    const { service, prisma } = setup();
    await expect(service.create(user(), task(over))).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    expect(prisma.scheduleItem.create).not.toHaveBeenCalled();
  });
});

describe('an event', () => {
  beforeEach(() => edits('test'));

  it('is for everyone: nobody can be assigned to it', async () => {
    const { service, prisma } = setup();
    await expect(service.create(user(), task({ kind: 'EVENT', technicianIds: [ADA] }))).rejects.toMatchObject({
      code: 'SCHEDULE_ITEM_INVALID',
    });
    const made = await service.create(user(), task({ kind: 'EVENT', title: 'Team meeting', technicianIds: [] }));
    expect(made).toMatchObject({ kind: 'EVENT', team: [] });
    expect(prisma.scheduleItem.create).toHaveBeenCalledTimes(1);
  });
});

describe('ticking and deleting', () => {
  beforeEach(() => edits('test'));

  it('touches only an item of this organization made in this mode', async () => {
    const { service, prisma, audits } = setup({ existing: stored() });
    await service.complete(user(), ITEM, { completed: true });
    await service.remove(user(), ITEM);
    for (const call of [prisma.scheduleItem.updateMany.mock.calls[0][0], prisma.scheduleItem.deleteMany.mock.calls[0][0]])
      expect(call.where).toEqual({ id: ITEM, organizationId: ORG, mode: 'TEST' });
    expect(audits().map((audit: any) => audit.action)).toEqual(['SCHEDULE_ITEM_COMPLETED', 'SCHEDULE_ITEM_DELETED']);
  });

  it('is 404 for an item that is not there for this organization', async () => {
    const { service, prisma } = setup({ existing: null });
    prisma.scheduleItem.updateMany.mockResolvedValue({ count: 0 });
    const stranger = user(OTHER_ORG);
    await expect(service.complete(stranger, ITEM, { completed: true })).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_NOT_FOUND' });
    await expect(service.remove(stranger, ITEM)).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_NOT_FOUND' });
    expect(prisma.scheduleItem.updateMany.mock.calls[0][0].where.organizationId).toBe(OTHER_ORG);
    expect(prisma.scheduleItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("a day's tasks and events", () => {
  it('reads the organization, the day and the mode the switch is at -- so test items are left behind at go-live', async () => {
    edits('live');
    const { service, prisma } = setup({ rows: [stored({ mode: 'LIVE' })] });
    const items = await service.forDay(ORG, '2026-12-01', new Map([[ADA, 'Ada Example']]));
    expect(prisma.scheduleItem.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG,
      mode: 'LIVE',
      day: new Date('2026-12-01T00:00:00.000Z'),
    });
    expect(items).toEqual([
      {
        id: ITEM,
        kind: 'TASK',
        title: 'Deliver the tall ladder',
        details: '',
        date: '2026-12-01',
        startAt: null,
        durationMinutes: 60,
        team: [{ technicianId: ADA, name: 'Ada Example' }],
        completed: false,
        address: null,
        buildingId: null,
        mode: 'live',
      },
    ]);
    // Everyone on it was already named: nobody else is looked up.
    expect(prisma.userProfile.findMany).not.toHaveBeenCalled();
  });
});
