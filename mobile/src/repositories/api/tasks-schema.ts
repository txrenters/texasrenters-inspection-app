import type { TechnicianTask, TechnicianTasks } from '@texasrenters/shared';
import { z } from 'zod';

/**
 * What the server answers for a technician's tasks (2026-12-08).
 *
 * Every field the screens read is named here: a schema drops what it does not
 * name, and what is dropped is gone from the screen and from the copy kept for
 * a warm start. The two lines at the bottom make that a compile error rather
 * than a missing button: a field added to the contract and not named here no
 * longer fits.
 */
const photoSchema = z.object({
  id: z.string(),
  takenAt: z.string(),
  takenBy: z.string().nullable(),
});

export const technicianTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  details: z.string(),
  date: z.string(),
  startAt: z.string().nullable(),
  durationMinutes: z.number(),
  address: z.string().nullable(),
  team: z.array(z.string()),
  photoRequired: z.boolean(),
  trackTime: z.boolean(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  photos: z.array(photoSchema),
});

export const technicianTasksSchema = z.object({
  date: z.string(),
  tasks: z.array(technicianTaskSchema),
});

// Both ways round: nothing the contract has is missing here, and nothing here is not in the contract.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
export const TASK_SCHEMA_NAMES_EVERY_FIELD: Same<z.infer<typeof technicianTaskSchema>, TechnicianTask> = true;
export const TASKS_SCHEMA_NAMES_EVERY_FIELD: Same<z.infer<typeof technicianTasksSchema>, TechnicianTasks> = true;
