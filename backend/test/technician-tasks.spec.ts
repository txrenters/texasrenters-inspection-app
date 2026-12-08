import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Prisma } from '@prisma/client';
import { taskBlocker, taskClockTime, taskTrackedMinutes, UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianTasksService } from '../src/technician/technician-tasks.service';

/**
 * The Schedule's tasks on the phone of whoever they are for (2026-12-08).
 *
 * The office: "it requires a photo evidence on this task too, add an option to
 * track time too ... when enable it should be the same as the regular job time
 * tracking". A task was a note on the office's calendar that reached nobody.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const ADA = '30000000-0000-4000-8000-000000000001';
const BEN = '30000000-0000-4000-8000-000000000002';
const TASK = '50000000-0000-4000-8000-000000000001';
const PHOTO = '70000000-0000-4000-8000-000000000001';
const KEY = 'photo-key-0001';

const ada = {
  id: ADA,
  authUserId: 'auth-ada',
  organizationId: ORG,
  displayName: 'Ada Example',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  principalType: 'USER',
} as unknown as AuthenticatedUser;

const saved = { ...process.env };
const edits = (value: string | undefined) => {
  if (value === undefined) delete process.env.JOBBER_SCHEDULE_EDITS;
  else process.env.JOBBER_SCHEDULE_EDITS = value;
};
beforeEach(() => edits('live'));
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  jest.useRealTimers();
});

const stored = (over: Record<string, unknown> = {}) => ({
  id: TASK,
  organizationId: ORG,
  kind: 'TASK',
  mode: 'LIVE',
  title: 'Deliver the tall ladder',
  details: 'Leave it in the garage.',
  day: new Date('2026-12-08T00:00:00.000Z'),
  startTime: '09:30',
  durationMinutes: 60,
  technicianIds: [ADA, BEN],
  propertywareBuildingId: null,
  address: null,
  photoRequired: true,
  trackTime: true,
  startedAt: null,
  startedById: null,
  completedAt: null,
  completedById: null,
  photos: [] as Array<{ id: string; createdAt: Date; takenById: string | null }>,
  ...over,
});

const aPhoto = { id: PHOTO, createdAt: new Date('2026-12-08T15:39:00.000Z'), takenById: ADA };

function setup(task: Record<string, unknown> | null = stored()) {
  let current = task;
  const prisma: Record<string, any> = {
    scheduleItem: {
      findFirst: jest.fn(async () => current),
      findMany: jest.fn(async () => (current ? [current] : [])),
      updateMany: jest.fn(async ({ data }: any) => {
        current = { ...current, ...data };
        return { count: 1 };
      }),
    },
    scheduleItemPhoto: {
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn(async () => ((current?.photos as unknown[]) ?? []).length),
      create: jest.fn(async ({ data }: any) => {
        current = { ...current, photos: [...((current?.photos as unknown[]) ?? []), { id: data.id, createdAt: new Date(), takenById: data.takenById }] };
        return data;
      }),
    },
    userProfile: {
      findMany: jest.fn().mockResolvedValue([
        { id: ADA, displayName: 'Ada Example' },
        { id: BEN, displayName: 'Ben Sample' },
      ]),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn().mockResolvedValue([{ locked: '' }]),
  };
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const storage = {
    putFromFile: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(Buffer.from('a photograph')),
  };
  const service = new TechnicianTasksService(prisma as never, storage as never);
  const audits = () => prisma.auditLog.create.mock.calls.map((call: any[]) => call[0].data);
  return { prisma, storage, service, audits };
}

/** A photograph as multer spools it: a real file, so its removal can be seen. */
function spooled(mimetype = 'image/jpeg') {
  const path = join(tmpdir(), `task-photo-spec-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  writeFileSync(path, 'a photograph');
  return { path, mimetype, size: 12, originalname: 'photo.jpg' };
}

describe('whose tasks they are', () => {
  it('reads the caller\'s own tasks on the day: their organization, the Schedule\'s mode, and them on the task', async () => {
    const { service, prisma } = setup();
    const answer = await service.mine(ada, '2026-12-08');

    expect(prisma.scheduleItem.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG,
      kind: 'TASK',
      mode: 'LIVE',
      technicianIds: { has: ADA },
      day: new Date('2026-12-08T00:00:00.000Z'),
    });
    expect(answer).toEqual({
      date: '2026-12-08',
      tasks: [
        {
          id: TASK,
          title: 'Deliver the tall ladder',
          details: 'Leave it in the garage.',
          date: '2026-12-08',
          // 09:30 in Texas in December is 15:30 UTC.
          startAt: '2026-12-08T15:30:00.000Z',
          durationMinutes: 60,
          address: null,
          team: ['Ada Example', 'Ben Sample'],
          photoRequired: true,
          trackTime: true,
          startedAt: null,
          completedAt: null,
          photos: [],
        },
      ],
    });
  });

  it('reads today in Texas when no day is named, or one that is not a day', async () => {
    // 11:30 PM Monday in Texas is already Tuesday in UTC.
    jest.useFakeTimers({ now: new Date('2026-12-08T05:30:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const { service } = setup();
    expect((await service.mine(ada)).date).toBe('2026-12-07');
    expect((await service.mine(ada, 'tomorrow')).date).toBe('2026-12-07');
  });

  it('reads the tasks the office sees while it is testing, and none while the Schedule\'s switch is off', async () => {
    edits('test');
    const testing = setup(stored({ mode: 'TEST' }));
    await testing.service.mine(ada, '2026-12-08');
    expect(testing.prisma.scheduleItem.findMany.mock.calls[0][0].where.mode).toBe('TEST');

    edits(undefined);
    const off = setup();
    expect(await off.service.mine(ada, '2026-12-08')).toEqual({ date: '2026-12-08', tasks: [] });
    await expect(off.service.one(ada, TASK)).rejects.toMatchObject({ status: 404, code: 'TASK_NOT_FOUND' });
    expect(off.prisma.scheduleItem.findMany).not.toHaveBeenCalled();
    expect(off.prisma.scheduleItem.findFirst).not.toHaveBeenCalled();
  });

  it('answers "not one of yours" for somebody else\'s task, and for every step of it', async () => {
    const { service, prisma, storage } = setup(null);
    const file = spooled();
    for (const step of [
      () => service.one(ada, TASK),
      () => service.start(ada, TASK, {}),
      () => service.addPhoto(ada, TASK, { idempotencyKey: KEY }, file),
      () => service.photoContent(ada, TASK, PHOTO),
      () => service.complete(ada, TASK, {}),
    ])
      await expect(step()).rejects.toMatchObject({ status: 404, code: 'TASK_NOT_FOUND' });

    expect(prisma.scheduleItem.findFirst.mock.calls[0][0].where).toEqual({
      organizationId: ORG,
      kind: 'TASK',
      mode: 'LIVE',
      technicianIds: { has: ADA },
      id: TASK,
    });
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('starting a task whose time is tracked', () => {
  it('starts the clock at the time the phone says it began, and audits it', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-08T15:05:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const { service, prisma, audits } = setup();
    const task = await service.start(ada, TASK, { at: '2026-12-08T15:02:00.000Z' });

    expect(prisma.scheduleItem.updateMany.mock.calls[0][0]).toEqual({
      where: { id: TASK, organizationId: ORG, startedAt: null },
      data: { startedAt: new Date('2026-12-08T15:02:00.000Z'), startedById: ADA },
    });
    expect(task.startedAt).toBe('2026-12-08T15:02:00.000Z');
    expect(audits()[0]).toMatchObject({ action: 'SCHEDULE_TASK_STARTED', entityType: 'ScheduleItem', entityId: TASK, actorUserId: ADA });
  });

  it('keeps the first start: a second press, or a second phone, changes nothing', async () => {
    const { service, prisma } = setup(stored({ startedAt: new Date('2026-12-08T15:02:00.000Z'), startedById: BEN }));
    const task = await service.start(ada, TASK, { at: '2026-12-08T15:20:00.000Z' });
    expect(task.startedAt).toBe('2026-12-08T15:02:00.000Z');
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('writes no audit row when another phone started it in the same moment', async () => {
    const { service, prisma } = setup();
    prisma.scheduleItem.updateMany.mockResolvedValue({ count: 0 });
    await service.start(ada, TASK, {});
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a task whose time is not tracked, one already completed, and a time that is not one', async () => {
    const untracked = setup(stored({ trackTime: false }));
    await expect(untracked.service.start(ada, TASK, {})).rejects.toMatchObject({ status: 409, code: 'TASK_TIME_NOT_TRACKED' });

    const done = setup(stored({ startedAt: new Date('2026-12-08T15:02:00.000Z'), completedAt: new Date('2026-12-08T15:40:00.000Z') }));
    await expect(done.service.start(ada, TASK, {})).rejects.toMatchObject({ status: 409, code: 'TASK_COMPLETED' });

    const odd = setup();
    await expect(odd.service.start(ada, TASK, { at: 'half past nine' })).rejects.toMatchObject({ status: 400, code: 'TASK_TIME_INVALID' });
    for (const each of [untracked, done, odd]) expect(each.prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
  });
});

describe('a photograph of the work', () => {
  it('is stored once, in the organization\'s own folder, with a row and an audit row, and the spooled file is removed', async () => {
    const { service, prisma, storage, audits } = setup();
    const file = spooled();
    const task = await service.addPhoto(ada, TASK, { idempotencyKey: KEY }, file);

    const [storageKey, sourcePath, mimeType] = storage.putFromFile.mock.calls[0];
    expect(storageKey).toMatch(new RegExp(`^${ORG}/schedule-tasks/${TASK}/[0-9a-f-]{36}\\.jpg$`));
    expect(sourcePath).toBe(file.path);
    expect(mimeType).toBe('image/jpeg');
    expect(prisma.scheduleItemPhoto.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG,
      scheduleItemId: TASK,
      storageKey,
      mimeType: 'image/jpeg',
      sizeBytes: 12,
      idempotencyKey: KEY,
      takenById: ADA,
    });
    expect(task.photos).toHaveLength(1);
    expect(audits()[0]).toMatchObject({ action: 'SCHEDULE_TASK_PHOTO_ADDED', entityId: TASK, actorUserId: ADA });
    expect(existsSync(file.path)).toBe(false);
  });

  it('returns the photograph already kept when the same upload is sent again', async () => {
    const { service, prisma, storage } = setup(stored({ photos: [aPhoto] }));
    prisma.scheduleItemPhoto.findFirst.mockResolvedValue({ id: PHOTO });
    const file = spooled();
    const task = await service.addPhoto(ada, TASK, { idempotencyKey: KEY }, file);

    expect(prisma.scheduleItemPhoto.findFirst.mock.calls[0][0].where).toEqual({ scheduleItemId: TASK, organizationId: ORG, idempotencyKey: KEY });
    expect(task.photos).toHaveLength(1);
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(prisma.scheduleItemPhoto.create).not.toHaveBeenCalled();
    expect(existsSync(file.path)).toBe(false);
  });

  it('takes the stored copy away again when its row could not be written', async () => {
    const { service, prisma, storage } = setup();
    prisma.scheduleItemPhoto.create.mockRejectedValue(new Error('database is away'));
    const file = spooled();
    await expect(service.addPhoto(ada, TASK, { idempotencyKey: KEY }, file)).rejects.toThrow('database is away');
    expect(storage.delete).toHaveBeenCalledWith(storage.putFromFile.mock.calls[0][0]);
    expect(existsSync(file.path)).toBe(false);
  });

  it('gives back the one that won when the same photograph arrives twice at once', async () => {
    const { service, prisma, storage } = setup();
    prisma.scheduleItemPhoto.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }));
    prisma.scheduleItemPhoto.findFirst.mockResolvedValueOnce(null).mockResolvedValue({ id: PHOTO });
    await expect(service.addPhoto(ada, TASK, { idempotencyKey: KEY }, spooled())).resolves.toMatchObject({ id: TASK });
    // The second stored copy has no row pointing at it.
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no file', undefined, { idempotencyKey: KEY }, 400, 'TASK_PHOTO_REQUIRED'],
    ['a file that is not a photo', 'application/pdf', { idempotencyKey: KEY }, 415, 'TASK_PHOTO_TYPE_UNSUPPORTED'],
    ['no key', 'image/jpeg', {}, 400, 'TASK_PHOTO_KEY_REQUIRED'],
    ['a key too short to be one', 'image/jpeg', { idempotencyKey: 'x' }, 400, 'TASK_PHOTO_KEY_REQUIRED'],
  ])('refuses %s, stores nothing and removes the spooled file', async (_name, mimetype, body, status, code) => {
    const { service, storage, prisma } = setup();
    const file = mimetype ? spooled(mimetype) : undefined;
    await expect(service.addPhoto(ada, TASK, body, file)).rejects.toMatchObject({ status, code });
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(prisma.scheduleItemPhoto.create).not.toHaveBeenCalled();
    if (file) expect(existsSync(file.path)).toBe(false);
  });

  it('adds nothing to a completed task, and no more than ten to any', async () => {
    const done = setup(stored({ completedAt: new Date('2026-12-08T15:40:00.000Z'), photos: [aPhoto] }));
    await expect(done.service.addPhoto(ada, TASK, { idempotencyKey: KEY }, spooled())).rejects.toMatchObject({ status: 409, code: 'TASK_COMPLETED' });

    const full = setup(stored({ photos: Array.from({ length: 10 }, (_, index) => ({ ...aPhoto, id: `photo-${index}` })) }));
    await expect(full.service.addPhoto(ada, TASK, { idempotencyKey: KEY }, spooled())).rejects.toMatchObject({ status: 409, code: 'TASK_PHOTOS_FULL' });
    for (const each of [done, full]) expect(each.storage.putFromFile).not.toHaveBeenCalled();
  });

  it('holds the limit when two arrive together: the count is read again under the task\'s lock', async () => {
    const { service, prisma, storage } = setup(stored({ photos: Array.from({ length: 9 }, (_, index) => ({ ...aPhoto, id: `photo-${index}` })) }));
    // The other upload's row landed between this one's first read and its lock.
    prisma.scheduleItemPhoto.count.mockResolvedValue(10);
    await expect(service.addPhoto(ada, TASK, { idempotencyKey: KEY }, spooled())).rejects.toMatchObject({ code: 'TASK_PHOTOS_FULL' });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.scheduleItemPhoto.create).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('opens a photograph only of the caller\'s own task', async () => {
    const { service, prisma, storage } = setup();
    await expect(service.photoContent(ada, TASK, PHOTO)).rejects.toMatchObject({ status: 404, code: 'TASK_PHOTO_NOT_FOUND' });
    expect(prisma.scheduleItemPhoto.findFirst.mock.calls[0][0].where).toEqual({ id: PHOTO, scheduleItemId: TASK, organizationId: ORG });
    prisma.scheduleItemPhoto.findFirst.mockResolvedValue({ id: PHOTO, storageKey: 'org/schedule-tasks/a.jpg', mimeType: 'image/jpeg' });
    await expect(service.photoContent(ada, TASK, PHOTO)).resolves.toMatchObject({ mimeType: 'image/jpeg' });
    expect(storage.get).toHaveBeenCalledWith('org/schedule-tasks/a.jpg');
  });
});

describe('completing a task', () => {
  it('is refused before it is started, when its time is tracked', async () => {
    const { service, prisma } = setup(stored({ photos: [aPhoto] }));
    await expect(service.complete(ada, TASK, {})).rejects.toMatchObject({ status: 409, code: 'TASK_START_FIRST' });
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
  });

  it('is refused without a photograph', async () => {
    const { service, prisma } = setup(stored({ startedAt: new Date('2026-12-08T15:02:00.000Z') }));
    await expect(service.complete(ada, TASK, {})).rejects.toMatchObject({ status: 409, code: 'TASK_PHOTO_NEEDED' });
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('completes it with its photograph, by whom, and audits the time it ran', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-08T15:41:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const { service, prisma, audits } = setup(stored({ startedAt: new Date('2026-12-08T15:02:00.000Z'), photos: [aPhoto] }));
    const task = await service.complete(ada, TASK, { at: '2026-12-08T15:40:00.000Z' });

    expect(prisma.scheduleItem.updateMany.mock.calls[0][0]).toEqual({
      where: { id: TASK, organizationId: ORG, completedAt: null },
      data: { completedAt: new Date('2026-12-08T15:40:00.000Z'), completedById: ADA },
    });
    expect(task.completedAt).toBe('2026-12-08T15:40:00.000Z');
    expect(audits()[0]).toMatchObject({
      action: 'SCHEDULE_ITEM_COMPLETED',
      entityId: TASK,
      actorUserId: ADA,
      metadata: { by: 'TECHNICIAN', photos: 1, trackedMinutes: 38, mode: 'LIVE' },
    });
  });

  it('needs no start for a task whose time is not tracked', async () => {
    const { service, audits } = setup(stored({ trackTime: false, photos: [aPhoto] }));
    const task = await service.complete(ada, TASK, {});
    expect(task.completedAt).toEqual(expect.any(String));
    expect(audits()[0].metadata).toMatchObject({ trackedMinutes: null });
  });

  it('needs no photograph for a task made before the rule', async () => {
    const { service } = setup(stored({ trackTime: false, photoRequired: false }));
    await expect(service.complete(ada, TASK, {})).resolves.toMatchObject({ completedAt: expect.any(String) });
  });

  it('is completed once: again changes nothing and writes nothing', async () => {
    const { service, prisma } = setup(
      stored({ startedAt: new Date('2026-12-08T15:02:00.000Z'), completedAt: new Date('2026-12-08T15:40:00.000Z'), photos: [aPhoto] }),
    );
    const task = await service.complete(ada, TASK, { at: '2026-12-08T16:30:00.000Z' });
    expect(task.completedAt).toBe('2026-12-08T15:40:00.000Z');
    expect(prisma.scheduleItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('never ends before it began: a phone whose clock slipped back gets the server\'s time', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-08T15:41:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const { service, prisma } = setup(stored({ startedAt: new Date('2026-12-08T15:02:00.000Z'), photos: [aPhoto] }));
    await service.complete(ada, TASK, { at: '2026-12-08T14:00:00.000Z' });
    expect(prisma.scheduleItem.updateMany.mock.calls[0][0].data.completedAt).toEqual(new Date('2026-12-08T15:41:00.000Z'));
  });
});

describe('the rules the phone, the server and the console share', () => {
  const now = new Date('2026-12-08T15:41:00.000Z');

  it('names what stands in the way, the start before the photograph', () => {
    const base = { trackTime: true, photoRequired: true, startedAt: null, photos: [] as unknown[] };
    expect(taskBlocker(base)).toBe('START_FIRST');
    expect(taskBlocker({ ...base, startedAt: '2026-12-08T15:02:00.000Z' })).toBe('PHOTO_NEEDED');
    expect(taskBlocker({ ...base, startedAt: '2026-12-08T15:02:00.000Z', photos: [{}] })).toBeNull();
    expect(taskBlocker({ ...base, trackTime: false })).toBe('PHOTO_NEEDED');
    expect(taskBlocker({ ...base, trackTime: false, photoRequired: false })).toBeNull();
  });

  it('believes a phone\'s time when it could be true, and uses its own otherwise', () => {
    expect(taskClockTime('2026-12-08T15:02:00.000Z', now)).toEqual(new Date('2026-12-08T15:02:00.000Z'));
    // A phone a minute fast is held to the server's own clock, never ahead of it.
    expect(taskClockTime('2026-12-08T15:42:00.000Z', now)).toEqual(now);
    // Further ahead than a clock drifts, older than a week, missing, or not a time at all.
    expect(taskClockTime('2026-12-08T16:30:00.000Z', now)).toEqual(now);
    expect(taskClockTime('2026-11-30T15:02:00.000Z', now)).toEqual(now);
    expect(taskClockTime(undefined, now)).toEqual(now);
    expect(taskClockTime('half past nine', now)).toEqual(now);
  });

  it('counts a tracked task\'s minutes only when it has both ends, in order', () => {
    expect(taskTrackedMinutes({ startedAt: '2026-12-08T15:02:00.000Z', completedAt: '2026-12-08T15:40:00.000Z' })).toBe(38);
    expect(taskTrackedMinutes({ startedAt: '2026-12-08T15:02:00.000Z', completedAt: null })).toBeNull();
    expect(taskTrackedMinutes({ startedAt: null, completedAt: '2026-12-08T15:40:00.000Z' })).toBeNull();
    expect(taskTrackedMinutes({ startedAt: '2026-12-08T15:40:00.000Z', completedAt: '2026-12-08T15:02:00.000Z' })).toBeNull();
  });
});
