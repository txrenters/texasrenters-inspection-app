import { z } from 'zod';

import { visitClockFields } from './schedule-jobber-job.js';

/**
 * A request made in Jobber from the Schedule's small window (the office,
 * 2026-12-02, of the Request tab that only said "coming next": "build this").
 *
 * It is Jobber's own request, made as the office makes one from Jobber's
 * calendar: a client and their property, a title, and its assessment on a day
 * with a person on it. Nothing is made in this app by the request itself.
 */
export const scheduleJobberRequestCreateSchema = z.object({
  /** Made once by the form: a retried Save never makes a second request. */
  requestKey: z.string().uuid(),
  propertywareBuildingId: z.string().uuid('Choose the client or address.'),
  propertywareUnitId: z.string().uuid().nullable().default(null),
  title: z.string().trim().max(255).default(''),
  /** What to look at on the assessment. */
  instructions: z.string().max(10_000).default(''),
  /** The day of the assessment. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.'),
  /** Anytime, or a start time and a length, as a visit's. */
  ...visitClockFields,
  /** Who the assessment is for; null for nobody yet. */
  technicianId: z.string().uuid().nullable().default(null),
});
export type ScheduleJobberRequestCreate = z.infer<typeof scheduleJobberRequestCreateSchema>;

export interface ScheduleJobberRequestResult {
  jobberRequestId: string;
}
