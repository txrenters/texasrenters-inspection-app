import { Alert } from 'react-native';

import { lastPlace, type LastPlace } from '../location/last-place';
import { texasToday } from '../utils/job-day';
import { visitPlace } from '../utils/next-visit';
import { startAheadWarning, type StartAheadWarning } from '../utils/start-ahead';
import { otherJobsToday, startElsewhereWarning, type StartCheckJob } from '../utils/start-elsewhere';

/**
 * How long a press may wait for the phone to say where it last was.
 *
 * `lastPlace` never waits on a new fix, so this is normally a few
 * milliseconds. It is a limit for the phone that does not answer: the job then
 * starts, as it does with no position at all.
 */
export const PLACE_WAIT_MS = 250;

function heldPlace(): Promise<LastPlace | undefined> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => resolve(undefined), PLACE_WAIT_MS);
    void lastPlace()
      .catch(() => undefined)
      .then((place) => {
        clearTimeout(limit);
        resolve(place);
      });
  });
}

const ask = (warning: StartAheadWarning, start: () => void) =>
  Alert.alert(warning.title, warning.message, [
    { text: 'Not this job', style: 'cancel' },
    { text: 'Start anyway', onPress: start },
  ]);

/** A press is being looked at: a second one in that moment is the same press. */
let looking = false;

/**
 * Start job, and Start Visit on a work order: starts on the tap unless the job
 * looks like the wrong one, and then asks first. Booked for a later day
 * (`startAheadWarning`), or the phone is at another of today's jobs
 * (`startElsewhereWarning`).
 *
 * The position is asked for only when there is another job today it could be
 * at, so a technician with one job left never waits at all.
 */
export function askBeforeStart(job: StartCheckJob, openJobs: readonly StartCheckJob[], start: () => void): void {
  if (looking) return;
  const today = texasToday();
  const ahead = startAheadWarning(job.scheduledAt, job.property.address, today);
  if (ahead) {
    ask(ahead, start);
    return;
  }
  if (!visitPlace(job) || !otherJobsToday(job, openJobs, today).length) {
    start();
    return;
  }
  looking = true;
  void heldPlace()
    .then((place) => startElsewhereWarning(job, openJobs, place, today))
    // Whatever went wrong with the check, the job still starts.
    .catch(() => null)
    .then((elsewhere) => {
      looking = false;
      if (elsewhere) ask(elsewhere, start);
      else start();
    });
}
