import { haversineMeters, SEGMENT_DEFAULTS } from '@texasrenters/shared';

import type { Inspection } from '../domain/models';
import type { LastPlace } from '../location/last-place';
import { isFieldActive } from './inspection-status';
import { jobDayOf, type JobDay } from './job-day';
import { visitPlace } from './next-visit';
import type { StartAheadWarning } from './start-ahead';

/**
 * Start job while the phone is at another of today's jobs asks first
 * (2026-12-29).
 *
 * A technician with two occupied visits on neighbouring streets walked the
 * first house on the second one's job: the photos, the room conditions and the
 * filter and pest report were filed under the wrong property, and Jobber was
 * told the wrong visit was done. `startAheadWarning` had nothing to say, since
 * both were booked for that day. The phone's position did: the timesheet had
 * it at the first house throughout.
 *
 * So "at another job" is read as the timesheet reads it: the same pin (the
 * server sends the one its circles are drawn round), the same arrival distance
 * and the same limit on how vague a position may be. A property with a circle
 * of its own is read with the standard one here, because its size is not sent
 * to the phone.
 *
 * It only ever asks, and says nothing whenever it cannot be sure.
 */

/**
 * How much nearer the other house has to be before the phone is said to be
 * there and not here.
 *
 * 30 m, about two house lots. A pin sits on the roof or at the kerb and not at
 * the front door, so next-door neighbours cannot be told apart by it: two
 * houses closer together than this never ask.
 */
export const CLEARLY_NEARER_M = 30;

/** What the check reads of a job. */
export type StartCheckJob = Pick<Inspection, 'id' | 'property' | 'scheduledAt' | 'status'>;

/** Today's other jobs still to be done that have a place on the map: the only ones a technician could be at instead. */
export function otherJobsToday<Job extends StartCheckJob>(
  job: Pick<Inspection, 'id'>,
  jobs: readonly Job[],
  today: JobDay,
): Job[] {
  return jobs.filter(
    (other) =>
      other.id !== job.id &&
      isFieldActive(other.status) &&
      jobDayOf(other.scheduledAt) === today &&
      visitPlace(other) !== null,
  );
}

export function startElsewhereWarning(
  job: StartCheckJob,
  jobs: readonly StartCheckJob[],
  place: LastPlace | null | undefined,
  today: JobDay,
): StartAheadWarning | null {
  const accuracy = place?.accuracyMeters;
  if (!place || accuracy === undefined || accuracy > SEGMENT_DEFAULTS.maxAccuracyMeters) return null;
  const here = visitPlace(job);
  if (!here) return null;

  let nearest: { address: string; meters: number } | null = null;
  for (const other of otherJobsToday(job, jobs, today)) {
    const there = visitPlace(other);
    if (!there) continue;
    const meters = haversineMeters(place, there);
    if (!nearest || meters < nearest.meters) nearest = { address: other.property.address, meters };
  }
  if (!nearest || nearest.meters > SEGMENT_DEFAULTS.enterRadiusMeters) return null;

  // A position off by its own error is that much too near one house and too far from the other.
  const nearer = haversineMeters(place, here) - nearest.meters;
  if (nearer < Math.max(CLEARLY_NEARER_M, 2 * accuracy)) return null;

  const address = job.property.address;
  return {
    title: 'You may be at another job',
    message:
      `Your phone is at ${nearest.address}, which is also on your list today. This job is ${address}.\n\n` +
      `Start it only if you are at ${address}. Everything you record goes into this job's report.`,
  };
}
