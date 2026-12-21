import { z } from 'zod';

/**
 * What the office changes on a Jobber visit in the Schedule's windows
 * (2026-12-01): the team, the schedule, the title and instructions, done,
 * deleted. Each carries the whole new value, never a difference.
 *
 * Where a change goes is the server's switch, JOBBER_SCHEDULE_EDITS:
 *
 *   off   the buttons say "Not in this app yet", as before
 *   test  saved here and shown on the Schedule only; never sent to Jobber
 *   live  saved here and sent to Jobber, each as it is made
 *
 * Nothing made in `test` is ever sent: the office starts fresh at go-live.
 */
export type JobberScheduleEdits = 'off' | 'test' | 'live';

export const JOBBER_VISIT_CHANGE_KINDS = ['TEAM', 'SCHEDULE', 'DETAILS', 'COMPLETE', 'DELETE', 'ORDER'] as const;
export type JobberVisitChangeKind = (typeof JOBBER_VISIT_CHANGE_KINDS)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM.');

/** Everyone on the visit, by Jobber's user id. Empty for nobody. */
export const jobberVisitTeamSchema = z.object({
  jobberUserIds: z
    .array(z.string().min(1).max(200))
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'A person is on a visit once.'),
});
export type JobberVisitTeam = z.infer<typeof jobberVisitTeamSchema>;

/**
 * The visit's days, and its clock times or none. Anytime is both times null;
 * a timed visit has both. The end is never before the start.
 *
 * `later` is Jobber's "Schedule later" (the office, 2026-12-21: "when click,
 * it should go to unscheduled card section"): the visit is on no day, and the
 * days and times beside it are only where the window's boxes were left. Absent
 * for a visit that has its day.
 */
export const jobberVisitScheduleSchema = z
  .object({
    startDate: day,
    endDate: day,
    startTime: clock.nullable(),
    endTime: clock.nullable(),
    later: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    if ((value.startTime === null) !== (value.endTime === null))
      context.addIssue({
        code: 'custom',
        path: [value.startTime === null ? 'startTime' : 'endTime'],
        message: 'Give both a start and an end time, or tick Anytime.',
      });
    if (value.endDate < value.startDate)
      context.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date is before the start date.' });
    else if (
      value.endDate === value.startDate &&
      value.startTime !== null &&
      value.endTime !== null &&
      value.endTime <= value.startTime
    )
      context.addIssue({ code: 'custom', path: ['endTime'], message: 'The end time is not after the start time.' });
  });
export type JobberVisitSchedule = z.infer<typeof jobberVisitScheduleSchema>;

export const jobberVisitTextSchema = z.object({
  title: z.string().trim().min(1, 'A visit needs a title.').max(255),
  instructions: z.string().max(10_000),
});
export type JobberVisitText = z.infer<typeof jobberVisitTextSchema>;

/** Completed, or opened again. */
export const jobberVisitCompleteSchema = z.object({ completed: z.boolean() });
export type JobberVisitComplete = z.infer<typeof jobberVisitCompleteSchema>;

export const jobberVisitDeleteSchema = z.object({});

/**
 * Where a visit stands among a person's Anytime work on its day, lowest first
 * (2026-12-04): the order the day is driven in, laid over Jobber's
 * `overrideOrder`.
 *
 * Kept in this app only, in `test` and in `live` alike. Jobber refused the
 * first one sent (2026-12-05, "Jobber rejected the query"): its API has no way
 * to give a visit it already holds a new place. `over` is the place Jobber had
 * it at when the office dragged it: once Jobber's own place for the visit is
 * no longer that -- somebody dragged it there since -- Jobber's is shown again.
 */
export const jobberVisitOrderSchema = z.object({
  order: z.number().int().min(0).max(1_000_000),
  over: z.number().int().nullable().optional(),
});
export type JobberVisitOrder = z.infer<typeof jobberVisitOrderSchema>;

/**
 * One drag in a person's Anytime list: every visit whose place changed, each
 * with its whole new place. Saved together or not at all.
 */
export const jobberVisitReorderSchema = z.object({
  visits: z
    .array(z.object({ jobberVisitId: z.string().min(1).max(200), order: jobberVisitOrderSchema.shape.order }))
    .min(1)
    .max(100)
    .refine((visits) => new Set(visits.map((visit) => visit.jobberVisitId)).size === visits.length, 'A visit has one place.'),
});
export type JobberVisitReorder = z.infer<typeof jobberVisitReorderSchema>;

export const JOBBER_VISIT_CHANGE_SCHEMAS = {
  TEAM: jobberVisitTeamSchema,
  SCHEDULE: jobberVisitScheduleSchema,
  DETAILS: jobberVisitTextSchema,
  COMPLETE: jobberVisitCompleteSchema,
  DELETE: jobberVisitDeleteSchema,
  ORDER: jobberVisitOrderSchema,
} as const;

export interface JobberVisitChangeValues {
  TEAM: JobberVisitTeam;
  SCHEDULE: JobberVisitSchedule;
  DETAILS: JobberVisitText;
  COMPLETE: JobberVisitComplete;
  DELETE: Record<string, never>;
  ORDER: JobberVisitOrder;
}

/** Where one change of the office's stands. */
export type JobberVisitChangeStatus = 'PENDING' | 'SENT' | 'FAILED' | 'ABANDONED';

/**
 * The office's changes to a visit that Jobber does not show yet: test changes,
 * and live ones still to be sent or refused. Laid over Jobber's copy on the
 * Schedule; absent when there are none.
 */
export interface JobberVisitPendingChange {
  mode: 'test' | 'live';
  kinds: JobberVisitChangeKind[];
  /** The worst of the kinds: ABANDONED, else FAILED, else PENDING. */
  status: JobberVisitChangeStatus;
  /** Why Jobber refused one, sanitized; null while none has failed. */
  error: string | null;
  /** The visit is deleted here: drawn struck through until Jobber has done it. */
  deleted: boolean;
}

/** Somebody Jobber can put on a visit, as Jobber names them. */
export interface JobberPerson {
  jobberUserId: string;
  name: string;
  email: string | null;
  /**
   * The technician here with the same email, so a column on the Schedule can
   * be read as a person in Jobber (2026-12-03, for dragging a card to another
   * column). Null for nobody here; absent where it was not asked for.
   */
  technicianId?: string | null;
}

/** One visit as the Edit visit window opens on it: Jobber's copy with the office's changes laid over. */
export interface JobberVisitEditable {
  jobberVisitId: string;
  title: string;
  instructions: string;
  schedule: JobberVisitSchedule;
  team: JobberPerson[];
  completed: boolean;
  /** Linked to an inspection here: it is cancelled from its own page, not deleted. */
  inspectionId: string | null;
  change: JobberVisitPendingChange | null;
}
