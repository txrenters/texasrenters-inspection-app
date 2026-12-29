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
    scheduleItemPhoto: { findFirst: jest.fn().mockResolvedValue(null) },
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
  // Where a task's photographs are kept (2026-12-08).
  const storage = { delete: jest.fn().mockResolvedValue(undefined), get: jest.fn().mockResolvedValue(Buffer.from('a photograph')) };
  const service = new ScheduleItemService(prisma as never, storage as never);
  const audits = () => prisma.auditLog.create.mock.calls.map((call: any[]) => call[0].data);
  return { prisma, service, audits, storage };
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
    // Looked for in the stranger's own organization, found in none, and nothing is written.
    expect(prisma.scheduleItem.findFirst.mock.calls[0][0].where.organizationId).toBe(OTHER_ORG);
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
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
        place: null,
        mode: 'live',
        // Made before 2026-12-08: no photograph asked of it, and no clock.
        photoRequired: false,
        trackTime: false,
        startedAt: null,
        completedAt: null,
        photos: [],
      },
    ]);
    // Everyone on it was already named: nobody else is looked up.
    expect(prisma.userProfile.findMany).not.toHaveBeenCalled();
  });
});

/**
 * The office, 2026-12-08: "it requires a photo evidence on this task too, add
 * an option to track time too, just a checkbox".
 */
