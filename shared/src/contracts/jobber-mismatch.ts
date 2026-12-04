import type { JobberDaySide, JobberDayState } from './jobber-day.js';

/**
 * The daily check that work here and in Jobber agree (2026-12-04).
 *
 * "All jobs are not synced in both platforms": the Day view could show every
 * difference, but only for the one day somebody opened, so work that was out
 * of step -- 40 work orders on nobody's phone, 16 of them done in Jobber -- sat
 * unnoticed until a technician had nothing to do. Once a day the server reads
 * the same comparison for every day from a week back to two weeks ahead and
 * keeps the list, so the office sees it in one place, and sees how long each
 * difference has stood.
 *
 * Reads only what the sync stored: nothing asks Jobber, and nothing is billed.
 */

/** One piece of work the two systems disagree about, as the Day view words it. */
export interface JobberMismatch {
  /** The inspection id, else `jobber:<visit id>`: one entry a piece of work, however many days it touches. */
  key: string;
  /** The Texas day, `YYYY-MM-DD`, it is on here; for work only Jobber has, Jobber's day. */
  date: string;
  /** The most pressing difference. Never `MATCHES`. */
  state: Exclude<JobberDayState, 'MATCHES'>;
  /** Every difference that applies, in words. */
  differences: string[];
  property: string;
  inspectionId: string | null;
  jobberVisitId: string | null;
  /** e.g. OCCUPIED; null for a Jobber visit whose type is not known. */
  inspectionType: string | null;
  /** A work order from the maintenance app. */
  workOrder: boolean;
  here: JobberDaySide | null;
  jobber: (JobberDaySide & { title: string | null; completed: boolean }) | null;
  /** A change of ours is queued for Jobber and not sent yet: it may close on its own. */
  waitingToSend: boolean;
  /** The Texas day of the first check that found it this way, unbroken since. */
  since: string;
}

export interface JobberMismatchCheck {
  checkedAt: string;
  /** What started it: the daily schedule, or somebody pressing Check now. */
  trigger: 'SCHEDULE' | 'CONSOLE';
  /** The Texas days read, inclusive. */
  from: string;
  to: string;
  /** When the sync last finished a run, as the check read it. */
  syncCompletedAt: string | null;
  /**
   * The sync had not finished a run for over half an hour when the check read
   * the days, so it compared what Jobber said then, not now.
   */
  syncStale: boolean;
  /** Most pressing first, then by day. */
  mismatches: JobberMismatch[];
  /**
   * Jobber's work on those days that is not an inspection here -- cleaning,
   * turnovers, repairs -- counted, not listed: it is not in the app by design,
   * and the Day view and the technician map show each one.
   */
  otherWork: number;
}
