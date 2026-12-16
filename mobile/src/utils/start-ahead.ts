import { dayHeading, daysBetween, jobDayOf, type JobDay } from './job-day';

/**
 * Start job on a job booked for a later day asks first (2026-12-17).
 *
 * On Dec 14 a technician at one property found it missing from her list (the
 * office had not linked it yet), opened a different house's move-in booked for
 * Dec 24 and started that. Her whole walk -- 18 videos, 134 photos -- was filed
 * under the wrong property and Jobber was told that visit was done, ten days
 * early. Nothing on the phone said the job was not today's.
 *
 * Only a LATER day. A job still open from an earlier day is listed on top of
 * today's on purpose (`scheduleSections`), and starting it late is ordinary.
 * Start job otherwise starts on the tap: the office asked for its confirmation
 * to go (2026-09-29), so this asks only when the day is wrong.
 */
export interface StartAheadWarning {
  title: string;
  message: string;
}

export function startAheadWarning(scheduledAt: string, address: string, today: JobDay): StartAheadWarning | null {
  const day = jobDayOf(scheduledAt);
  if (daysBetween(today, day) <= 0) return null;
  const heading = dayHeading(day, today);
  return {
    title: heading === 'Tomorrow' ? 'This job is booked for tomorrow' : `This job is booked for ${heading}`,
    message:
      `Start it only if you are at ${address} today. Everything you record goes into this job's report.\n\n` +
      'If the job you are at is not in your list, call the office before you record anything.',
  };
}
