/**
 * Time and expenses entered on a Jobber job's page in this app (the office,
 * 2026-12-10, with Jobber's job page: "Add Time Entry", "Add Expense"; "the
 * other two here on app in our database"). Kept in this app only and shown
 * beside Jobber's own: nothing is sent to Jobber, and Jobber's totals do not
 * include them. Not on the Timesheet, which is GPS-tracked time only.
 */

/** Somebody who may be named on an entry: active in this organization. */
export interface JobCostPerson {
  id: string;
  name: string;
}

export interface JobTimeEntry {
  id: string;
  person: JobCostPerson;
  /** The Texas day, YYYY-MM-DD. */
  date: string;
  /** "HH:MM", 24-hour, Texas time; null when only a duration was given. */
  startTime: string | null;
  endTime: string | null;
  minutes: number;
  costPerHourCents: number;
  /** What the time cost: minutes at the hourly cost, to the cent. */
  totalCostCents: number;
  /** One of the job's Jobber visits, when the entry was for one. */
  jobberVisitId: string | null;
  note: string | null;
  createdAt: string;
}

export interface JobExpenseReceipt {
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface JobExpense {
  id: string;
  /** The Texas day, YYYY-MM-DD. */
  date: string;
  itemName: string;
  description: string | null;
  totalCents: number;
  accountingCode: string | null;
  /** Who is paid back for it; null: not reimbursable. */
  reimburseTo: JobCostPerson | null;
  receipt: JobExpenseReceipt | null;
  createdAt: string;
}

/** One Jobber job's entries made here, and the people an entry may name. */
export interface JobCosts {
  jobberJobId: string;
  timeEntries: JobTimeEntry[];
  expenses: JobExpense[];
  laborCostCents: number;
  expenseCents: number;
  people: JobCostPerson[];
}

export interface JobTimeEntryInput {
  personId: string;
  date: string;
  startTime?: string | null;
  endTime?: string | null;
  minutes: number;
  costPerHourCents: number;
  jobberVisitId?: string | null;
  note?: string | null;
}

export interface JobExpenseInput {
  date: string;
  itemName: string;
  description?: string | null;
  totalCents: number;
  accountingCode?: string | null;
  reimburseToId?: string | null;
}

/** A day is at most this long; an entry longer than it is two entries. */
export const JOB_TIME_ENTRY_MAX_MINUTES = 24 * 60;
/** A receipt: a photo or a PDF, at most 10 MB. */
export const JOB_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
export const JOB_RECEIPT_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'application/pdf'] as const;
export const JOB_RECEIPT_ACCEPT = '.jpg,.jpeg,.png,.heic,.pdf';

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes from "HH:MM" to "HH:MM" the same day; null when either is not a time or the end is not after the start. */
export function minutesBetween(start: string | null | undefined, end: string | null | undefined): number | null {
  const a = start ? TIME.exec(start) : null;
  const b = end ? TIME.exec(end) : null;
  if (!a || !b) return null;
  const minutes = Number(b[1]) * 60 + Number(b[2]) - (Number(a[1]) * 60 + Number(a[2]));
  return minutes > 0 ? minutes : null;
}

/** "HH:MM" that many minutes after the start, or null past midnight. */
export function timeAfter(start: string, minutes: number): string | null {
  const a = TIME.exec(start);
  if (!a || !Number.isInteger(minutes) || minutes < 0) return null;
  const total = Number(a[1]) * 60 + Number(a[2]) + minutes;
  if (total >= 24 * 60) return null;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** What the minutes cost at the hourly cost, rounded to the cent. */
export const timeEntryCostCents = (minutes: number, costPerHourCents: number) => Math.round((minutes * costPerHourCents) / 60);

export const isClockTime = (value: string) => TIME.test(value);
