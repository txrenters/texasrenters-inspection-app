import { z } from 'zod';

/**
 * Jobber's "Team reminder" of Edit visit, for a visit only this app has (the
 * office, 2026-12-22, with Jobber's Edit visit beside ours, where this was
 * drawn as "Coming next": "okay do it"). The choices are Jobber's, word for
 * word. Kept in this app; what it sends is a notification to the phone of
 * whoever is on the visit, and nothing goes to Jobber.
 */
export const VISIT_REMINDER_CHOICES = [
  { minutesBefore: 0, label: 'At start of task' },
  { minutesBefore: 30, label: '30 minutes before' },
  { minutesBefore: 60, label: '1 hour before' },
  { minutesBefore: 120, label: '2 hours before' },
  { minutesBefore: 300, label: '5 hours before' },
  { minutesBefore: 1440, label: '24 hours before' },
] as const;

/** Jobber's words for none chosen. */
export const NO_VISIT_REMINDER_LABEL = 'No reminder set';

const ALLOWED: readonly number[] = VISIT_REMINDER_CHOICES.map((choice) => choice.minutesBefore);

export const visitReminderInputSchema = z.object({
  /** Null takes the reminder off. */
  minutesBefore: z.union([z.null(), z.number().int().refine((value) => ALLOWED.includes(value), 'That is not one of the reminder times.')]),
});
export type VisitReminderInput = z.infer<typeof visitReminderInputSchema>;

export interface VisitReminder {
  minutesBefore: number | null;
  /** The start the reminder was last sent for, as an instant; null when it has not gone. */
  sentFor: string | null;
}

export const NO_VISIT_REMINDER: VisitReminder = { minutesBefore: null, sentFor: null };

export const visitReminderLabel = (minutesBefore: number | null | undefined): string =>
  VISIT_REMINDER_CHOICES.find((choice) => choice.minutesBefore === minutesBefore)?.label ?? NO_VISIT_REMINDER_LABEL;

/** How long after its moment a reminder is still worth sending: the sender looks once a minute, and may be down for a few. */
export const VISIT_REMINDER_GRACE_MS = 5 * 60_000;

/**
 * Whether a reminder's moment has come: from `minutesBefore` ahead of the
 * start until a few minutes after that moment. One whose moment passed long
 * ago (set late, or the sender was down) is not sent late: a reminder "30
 * minutes before" that arrives after the visit began says something false.
 */
export function visitReminderDue(startAt: Date, minutesBefore: number, now: Date): boolean {
  const moment = startAt.getTime() - minutesBefore * 60_000;
  return now.getTime() >= moment && now.getTime() <= moment + VISIT_REMINDER_GRACE_MS;
}
