import type { TechnicianTask } from '@texasrenters/shared';

import { formatTimer } from '../src/utils/job-clock';
import { newTaskPhotoKey, taskElapsed, taskRunning, taskState, taskTime, taskWhen, withHeldStart } from '../src/utils/task-clock';

/**
 * A task's clock on the phone (the office, 2026-12-08: "add an option to track
 * time too on this task ... when enable it should be the same as the regular
 * job time tracking"). Every task here is invented.
 */

const STARTED = '2026-12-08T15:14:00.000Z';
const at = (iso: string) => Date.parse(iso);

const task = (over: Partial<TechnicianTask> = {}): TechnicianTask => ({
  id: 'task-1',
  title: 'Bring the tall ladder',
  details: '',
  date: '2026-12-08',
  startAt: null,
  durationMinutes: 60,
  address: null,
  team: ['Ada Lane'],
  photoRequired: true,
  trackTime: true,
  startedAt: null,
  completedAt: null,
  photos: [],
  ...over,
});

describe('a Start the phone holds', () => {
  it('starts the clock before the server has it', () => {
    const shown = withHeldStart(task(), STARTED);
    expect(shown.startedAt).toBe(STARTED);
    expect(taskRunning(shown)).toBe(true);
    expect(taskElapsed(shown, at('2026-12-08T15:26:45.000Z'))).toBe(12 * 60_000 + 45_000);
  });

  it('never replaces the start the server already has', () => {
    const server = task({ startedAt: '2026-12-08T15:00:00.000Z' });
    expect(withHeldStart(server, STARTED)).toBe(server);
  });

  it('adds nothing to a task the office has completed, or whose time is not tracked', () => {
    const completed = task({ completedAt: '2026-12-08T16:00:00.000Z' });
    const untracked = task({ trackTime: false });
    expect(withHeldStart(completed, STARTED)).toBe(completed);
    expect(withHeldStart(untracked, STARTED)).toBe(untracked);
  });

  it('is ignored when it is not a time, or there is none', () => {
    const plain = task();
    expect(withHeldStart(plain, 'not a time')).toBe(plain);
    expect(withHeldStart(plain, null)).toBe(plain);
    expect(withHeldStart(plain, undefined)).toBe(plain);
  });
});

describe('how long a task has run', () => {
  it('has no clock until it is started, and none at all when its time is not tracked', () => {
    expect(taskElapsed(task())).toBeNull();
    expect(taskRunning(task())).toBe(false);
    expect(taskElapsed(task({ trackTime: false, startedAt: STARTED }))).toBeNull();
    expect(taskRunning(task({ trackTime: false, startedAt: STARTED }))).toBe(false);
  });

  it('runs to the second while it is going, as a job’s tracker does', () => {
    const running = task({ startedAt: STARTED });
    expect(formatTimer(taskElapsed(running, at('2026-12-08T15:26:45.000Z'))!)).toBe('00:12:45');
    expect(formatTimer(taskElapsed(running, at('2026-12-08T16:19:03.000Z'))!)).toBe('01:05:03');
  });

  it('stops at Completed, and reads the same ever after', () => {
    const done = task({ startedAt: STARTED, completedAt: '2026-12-08T16:02:00.000Z' });
    expect(taskRunning(done)).toBe(false);
    expect(taskElapsed(done, at('2026-12-08T16:02:00.000Z'))).toBe(48 * 60_000);
    expect(taskElapsed(done, at('2026-12-20T09:00:00.000Z'))).toBe(48 * 60_000);
  });

  it('never counts backwards when the handset clock is behind the start', () => {
    expect(taskElapsed(task({ startedAt: STARTED }), at('2026-12-08T15:13:00.000Z'))).toBe(0);
  });
});

describe('what a task’s row says', () => {
  it('says Anytime for one with no time, and no length the office never typed', () => {
    expect(taskWhen(task())).toBe('Anytime');
  });

  it('says the booked time as a Texas time, and how long', () => {
    // 20:30 UTC is 2:30 PM in Texas in December, whatever zone the handset is in.
    expect(taskWhen(task({ startAt: '2026-12-08T20:30:00.000Z', durationMinutes: 45 }))).toBe('2:30 PM · 45 min');
    expect(taskWhen(task({ startAt: '2026-12-08T20:30:00.000Z', durationMinutes: 60 }))).toBe('2:30 PM · 1 hr');
    expect(taskWhen(task({ startAt: '2026-12-08T20:30:00.000Z', durationMinutes: 90 }))).toBe('2:30 PM · 1 hr 30 min');
  });

  it('says where it stands', () => {
    expect(taskState(task())).toBe('Not started');
    expect(taskState(task({ startedAt: STARTED }))).toBe('Started');
    expect(taskState(task({ trackTime: false }))).toBe('Needs a photo');
    expect(taskState(task({ trackTime: false, photos: [{ id: 'p', takenAt: STARTED, takenBy: 'Ada Lane' }] }))).toBe('To do');
    // One from before photographs were asked for.
    expect(taskState(task({ trackTime: false, photoRequired: false }))).toBe('To do');
    expect(taskState(task({ startedAt: STARTED, completedAt: '2026-12-08T16:02:00.000Z' }))).toBe('Completed');
  });

  it('reads a time, and nothing for what is not one', () => {
    expect(taskTime(STARTED)).toMatch(/^\d{1,2}:14 [AP]M$/);
    expect(taskTime(null)).toBeNull();
    expect(taskTime('not a time')).toBeNull();
  });
});

describe('a photograph’s key', () => {
  it('is one the server takes: between 8 and 100 characters', () => {
    const key = newTaskPhotoKey();
    expect(key.length).toBeGreaterThanOrEqual(8);
    expect(key.length).toBeLessThanOrEqual(100);
    expect(key).toMatch(/^task-photo-[0-9a-z-]+$/);
  });

  it('is different for each photograph, and the same when made from the same things', () => {
    expect(newTaskPhotoKey()).not.toBe(newTaskPhotoKey());
    const fixed = () => 0.5;
    expect(newTaskPhotoKey(1_765_000_000_000, fixed)).toBe(newTaskPhotoKey(1_765_000_000_000, fixed));
  });
});
