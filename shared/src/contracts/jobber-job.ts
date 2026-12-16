/**
 * Jobber's jobs, as pages of this app (the office, 2026-12-02, with Jobber's
 * own job page beside the Schedule: "can we also make like this ... currently
 * it always go to inspection, this one should be created, also add a job
 * page").
 *
 * Read-only. The list is the jobs the sync already has a visit of, from this
 * app's own database; one job's page is read from Jobber when it is opened.
 */

import type { JobberNoteFile } from './jobber-day.js';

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
  /** The visit's instructions, as Jobber prints them under its title; absent on a copy read before they were asked for. */
  instructions?: string | null;
  /** The Texas day; null with no day yet. */
  date: string | null;
  /** ISO instant; null for Anytime or no day. */
  startAt: string | null;
  completed: boolean;
  team: string[];
  /**
   * The inspection here that carries this visit, and where it stands: the way
   * to invoice it from the job's page (2026-12-16). Null when none carries it;
   * absent on a copy read before it was asked for.
   */
  inspection?: { id: string; status: string } | null;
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
  /** Jobber's id for the client, for the client's page here; absent on a copy read before it was asked for. */
  clientId?: string | null;
  /** The address one line a part, as Jobber prints it. */
  addressLines: string[];
  /** The job on Jobber's own site. */
  url: string | null;
  /** Null when Jobber could not be read for them; empty when it has none. */
  lineItems: JobberJobLineItem[] | null;
  visits: JobberJobVisit[] | null;
  notes: JobberNote[];
  notesTotal: number;
  /**
   * The rest of Jobber's job page (2026-12-04: "make sure the notes are there,
   * like complete copy, and full job details the same as jobber"). Each is read
   * on its own: null when Jobber could not be read for it, and absent on a copy
   * read before it was asked for -- neither is "none".
   */
  /** Files on the job's notes that could not be put with one note. */
  noteFiles?: JobberNoteFile[] | null;
  noteFilesTotal?: number;
  /** Time tracked to the job. */
  labor?: JobberJobLabor[] | null;
  expenses?: JobberJobExpense[] | null;
  /** Jobber's own sums for the job: what it cost, what it brings, and the difference. */
  costing?: JobberJobCosting | null;
  /** The job's invoices, from this app's own copy of them: nothing is asked of Jobber. */
  invoices?: JobberBillingInvoice[];
  /**
   * Why a part could not be read, in Jobber's own words (2026-12-15, with the
   * Labor card saying only that it "could not be read"): a field Jobber does
   * not have, a permission the connection was not given, or too many
   * questions at once. Only for a part that is null above.
   */
  unread?: Partial<Record<'labor' | 'expenses' | 'costing', string>>;
  readAt: string;
}

/** A note as Jobber's Notes column shows it: who wrote it, when, its words and its files. */
export interface JobberNote {
  /** Empty for a note that is only files. */
  message: string;
  createdAt: string | null;
  /** Who wrote it; null when Jobber did not say or could not be read for it. */
  author?: string | null;
  files?: JobberNoteFile[];
}

/**
 * Puts each file with the note it was added with. Jobber lists a record's
 * files apart from its notes; a file made within two minutes of a note is that
 * note's, and a file with no note near it becomes a note of its own, as a note
 * with only pictures reads in Jobber. Newest first. The lists given are not changed.
 */
