import type { TechnicianTask } from '@texasrenters/shared';

import { ApiTaskRepository } from '../src/repositories/api/tasks';
import { technicianTaskSchema } from '../src/repositories/api/tasks-schema';
import { ApiConnectionError, ApiRefusalError } from '../src/storage/offline-record-cache';
import { readHeldTaskStart } from '../src/storage/task-starts';

/**
 * The Schedule's tasks on the phone (the office, 2026-12-08). What matters
 * here is what reaches the server and in what order: a Start is kept on the
 * phone before it is sent, goes with the time the work began, and goes before
 * the photograph and Completed that would otherwise be refused as not started.
 * Every task, time and key here is invented.
 */

const mockStore = new Map<string, string>();
const mockRequestJson = jest.fn();
const mockUpload = jest.fn();

jest.mock('../src/storage/demo-storage', () => ({
  demoStorage: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStore.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStore.delete(key);
    },
  },
}));

jest.mock('../src/repositories/api/repositories', () => ({
  requestJson: (...args: unknown[]) => mockRequestJson(...args),
}));

jest.mock('../src/media/task-photo-upload', () => ({
  uploadTaskPhoto: (...args: unknown[]) => mockUpload(...args),
}));

const TASK = '/api/v1/technician/tasks/task-1';
const BEGAN = '2026-12-08T15:14:00.000Z';
const noSignal = () => new ApiConnectionError('Cannot connect to the TexasRenters API. Check the server and retry.', 'transport');

const task = (over: Partial<TechnicianTask> = {}): TechnicianTask => ({
  id: 'task-1',
  title: 'Bring the tall ladder',
  details: 'Leave it by the side door.',
  date: '2026-12-08',
  startAt: null,
  durationMinutes: 60,
  address: '12 Sample St, Testville, TX 00000',
  team: ['Ada Lane'],
  photoRequired: true,
  trackTime: true,
  startedAt: null,
  completedAt: null,
  photos: [],
  ...over,
});

const sent = () => mockRequestJson.mock.calls.map(([path, init]) => ({ path, body: init?.body ? JSON.parse(init.body) : undefined }));

beforeEach(() => {
  mockStore.clear();
  mockRequestJson.mockReset();
  mockUpload.mockReset();
});

describe('reading a day’s tasks', () => {
  it('asks for the Texas day, once, and keeps every field the screens read', async () => {
    const full = task({ startedAt: BEGAN, photos: [{ id: 'photo-1', takenAt: '2026-12-08T15:40:00.000Z', takenBy: 'Ada Lane' }] });
    mockRequestJson.mockResolvedValue({ date: '2026-12-08', tasks: [full] });

    expect(await new ApiTaskRepository().forDay('2026-12-08')).toEqual({ date: '2026-12-08', tasks: [full] });
    expect(sent()).toEqual([{ path: '/api/v1/technician/tasks?date=2026-12-08', body: undefined }]);
  });

  it('shows none, rather than an error, against a server from before tasks reached the phone', async () => {
    mockRequestJson.mockRejectedValue(new ApiRefusalError('Cannot GET /api/v1/technician/tasks', 404));
    expect(await new ApiTaskRepository().forDay('2026-12-08')).toEqual({ date: '2026-12-08', tasks: [] });
  });

  it('still says so when the day cannot be read for any other reason', async () => {
    mockRequestJson.mockRejectedValue(noSignal());
    await expect(new ApiTaskRepository().forDay('2026-12-08')).rejects.toBeInstanceOf(ApiConnectionError);
    mockRequestJson.mockRejectedValue(new ApiRefusalError('Not allowed.', 403));
    await expect(new ApiTaskRepository().forDay('2026-12-08')).rejects.toBeInstanceOf(ApiRefusalError);
  });

  it('refuses a task that does not say whether it needs a photo, rather than letting it through as not needing one', () => {
    const { photoRequired: _dropped, ...without } = task();
    expect(technicianTaskSchema.safeParse(without).success).toBe(false);
    expect(technicianTaskSchema.safeParse(task()).success).toBe(true);
  });
});

