import { z } from 'zod';

/**
 * A job made in Jobber from the Schedule's small window (the office,
 * 2026-12-02: "create a job here ... and it should reflect in jobber also,
 * that the main point", and "line item should not be required only the client
 * is required").
 *
 * It is Jobber's own job, made as the office makes one there: a property, a
 * title, line items from Jobber's Products & Services, one visit on a day with
 * a person on it. Nothing is made in this app by the request itself -- the
 * visit comes back through the sync like any other, and becomes an inspection
 * here when its title names one, exactly as a job typed into Jobber does.
 */
export const SCHEDULE_JOBBER_JOB_MAX_LINES = 20;

export const scheduleJobberJobCreateSchema = z.object({
  /** Made once by the form: a retried Save never makes a second job. */
  requestKey: z.string().uuid(),
  propertywareBuildingId: z.string().uuid('Choose the client or address.'),
  propertywareUnitId: z.string().uuid().nullable().default(null),
  title: z.string().trim().max(255).default(''),
  instructions: z.string().max(10_000).default(''),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.'),
  /** Who the visit is for; null for nobody yet. */
  technicianId: z.string().uuid().nullable().default(null),
  /**
   * Jobber's Products & Services, by id. The name and the price are read from
   * Jobber on the server: a price is never taken from the browser.
   */
  lineItems: z
    .array(
      z.object({
        productOrServiceId: z.string().min(1).max(200),
        quantity: z.number().gt(0, 'A quantity above zero.').max(999).default(1),
      }),
    )
    .max(SCHEDULE_JOBBER_JOB_MAX_LINES, `At most ${SCHEDULE_JOBBER_JOB_MAX_LINES} line items.`)
    .refine((lines) => new Set(lines.map((line) => line.productOrServiceId)).size === lines.length, 'A line item is on it once.')
    .default([]),
});
export type ScheduleJobberJobCreate = z.infer<typeof scheduleJobberJobCreateSchema>;

/** One of Jobber's Products & Services, as its Add Line Item list shows it. */
export interface JobberLineItemOption {
  id: string;
  name: string;
  description: string | null;
  /** Jobber's own price for one; null when it has none. */
  unitPrice: number | null;
  /** `SERVICE` or `PRODUCT`, as Jobber groups them. */
  category: string | null;
}

export interface JobberLineItemCatalog {
  items: JobberLineItemOption[];
  /** Whether Save can send a job to Jobber now, and if not, why -- in the office's words. */
  canSend: boolean;
  reason: string | null;
}

export interface ScheduleJobberJobResult {
  jobberJobId: string;
  jobberVisitId: string;
  /** Jobber's job number, when it gave one. */
  jobNumber: number | null;
}

/**
 * What the visit is called in Jobber: the title typed, else the line items
 * by name -- "Move In Inspection + Filter Change" -- so a job made of an
 * inspection's line alone is still read as that inspection by the sync.
 */
export function scheduleJobberJobTitle(title: string, lineNames: readonly string[]): string | null {
  const typed = title.trim();
  if (typed) return typed;
  return lineNames.length ? lineNames.join(' + ').slice(0, 255) : null;
}
