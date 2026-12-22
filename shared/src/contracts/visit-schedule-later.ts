import { z } from 'zod';

/**
 * Jobber's "Schedule later", for a visit only this app has (the office,
 * 2026-12-22: "when i click unscheduled later, it should not take off the
 * assign technician"). Set, the visit is off the calendar and in Unscheduled
 * with whoever is on it; taken off, it is back on its day.
 */
export const visitScheduleLaterInputSchema = z.object({ later: z.boolean() });
export type VisitScheduleLaterInput = z.infer<typeof visitScheduleLaterInputSchema>;

export interface VisitScheduleLater {
  later: boolean;
}