describe('a task since it needs a photograph, and can have its time tracked', () => {
  beforeEach(() => edits('live'));

  const PHOTO = '70000000-0000-4000-8000-000000000001';
  const held = (photos: number, over: Record<string, unknown> = {}) =>
    stored({ mode: 'LIVE', photoRequired: true, _count: { photos }, ...over });

  // The office, 2026-12-29: "can we make it like not photo required ... just add task complete".
  it('asks no photograph of a task it makes, nor of an event', async () => {
    const { service, prisma, audits } = setup();
    await service.create(user(), task());
    await service.create(user(), task({ kind: 'EVENT', technicianIds: [], requestKey: '40000000-0000-4000-8000-000000000002' }));
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({ kind: 'TASK', photoRequired: false, trackTime: false });
    expect(prisma.scheduleItem.create.mock.calls[1][0].data).toMatchObject({ kind: 'EVENT', photoRequired: false, trackTime: false });
    expect(audits()[0].metadata).toMatchObject({ photoRequired: false, trackTime: false });
  });

  it('tracks a task\'s time when the box is ticked, and refuses the box on an event', async () => {
    const { service, prisma } = setup();
    const made = await service.create(user(), task({ trackTime: true }));
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({ trackTime: true });
    expect(made).toMatchObject({ trackTime: true, photoRequired: false, startedAt: null, photos: [] });

    await expect(
      service.create(user(), task({ kind: 'EVENT', technicianIds: [], trackTime: true })),
    ).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    expect(prisma.scheduleItem.create).toHaveBeenCalledTimes(1);
  });

  it('refuses the office\'s own tick while there is no photograph, and writes nothing', async () => {
    const { service, prisma } = setup({ existing: held(0) });
    await expect(service.complete(user(), ITEM, { completed: true })).rejects.toMatchObject({
      status: 409,
      code: 'SCHEDULE_ITEM_PHOTO_NEEDED',
    });
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('takes the tick once there is one, and says who ticked it', async () => {
    const { service, prisma, audits } = setup({ existing: held(1) });
    await expect(service.complete(user(), ITEM, { completed: true })).resolves.toEqual({ completed: true });
    expect(prisma.scheduleItem.updateMany.mock.calls[0][0].data).toEqual({ completedAt: expect.any(Date), completedById: user().id });
    expect(audits()[0]).toMatchObject({ action: 'SCHEDULE_ITEM_COMPLETED', actorUserId: user().id });
  });

  it('still ticks a task made before the rule, which has no photograph to show', async () => {
    const { service, prisma } = setup({ existing: held(0, { photoRequired: false }) });
    await expect(service.complete(user(), ITEM, { completed: true })).resolves.toEqual({ completed: true });
    expect(prisma.scheduleItem.updateMany).toHaveBeenCalledTimes(1);
  });

  it('keeps the time a technician completed it at when the office ticks it again', async () => {
    const { service, prisma } = setup({ existing: held(1, { completedAt: new Date('2026-12-08T15:40:00.000Z') }) });
    await expect(service.complete(user(), ITEM, { completed: true })).resolves.toEqual({ completed: true });
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('opens a completed task again, photograph or none, and clears who completed it', async () => {
    const { service, prisma, audits } = setup({ existing: held(0, { completedAt: new Date('2026-12-08T15:40:00.000Z') }) });
    await expect(service.complete(user(), ITEM, { completed: false })).resolves.toEqual({ completed: false });
    expect(prisma.scheduleItem.updateMany.mock.calls[0][0].data).toEqual({ completedAt: null, completedById: null });
    expect(audits()[0].action).toBe('SCHEDULE_ITEM_REOPENED');
  });

  it('takes a deleted task\'s stored photographs away with it, after the delete has held', async () => {
    const { service, prisma, storage, audits } = setup({
      existing: stored({ mode: 'LIVE', photos: [{ storageKey: 'org/schedule-tasks/a.jpg' }, { storageKey: 'org/schedule-tasks/b.jpg' }] }),
    });
    await service.remove(user(), ITEM);
    expect(prisma.scheduleItem.deleteMany).toHaveBeenCalledTimes(1);
    expect(storage.delete.mock.calls.map((call: any[]) => call[0])).toEqual(['org/schedule-tasks/a.jpg', 'org/schedule-tasks/b.jpg']);
    expect(audits()[0].metadata).toMatchObject({ photos: 2 });
  });

  it('leaves the stored photographs alone when the delete did not happen', async () => {
    const { service, prisma, storage } = setup({ existing: stored({ mode: 'LIVE', photos: [{ storageKey: 'org/schedule-tasks/a.jpg' }] }) });
    prisma.scheduleItem.deleteMany.mockRejectedValue(new Error('database is away'));
    await expect(service.remove(user(), ITEM)).rejects.toThrow('database is away');
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('shows a day\'s task with its photographs, who took each, and its clock', async () => {
    const { service, prisma } = setup({
      rows: [
        stored({
          mode: 'LIVE',
          photoRequired: true,
          trackTime: true,
          startedAt: new Date('2026-12-08T15:02:00.000Z'),
          completedAt: new Date('2026-12-08T15:40:00.000Z'),
          photos: [{ id: PHOTO, createdAt: new Date('2026-12-08T15:39:00.000Z'), takenById: BEN }],
        }),
      ],
    });
    prisma.userProfile.findMany.mockResolvedValue([{ id: BEN, displayName: 'Ben Sample' }]);
    const [item] = await service.forDay(ORG, '2026-12-01', new Map([[ADA, 'Ada Example']]));
    expect(prisma.scheduleItem.findMany.mock.calls[0][0].include).toEqual({
      photos: { select: { id: true, createdAt: true, takenById: true }, orderBy: { createdAt: 'asc' } },
    });
    expect(item).toMatchObject({
      completed: true,
      photoRequired: true,
      trackTime: true,
      startedAt: '2026-12-08T15:02:00.000Z',
      completedAt: '2026-12-08T15:40:00.000Z',
      photos: [{ id: PHOTO, takenAt: '2026-12-08T15:39:00.000Z', takenBy: 'Ben Sample' }],
    });
    // Whoever photographed it is named though they are not on the task: looked up in this organization only.
    expect(prisma.userProfile.findMany.mock.calls[0][0].where).toEqual({ id: { in: [BEN] }, memberships: { some: { organizationId: ORG } } });
  });

  it('opens a photograph only of a task of this organization in this mode', async () => {
    const { service, prisma, storage } = setup();
    await expect(service.photoContent(user(), ITEM, PHOTO)).rejects.toMatchObject({ status: 404, code: 'SCHEDULE_ITEM_PHOTO_NOT_FOUND' });
    expect(prisma.scheduleItemPhoto.findFirst.mock.calls[0][0].where).toEqual({
      id: PHOTO,
      scheduleItemId: ITEM,
      organizationId: ORG,
      item: { organizationId: ORG, mode: 'LIVE' },
    });
    expect(storage.get).not.toHaveBeenCalled();

    prisma.scheduleItemPhoto.findFirst.mockResolvedValue({ id: PHOTO, storageKey: 'org/schedule-tasks/a.jpg', mimeType: 'image/jpeg' });
    await expect(service.photoContent(user(), ITEM, PHOTO)).resolves.toMatchObject({ mimeType: 'image/jpeg' });
    expect(storage.get).toHaveBeenCalledWith('org/schedule-tasks/a.jpg');
  });
});

// The office, 2026-12-23: "why i cant drag task cards here?" -- there was nothing to move a task with.
describe('a task dragged on the Schedule', () => {
  beforeEach(() => edits('test'));

  it('goes from the person it was picked up from to the one it is dropped on, and says what it was', async () => {
    const { service, prisma, audits } = setup({ existing: stored() });
    await expect(service.move(user(), ITEM, { from: ADA, to: BEN })).resolves.toEqual({ moved: true });
    const call = prisma.scheduleItem.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: ITEM, organizationId: ORG, mode: 'TEST', completedAt: null });
    expect(call.data.technicianIds).toEqual([BEN]);
    expect(audits()[0]).toMatchObject({
      action: 'SCHEDULE_ITEM_MOVED',
      entityId: ITEM,
      metadata: { before: { technicianIds: [ADA] }, after: { technicianIds: [BEN], date: '2026-12-01', startTime: null } },
    });
  });

  it('keeps the others on a task several people share, and is nobody\'s on Unassigned', async () => {
    const shared = setup({ existing: stored({ technicianIds: [ADA, BEN] }) });
    await shared.service.move(user(), ITEM, { from: ADA, to: null });
    expect(shared.prisma.scheduleItem.updateMany.mock.calls[0][0].data.technicianIds).toEqual([BEN]);

    const taken = setup({ existing: stored({ technicianIds: [] }) });
    await taken.service.move(user(), ITEM, { from: null, to: BEN });
    expect(taken.prisma.scheduleItem.updateMany.mock.calls[0][0].data.technicianIds).toEqual([BEN]);
  });

  it('takes another day and another time of day, and writes nothing when let go where it was', async () => {
    const { service, prisma, audits } = setup({ existing: stored() });
    await service.move(user(), ITEM, { date: '2026-12-03', startTime: '09:30' });
    expect(prisma.scheduleItem.updateMany.mock.calls[0][0].data).toMatchObject({ day: new Date('2026-12-03T00:00:00.000Z'), startTime: '09:30', technicianIds: [ADA] });

    await expect(service.move(user(), ITEM, { date: '2026-12-01', startTime: null, from: ADA, to: ADA })).resolves.toEqual({ moved: false });
    expect(prisma.scheduleItem.updateMany).toHaveBeenCalledTimes(1);
    expect(audits()).toHaveLength(1);
  });

  it('refuses a completed task, an event given to a person, somebody who is not a technician here, and nothing to do', async () => {
    const done = setup({ existing: stored({ completedAt: new Date('2026-12-01T18:00:00.000Z') }) });
    await expect(done.service.move(user(), ITEM, { to: BEN, from: ADA })).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_COMPLETED' });
    expect(done.prisma.scheduleItem.updateMany).not.toHaveBeenCalled();

    const event = setup({ existing: stored({ kind: 'EVENT', technicianIds: [] }) });
    await expect(event.service.move(user(), ITEM, { from: null, to: BEN })).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });

    const stranger = setup({ existing: stored() });
    await expect(stranger.service.move(user(), ITEM, { from: ADA, to: '30000000-0000-4000-8000-000000000099' })).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_PERSON_UNKNOWN' });
    await expect(stranger.service.move(user(), ITEM, {})).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    expect(stranger.prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
  });

  it('is 404 for a task of another organization or another mode, and refused with the switch off', async () => {
    const { service } = setup({ existing: null });
    await expect(service.move(user(OTHER_ORG), ITEM, { date: '2026-12-03' })).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_NOT_FOUND' });
    edits(undefined);
    await expect(service.move(user(), ITEM, { date: '2026-12-03' })).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_OFF' });
  });
});

// The office, 2026-12-29, of a "Pick up Materials" task at a Home Depot whose address was typed with two
// digits swapped: "is there a way we can get all location of home depot". The store is public; ids invented.
describe('a task at a supply store', () => {
  const STORE = '70000000-0000-4000-8000-000000000001';
  const row = {
    id: STORE,
    name: 'The Home Depot',
    addressLine1: '18251 Gulf Freeway',
    city: 'Webster',
    state: 'TX',
    postalCode: '77598',
    phone: '+1 281-488-2274',
    latitude: new Prisma.Decimal('29.557247'),
    longitude: new Prisma.Decimal('-95.153021'),
  };
  const withStores = (found: typeof row | null = row) => {
    const made = setup();
    made.prisma.supplyStore = { findFirst: jest.fn().mockResolvedValue(found), findMany: jest.fn().mockResolvedValue(found ? [found] : []) };
    return made;
  };
  beforeEach(() => edits('test'));

  it("keeps the store's address and place as the server reads them from this organization's list -- never from the browser", async () => {
    const { service, prisma, audits } = withStores();
    const made = await service.create(user(), task({ supplyStoreId: STORE, address: '18521 Gulf Freeway', place: { latitude: 1, longitude: 1 } }));

    expect(prisma.supplyStore.findFirst.mock.calls[0][0].where).toEqual({ id: STORE, organizationId: ORG });
    expect(prisma.scheduleItem.create.mock.calls[0][0].data).toMatchObject({
      supplyStoreId: STORE,
      propertywareBuildingId: null,
      address: 'The Home Depot, 18251 Gulf Freeway, Webster, TX 77598',
    });
    expect(made).toMatchObject({
      address: 'The Home Depot, 18251 Gulf Freeway, Webster, TX 77598',
      buildingId: null,
      place: { latitude: 29.557247, longitude: -95.153021 },
    });
    expect(audits()[0].metadata).toMatchObject({ supplyStoreId: STORE });
  });

  it("refuses a store that is not on this organization's list, a store with a property, and a store on an event, and saves nothing", async () => {
    const foreign = withStores(null);
    await expect(foreign.service.create(user(), task({ supplyStoreId: STORE }))).rejects.toMatchObject({ code: 'SUPPLY_STORE_NOT_FOUND' });
    expect(foreign.prisma.scheduleItem.create).not.toHaveBeenCalled();

    const both = withStores();
    await expect(both.service.create(user(), task({ supplyStoreId: STORE, propertywareBuildingId: BUILDING }))).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    const event = withStores();
    await expect(event.service.create(user(), task({ kind: 'EVENT', technicianIds: [], supplyStoreId: STORE }))).rejects.toMatchObject({ code: 'SCHEDULE_ITEM_INVALID' });
    expect(both.prisma.scheduleItem.create).not.toHaveBeenCalled();
    expect(event.prisma.scheduleItem.create).not.toHaveBeenCalled();
  });

  it("lists this organization's stores for the picker, with each one's place as numbers", async () => {
    const { service, prisma } = withStores();
    expect(await service.stores(ORG)).toEqual([{ ...row, latitude: 29.557247, longitude: -95.153021 }]);
    expect(prisma.supplyStore.findMany.mock.calls[0][0].where).toEqual({ organizationId: ORG });
  });

  it('has no place of its own when it is at a property, or nowhere', async () => {
    const { service } = setup();
    expect((await service.create(user(), task())).place).toBeNull();
    expect((await service.create(user(), task({ propertywareBuildingId: BUILDING }))).place).toBeNull();
  });
});