describe('starting a task', () => {
  it('sends the time it was pressed, and holds nothing once the server has it', async () => {
    mockRequestJson.mockResolvedValue(task({ startedAt: BEGAN }));

    const started = await new ApiTaskRepository().start('task-1', BEGAN);

    expect(started.startedAt).toBe(BEGAN);
    expect(sent()).toEqual([{ path: `${TASK}/start`, body: { at: BEGAN } }]);
    expect(await readHeldTaskStart('task-1')).toBeNull();
  });

  it('keeps the Start on the phone when there is no signal, so the clock still begins', async () => {
    mockRequestJson.mockRejectedValue(noSignal());

    await expect(new ApiTaskRepository().start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);

    expect(await new ApiTaskRepository().heldStart('task-1')).toBe(BEGAN);
  });

  it('keeps the first time however often Start is tapped, and sends that one later', async () => {
    const tasks = new ApiTaskRepository();
    mockRequestJson.mockRejectedValue(noSignal());
    await expect(tasks.start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);
    await expect(tasks.start('task-1', '2026-12-08T15:30:00.000Z')).rejects.toBeInstanceOf(ApiConnectionError);
    expect(await tasks.heldStart('task-1')).toBe(BEGAN);

    mockRequestJson.mockReset();
    mockRequestJson.mockResolvedValue(task({ startedAt: BEGAN }));
    expect((await tasks.sendHeldStart('task-1'))?.startedAt).toBe(BEGAN);
    expect(sent()).toEqual([{ path: `${TASK}/start`, body: { at: BEGAN } }]);
    expect(await tasks.heldStart('task-1')).toBeNull();
  });

  it('lets go of a Start the server refuses for good', async () => {
    mockRequestJson.mockRejectedValue(new ApiRefusalError('This task is completed. Nothing more is added to it.', 409, 'TASK_COMPLETED'));

    await expect(new ApiTaskRepository().start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiRefusalError);

    expect(await readHeldTaskStart('task-1')).toBeNull();
  });

  it('sends nothing when there is no Start held', async () => {
    expect(await new ApiTaskRepository().sendHeldStart('task-1')).toBeNull();
    expect(mockRequestJson).not.toHaveBeenCalled();
  });

  it('holds one task’s Start apart from another’s', async () => {
    const tasks = new ApiTaskRepository();
    mockRequestJson.mockRejectedValue(noSignal());
    await expect(tasks.start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);
    expect(await tasks.heldStart('task-2')).toBeNull();
  });
});

describe('a photograph and Completed', () => {
  const photo = { uri: 'file:///task-photo.jpg', idempotencyKey: 'task-photo-abc-0000001' };

  it('sends the photograph with its key, and answers with the task as it now is', async () => {
    const withPhoto = task({ photos: [{ id: 'photo-1', takenAt: '2026-12-08T15:40:00.000Z', takenBy: 'Ada Lane' }] });
    mockUpload.mockResolvedValue(withPhoto);

    expect(await new ApiTaskRepository().addPhoto('task-1', photo)).toEqual(withPhoto);

    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockUpload).toHaveBeenCalledWith({ taskId: 'task-1', ...photo });
    // Nothing was held, so nothing else was sent.
    expect(mockRequestJson).not.toHaveBeenCalled();
  });

  it('sends a held Start before the photograph', async () => {
    const tasks = new ApiTaskRepository();
    mockRequestJson.mockRejectedValueOnce(noSignal());
    await expect(tasks.start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);

    const order: string[] = [];
    mockRequestJson.mockImplementation(async (path: string) => {
      order.push(path);
      return task({ startedAt: BEGAN });
    });
    mockUpload.mockImplementation(async () => {
      order.push('photo');
      return task({ startedAt: BEGAN, photos: [{ id: 'photo-1', takenAt: '2026-12-08T15:40:00.000Z', takenBy: 'Ada Lane' }] });
    });

    await tasks.addPhoto('task-1', photo);

    expect(order).toEqual([`${TASK}/start`, 'photo']);
    expect(await tasks.heldStart('task-1')).toBeNull();
  });

  it('does not send the photograph while the held Start still cannot go', async () => {
    const tasks = new ApiTaskRepository();
    mockRequestJson.mockRejectedValue(noSignal());
    await expect(tasks.start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);

    await expect(tasks.addPhoto('task-1', photo)).rejects.toBeInstanceOf(ApiConnectionError);

    expect(mockUpload).not.toHaveBeenCalled();
    expect(await tasks.heldStart('task-1')).toBe(BEGAN);
  });

  it('completes with the time it was pressed, after any held Start', async () => {
    const tasks = new ApiTaskRepository();
    mockRequestJson.mockRejectedValueOnce(noSignal());
    await expect(tasks.start('task-1', BEGAN)).rejects.toBeInstanceOf(ApiConnectionError);
    mockRequestJson.mockReset();
    mockRequestJson.mockResolvedValue(task({ startedAt: BEGAN, completedAt: '2026-12-08T16:02:00.000Z' }));

    const done = await tasks.complete('task-1', '2026-12-08T16:02:00.000Z');

    expect(done.completedAt).toBe('2026-12-08T16:02:00.000Z');
    expect(sent()).toEqual([
      { path: `${TASK}/start`, body: { at: BEGAN } },
      { path: `${TASK}/complete`, body: { at: '2026-12-08T16:02:00.000Z' } },
    ]);
  });

  it('passes on the server’s own words when it will not complete it', async () => {
    mockRequestJson.mockRejectedValue(new ApiRefusalError('Add a photo first. This task needs one before it is completed.', 409, 'TASK_PHOTO_NEEDED'));
    await expect(new ApiTaskRepository().complete('task-1', '2026-12-08T16:02:00.000Z')).rejects.toThrow('Add a photo first.');
  });
});
