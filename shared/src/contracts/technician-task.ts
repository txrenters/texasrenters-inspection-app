import { z } from 'zod';

/**
 * A task the office made on the Schedule, as the technician it is for has it
 * on their phone (2026-12-08).
 *
 * The office: "on the job scheduling, we should be able to add task too ...
 * property is optional on this task, it requires a photo evidence on this task
 * too, add an option to track time too ... when enable it should be the same
 * as the regular job time tracking".
 *
 * A task was already on the Schedule (2026-12-01): a title, instructions, an
 * optional property, who, when. It reached nobody's phone, could be ticked
 * done by anybody with no proof, and had no clock. This is the rest of it:
 *
 * - **A photograph before it is completed.** Every task made from now on needs
 *   one, taken on the phone of somebody it is assigned to. Without one it is
 *   not completed, by the technician or by the office.
 * - **Its time, when the office ticks "Track time".** Start, a running clock,
 *   and the end at Completed, as a job has Start job and End job.
 *
 * It is the app's own record: not a Jobber visit, never sent to Jobber, and no
 * billed provider is called for it. One storage write a photograph.
 */

/** A task holds a few photographs of the work, not a gallery. */
export const MOST_TASK_PHOTOS = 10;
/** The same ceiling as a room's photograph. */
export const TASK_PHOTO_MAX_BYTES = 30_000_000;

export interface TaskPhoto {
  id: string;
  /** When the server received it. */
  takenAt: string;
  /** Who took it, by name; null when they have since left. */
  takenBy: string | null;
}

export interface TechnicianTask {
  id: string;
  title: string;
  /** The office's instructions; empty when it gave none. */
  details: string;
  /** The Texas day it is on, `YYYY-MM-DD`. */
  date: string;
  /** ISO instant; null for Anytime. */
  startAt: string | null;
  durationMinutes: number;
  /** Where it is, when it is somewhere: a task need not be at a property. */
  address: string | null;
  /** Everyone it is for, by name. */
  team: string[];
  /** It cannot be completed without a photograph. */
  photoRequired: boolean;
  /** The office asked for its time: it is started, and its clock runs to Completed. */
  trackTime: boolean;
  startedAt: string | null;
  completedAt: string | null;
  photos: TaskPhoto[];
}

/** One Texas day's tasks for the technician asking. */
export interface TechnicianTasks {
  date: string;
  tasks: TechnicianTask[];
}

/**
 * Start and Completed carry the phone's own time for it, when it has one: a
 * task started in a basement is sent once there is signal, and its clock
 * should say when the work began, not when the signal came back.
 */
export const taskClockSchema = z.object({
  at: z.string().datetime({ offset: true }).optional(),
});
export type TaskClock = z.infer<typeof taskClockSchema>;

/** A phone's clock may run this far ahead of the server's and still be believed. */
const CLOCK_AHEAD_MS = 2 * 60_000;
/** Nothing is sent this long after it happened: a week, then the server's own time. */
const CLOCK_BEHIND_MS = 7 * 24 * 60 * 60_000;

/**
 * The time to record for something a phone says happened at `at`.
 *
 * The phone's, when it could be true; otherwise the server's own. Never ahead
 * of the server: a phone with a fast clock would end a task before it began.
 */
export function taskClockTime(at: string | undefined | null, now: Date = new Date()): Date {
  if (!at) return now;
  const said = Date.parse(at);
  if (!Number.isFinite(said)) return now;
  if (said > now.getTime() + CLOCK_AHEAD_MS || said < now.getTime() - CLOCK_BEHIND_MS) return now;
  return new Date(Math.min(said, now.getTime()));
}

export type TaskBlocker = 'START_FIRST' | 'PHOTO_NEEDED';

/**
 * What stands between a task and Completed, the first thing first; null when
 * nothing does.
 *
 * One rule for the phone's button, the server's refusal and the console's
 * tick, so none of them can let through what another refuses.
 */
export function taskBlocker(task: {
  trackTime: boolean;
  startedAt: string | Date | null;
  photoRequired: boolean;
  photos: readonly unknown[];
}): TaskBlocker | null {
  if (task.trackTime && !task.startedAt) return 'START_FIRST';
  if (task.photoRequired && task.photos.length === 0) return 'PHOTO_NEEDED';
  return null;
}

export const TASK_BLOCKER_WORDS: Record<TaskBlocker, string> = {
  START_FIRST: 'Start the task first. Its time is tracked.',
  PHOTO_NEEDED: 'Add a photo first. This task needs one before it is completed.',
};

/** How long a tracked task ran, in whole minutes; null until it has both ends. */
export function taskTrackedMinutes(task: {
  startedAt?: string | null;
  completedAt?: string | null;
}): number | null {
  if (!task.startedAt || !task.completedAt) return null;
  const ran = Date.parse(task.completedAt) - Date.parse(task.startedAt);
  return Number.isFinite(ran) && ran >= 0 ? Math.round(ran / 60_000) : null;
}
