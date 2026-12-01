/**
 * Jobber's jobs, as pages of this app (the office, 2026-12-02, with Jobber's
 * own job page beside the Schedule: "can we also make like this ... currently
 * it always go to inspection, this one should be created, also add a job
 * page").
 *
 * Read-only. The list is the jobs the sync already has a visit of, from this
 * app's own database; one job's page is read from Jobber when it is opened.
 */

export const JOBBER_JOB_STANDINGS = ['LATE', 'TODAY', 'UPCOMING', 'COMPLETED', 'UNSCHEDULED'] as const;
/** Where a job stands by its visits: one still to do on a day gone is late, as Jobber marks it. */
export type JobberJobStanding = (typeof JOBBER_JOB_STANDINGS)[number];

export const JOBBER_JOB_STANDING_LABEL: Record<JobberJobStanding, string> = {
  LATE: 'Late',
  TODAY: 'Today',
  UPCOMING: 'Upcoming',
  COMPLETED: 'Completed',
  UNSCHEDULED: 'Unscheduled',
};

/**
 * From the visits' Texas days and whether each is done. A day gone with a
 * visit still to do is late; else one today; else one to come; all done is
 * completed; no visit with a day is unscheduled.
 */
export function jobberJobStanding(visits: readonly { date: string | null; completed: boolean }[], today: string): JobberJobStanding {
  const open = visits.filter((visit) => !visit.completed);
  if (!visits.length || (open.length > 0 && open.every((visit) => !visit.date))) return 'UNSCHEDULED';
  if (!open.length) return 'COMPLETED';
  if (open.some((visit) => visit.date && visit.date < today)) return 'LATE';
  if (open.some((visit) => visit.date === today)) return 'TODAY';
  return 'UPCOMING';
}

export interface JobberJobListItem {
  jobberJobId: string;
  /** Jobber's job number. */
  number: string | null;
  /** Its latest visit's title: the stored visits carry no job title. */
  title: string | null;
  client: string | null;
  /** The property's street line. */
  address: string | null;
  standing: JobberJobStanding;
  visits: number;
  visitsCompleted: number;
  /** The Texas days of its first and last visits the sync has. */
  firstDate: string | null;
  lastDate: string | null;
  /** Everyone on its visits, by name. */
  team: string[];
}

export interface JobberJobList {
  items: JobberJobListItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface JobberJobVisit {
  jobberVisitId: string;
  title: string | null;
  /** The Texas day; null with no day yet. */
  date: string | null;
  /** ISO instant; null for Anytime or no day. */
  startAt: string | null;
  completed: boolean;
  team: string[];
}

export interface JobberJobLineItem {
  name: string | null;
  description: string | null;
  quantity: number | null;
  unitPrice: number | null;
  totalPrice: number | null;
}

/** One job, as Jobber's own job page lays it out. */
export interface JobberJobDetails {
  jobberJobId: string;
  number: string | null;
  title: string | null;
  /** `ONE_OFF` or `RECURRING`, as Jobber has it. */
  jobType: string | null;
  /** Jobber's own word for it: `active`, `archived`, `requires_invoicing`, ... */
  jobStatus: string | null;
  standing: JobberJobStanding;
  /** Texas days. */
  startDate: string | null;
  endDate: string | null;
  completedAt: string | null;
  total: number | null;
  instructions: string | null;
  client: string | null;
  /** The address one line a part, as Jobber prints it. */
  addressLines: string[];
  /** The job on Jobber's own site. */
  url: string | null;
  /** Null when Jobber could not be read for them; empty when it has none. */
  lineItems: JobberJobLineItem[] | null;
  visits: JobberJobVisit[] | null;
  notes: { message: string; createdAt: string | null }[];
  notesTotal: number;
  readAt: string;
}
