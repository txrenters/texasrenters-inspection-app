import { z } from 'zod';

import type { JobberScheduleMoment } from './schedule-jobber-job.js';

/**
 * Visits added to a Jobber job from its page here (the office, 2026-12-10,
 * with Jobber's "+ Add Single Visit / Add Multiple Visits" and its "Add a
 * visit" window: "the visit can still sync with jobber ... so the visit mirror
 * with jobber"). Sent to Jobber at once; nothing is kept here but the press.
 *
 * Checklists are not sent: Jobber's visit input has none, so a new visit gets
 * the job's own. "Schedule later" is not offered: the visit input's schedule
 * has not been tried without a day.
 */

/** The most visits one Save makes. */
export const JOB_VISITS_MOST = 52;
export const JOB_VISIT_REPEAT_UNITS = ['DAY', 'WEEK', 'MONTH'] as const;
export type JobVisitRepeatUnit = (typeof JOB_VISIT_REPEAT_UNITS)[number];

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.');
const CLOCK = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM.');

export const jobVisitsCreateSchema = z
  .object({
    /** Made once by the window: a retried Save never makes the visits twice. */
    requestKey: z.string().uuid(),
    title: z.string().trim().min(1, 'Give the visit a title.').max(255),
    instructions: z.string().max(10_000).default(''),
    startDate: DAY,
    /** A visit can run over several days, as in Jobber; the same day when it does not. */
    endDate: DAY,
    /** Anytime: the day with no clock time. */
    anytime: z.boolean(),
    startTime: CLOCK.nullable().default(null),
    endTime: CLOCK.nullable().default(null),
    /** Jobber's own ids for the people put on it, as the Schedule's team picker gives them. */
    teamJobberUserIds: z.array(z.string().min(1).max(200)).max(10).default([]),
    /** Add Multiple Visits: the same visit again every so often until a last day. */
    repeat: z
      .object({
        every: z.number().int().min(1).max(12),
        unit: z.enum(JOB_VISIT_REPEAT_UNITS),
        until: DAY,
      })
      .nullable()
      .default(null),
  })
  .superRefine((input, context) => {
    if (input.endDate < input.startDate) context.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date is on or after the start date.' });
    if (!input.anytime) {
      if (!input.startTime || !input.endTime) context.addIssue({ code: 'custom', path: ['startTime'], message: 'Give the start and end times, or tick Anytime.' });
      else if (input.endDate === input.startDate && input.endTime <= input.startTime)
        context.addIssue({ code: 'custom', path: ['endTime'], message: 'The end time is after the start time.' });
    }
    if (input.repeat) {
      if (input.repeat.until < input.startDate) context.addIssue({ code: 'custom', path: ['repeat', 'until'], message: 'The last day is on or after the first.' });
      else if (jobVisitDays(input.startDate, input.repeat).length > JOB_VISITS_MOST)
        context.addIssue({ code: 'custom', path: ['repeat'], message: `At most ${JOB_VISITS_MOST} visits at once.` });
    }
  });

export type JobVisitsCreate = z.infer<typeof jobVisitsCreateSchema>;

export interface JobVisitsCreated {
  jobberJobId: string;
  /** Jobber's ids for the visits made, in day order. */
  jobberVisitIds: string[];
  sentToJobber: true;
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / 86_400_000;
const dayOfNumber = (value: number) => new Date(Math.round(value) * 86_400_000).toISOString().slice(0, 10);

/** The day this many months on, kept to the month's last day: Jan 31 and a month is Feb 28. */
function monthsOn(day: string, months: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(date, last))).toISOString().slice(0, 10);
}

/**
 * The first days of the visits: the start date alone, or every so often from
 * it up to and including the last day. Stops one past the most allowed, so a
 * caller can tell "too many" without counting forever.
 */
export function jobVisitDays(startDate: string, repeat: { every: number; unit: JobVisitRepeatUnit; until: string } | null): string[] {
  if (!repeat) return [startDate];
  const days: string[] = [];
  for (let step = 0; days.length <= JOB_VISITS_MOST; step += 1) {
    const day =
      repeat.unit === 'MONTH'
        ? monthsOn(startDate, step * repeat.every)
        : dayOfNumber(dayNumber(startDate) + step * repeat.every * (repeat.unit === 'WEEK' ? 7 : 1));
    if (day > repeat.until) break;
    days.push(day);
  }
  return days;
}

/** Jobber's schedule for one visit starting on that day, its length in days and its clock the same as the first's. */
export function jobVisitSchedule(
  input: Pick<JobVisitsCreate, 'startDate' | 'endDate' | 'anytime' | 'startTime' | 'endTime'>,
  day: string,
  timezone: string,
): { startAt: JobberScheduleMoment; endAt: JobberScheduleMoment } {
  const endDay = dayOfNumber(dayNumber(day) + (dayNumber(input.endDate) - dayNumber(input.startDate)));
  if (input.anytime || !input.startTime || !input.endTime) return { startAt: { date: day, timezone }, endAt: { date: endDay, timezone } };
  return {
    startAt: { date: day, time: `${input.startTime}:00`, timezone },
    endAt: { date: endDay, time: `${input.endTime}:00`, timezone },
  };
}
