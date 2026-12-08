import type { TechnicianTask } from '@texasrenters/shared';

import { JOB_TIME_ZONE } from './job-day';

/**
 * A task's clock on the phone (2026-12-08), for a task whose time the office
 * asked to be tracked: "when enable it should be the same as the regular job
 * time tracking". Start, a clock that runs to the second, and the end at
 * Completed -- as a job has Start job and End job.
 *
 * One difference from a job's, and the reason for `withHeldStart`: a task's
 * Start is kept on the phone before it is sent. In a basement the clock still
 * starts on the tap, at the time the work began, and the Start goes to the
 * server once there is a signal, with that time.
 */

type Clocked = Pick<TechnicianTask, 'trackTime' | 'startedAt' | 'completedAt'>;

const instant = (iso: string | null | undefined) => {
  if (!iso) return null;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
};

/**
 * The task as the phone shows it: the server's, with a Start this phone is
 * holding and has not been able to send.
 *
 * The server's own start always wins, and a task the office has since
 * completed, or whose time is not tracked, takes nothing from the phone.
 */
export function withHeldStart<Task extends Clocked>(task: Task, heldStart: string | null | undefined): Task {
  if (!heldStart || !task.trackTime || task.startedAt || task.completedAt) return task;
  return instant(heldStart) === null ? task : { ...task, startedAt: heldStart };
}

/** The clock is going: started, and not completed. */
export function taskRunning(task: Clocked): boolean {
  return task.trackTime && instant(task.startedAt) !== null && !task.completedAt;
}

/** How long a tracked task has run, or ran, in milliseconds; null for one nobody has started. */
export function taskElapsed(task: Clocked, now: number = Date.now()): number | null {
  if (!task.trackTime) return null;
  const started = instant(task.startedAt);
  if (started === null) return null;
  // Never below zero: the start may be the server's stamp, and a handset a minute behind it would count backwards.
  return Math.max(0, (instant(task.completedAt) ?? now) - started);
}

/** A time of day on the handset's own clock: "9:12 AM". */
export function taskTime(iso: string | null | undefined): string | null {
  const at = instant(iso);
  return at === null ? null : new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

const lengthWords = (minutes: number) => {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} hr ${rest} min` : `${Math.floor(minutes / 60)} hr`;
};

/**
 * When the office booked it for: "Anytime", or "2:30 PM · 45 min".
 *
 * The booked time is a Texas time, as every day on the Jobs list is a Texas
 * day. An Anytime task says no length: the office typed none for it.
 */
export function taskWhen(task: Pick<TechnicianTask, 'startAt' | 'durationMinutes'>): string {
  const at = instant(task.startAt);
  if (at === null) return 'Anytime';
  const time = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: JOB_TIME_ZONE });
  return task.durationMinutes > 0 ? `${time} · ${lengthWords(task.durationMinutes)}` : time;
}

/** Where a task stands, in a word or two, for its row in a list. */
export function taskState(task: Pick<TechnicianTask, 'trackTime' | 'startedAt' | 'completedAt' | 'photoRequired' | 'photos'>): string {
  if (task.completedAt) return 'Completed';
  if (taskRunning(task)) return 'Started';
  if (task.trackTime) return 'Not started';
  return task.photoRequired && task.photos.length === 0 ? 'Needs a photo' : 'To do';
}

/**
 * A key for one photograph, so that sending it twice makes one photograph.
 *
 * Made on the phone when the shutter is pressed and kept with the picture: a
 * retry after a lost answer carries the same key, and the server answers with
 * what it already has. `Math.random` is enough: it is a key, not a secret, and
 * it is only ever compared within one task.
 */
export function newTaskPhotoKey(now: number = Date.now(), random: () => number = Math.random): string {
  const tail = Array.from({ length: 3 }, () => Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0')).join('');
  return `task-photo-${now.toString(36)}-${tail}`;
}