export function notesWithFiles(
  notes: readonly JobberNote[],
  files: readonly JobberNoteFile[],
  withinMs = 2 * 60_000,
): JobberNote[] {
  const out = notes.map((note) => ({ ...note, files: [...(note.files ?? [])] }));
  const at = (instant: string | null) => (instant ? new Date(instant).getTime() : Number.NaN);
  for (const file of files) {
    const made = at(file.createdAt);
    let nearest: (typeof out)[number] | null = null;
    let gap = withinMs;
    for (const note of out) {
      const distance = Math.abs(at(note.createdAt) - made);
      if (distance <= gap) {
        nearest = note;
        gap = distance;
      }
    }
    if (nearest) nearest.files.push(file);
    else out.push({ message: '', createdAt: file.createdAt, author: null, files: [file] });
  }
  return out.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

export interface JobberJobLabor {
  person: string | null;
  /** The Texas day. */
  date: string | null;
  /** ISO instants; `endAt` null while the clock is still running. */
  startAt: string | null;
  endAt: string | null;
  /** Seconds; null when Jobber gave none. */
  seconds: number | null;
  note: string | null;
}

export interface JobberJobExpense {
  title: string | null;
  description: string | null;
  /** The Texas day. */
  date: string | null;
  total: number | null;
}

export interface JobberJobCosting {
  revenue: number | null;
  cost: number | null;
  profit: number | null;
  /** Percent of revenue. */
  profitPercent: number | null;
}

/** An invoice as this app holds it, for a job's Billing and a client's Billing. */
export interface JobberBillingInvoice {
  /** This app's id: the invoice's page here. */
  id: string;
  number: string | null;
  subject: string;
  /** DRAFT, AWAITING_PAYMENT, PAID, BAD_DEBT or VOIDED. */
  status: string;
  /** Texas days. */
  issuedOn: string | null;
  dueOn: string | null;
  total: number;
  balance: number;
  jobNumber: string | null;
}

export interface JobberBillingPayment {
  invoiceId: string;
  invoiceNumber: string | null;
  paidOn: string;
  amount: number;
}

export interface JobberClientProperty {
  jobberPropertyId: string | null;
  address: string;
  /** The building here it is linked to, for its page; null when it is not linked. */
  buildingId: string | null;
}

export interface JobberClientVisit {
  jobberVisitId: string;
  title: string | null;
  instructions: string | null;
  jobberJobId: string | null;
  jobNumber: string | null;
  /** The Texas day; null when it has none yet. */
  date: string | null;
  /** ISO instant; null for Anytime. */
  startAt: string | null;
  completed: boolean;
  team: string[];
}

export interface JobberClientWork {
  kind: 'JOB' | 'QUOTE' | 'REQUEST';
  /** Jobber's id; a job's opens its page here. */
  jobberId: string;
  number: string | null;
  title: string | null;
  /** A job's standing by its visits; a quote's or a request's own status in Jobber's word. */
  status: string | null;
  standing: JobberJobStanding | null;
  /** A job's next or latest visit day; a quote's or request's day made. */
  date: string | null;
}

/**
 * One client, as Jobber's own client page lays it out (the office, 2026-12-04,
 * with that page beside the Schedule: "create that one"). Read-only.
 *
 * The name, contact details and notes are read from Jobber when the page opens.
 * The properties, the work, the schedule and the billing are this app's own
 * copies of what the sync and the invoice copy already hold.
 */
export interface JobberClientDetails {
  jobberClientId: string;
  name: string | null;
  companyName: string | null;
  archived: boolean;
  phones: { number: string; description: string | null; primary: boolean }[];
  emails: { address: string; description: string | null; primary: boolean }[];
  billingAddress: string | null;
  /** The client on Jobber's own site. */
  url: string | null;
  notes: JobberNote[];
  notesTotal: number;
  /** Null when the notes' files could not be read. */
  noteFiles: JobberNoteFile[] | null;
  properties: JobberClientProperty[];
  work: JobberClientWork[];
  visits: JobberClientVisit[];
  invoices: JobberBillingInvoice[];
  payments: JobberBillingPayment[];
  /** Everything paid on this client's invoices, as Jobber's "Lifetime value". */
  lifetimeValue: number;
  /** What is still owed on them, as Jobber's "Current balance". */
  balance: number;
  readAt: string;
}

/**
 * A Jobber client the office linked to one property here, for that property's
 * own page (the office, 2026-12-16, with the client page beside the property
 * page: "can we integrate together? because we are removing jobber as we
 * speak"). Read from this app's links; nothing is asked of Jobber.
 */
export interface JobberPropertyClient {
  jobberClientId: string;
  name: string | null;
}

/**
 * A technician's time at a job's property on one day, as the automatic
 * timesheet read it from where their phone was (the office, 2026-12-15, asked
 * what tracks labor once Jobber is removed: "Automatic time first. If the
 * phone was at the property that day, Labor shows that: arrival, departure,
 * hours inside. lets do it").
 */
export interface JobAutoLaborRow {
  technicianId: string;
  technician: string;
  /** The Texas day, `YYYY-MM-DD`. */
  date: string;
  /** ISO instants: when they first arrived and last left that day. */
  arrivedAt: string;
  leftAt: string;
  /** Inside the property's circle, in seconds: the hours. Stepping out to the van and back is not counted. */
  seconds: number;
  /** How much of it the phone was silent for and the rule carried through. */
  quietSeconds: number;
  /** The office corrected it by hand. */
  corrected: boolean;
}

export interface JobAutoLabor {
  rows: JobAutoLaborRow[];
  totalSeconds: number;
  /**
   * Other jobs at the same property on the same days: the time is the stay at
   * the property, so it is theirs as well, and is not divided between them.
   */
  sharedWithJobs: number;
}
