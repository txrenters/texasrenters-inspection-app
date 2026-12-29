/**
 * The office's notes on a visit's job, as the technician on it reads them on
 * the phone (the office, 2026-12-29, with a note about a tenant's new day and
 * a mould problem on a job's page: "i think the app should able to see it" --
 * "make it show to techniciamn").
 *
 * Every note on the job, read-only: the ones kept in this app, and the copy
 * this app holds of Jobber's. Words, who and when; a note's files are counted
 * and stay with the office.
 */

/** The most notes a visit's job is read with: the newest. */
export const OFFICE_JOB_NOTES_MOST = 50;

export interface OfficeJobNote {
  /** Unique in the list: this app's id, or Jobber's with `jobber:` before it. */
  id: string;
  /** `APP`: written on the job's page here. `JOBBER`: this app's copy of a note in Jobber. */
  source: 'APP' | 'JOBBER';
  text: string;
  /** Who wrote it. Null when this app does not know: a Jobber note's copy carries no name. */
  author: string | null;
  /** ISO 8601. Null when Jobber gave none. */
  createdAt: string | null;
  /** How many photographs and PDFs the office put on it. They are not sent to the phone. */
  files: number;
}

export interface OfficeJobNotes {
  /** Newest first; a note with no time last. Empty for a visit that is in no Jobber job. */
  notes: OfficeJobNote[];
}
