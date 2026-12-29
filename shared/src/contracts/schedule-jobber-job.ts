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

/**
 * When on its day a visit is (the office, 2026-12-02: "the duration in hours,
 * why it is not changeable?"). As Jobber's small window has it: Anytime is a
 * whole day with no clock time, and Jobber keeps no length for one; with
 * Anytime unticked there is a start time, and the length in hours says when it
 * ends. The Texas clock, to the quarter hour, a day at most.
 */
export const visitClockFields = {
  /** The Texas clock, HH:MM; null for Anytime. */
  startTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM.')
    .nullable()
    .default(null),
  /** Read only with a start time: an Anytime visit has no length in Jobber. */
  durationHours: z
    .number({ message: 'How long, in hours.' })
    .gt(0, 'How long, in hours.')
    .max(24, 'A day at most.')
    .refine((hours) => Number.isInteger(hours * 4), 'To the quarter hour.')
    .default(1),
};

export interface JobberScheduleMoment {
  date: string;
  /** HH:MM:SS; left out for a whole day. */
  time?: string;
  timezone: string;
}

/**
 * A visit's start and end as Jobber's schedule takes them: the day alone for
 * Anytime, else the start time and the time the length ends at -- on the next
 * day when it runs past midnight.
 */
export function jobberScheduleOf(
  date: string,
  startTime: string | null,
  durationHours: number,
  timezone: string,
): { startAt: JobberScheduleMoment; endAt: JobberScheduleMoment } {
  if (startTime === null) return { startAt: { date, timezone }, endAt: { date, timezone } };
  const [hour, minute] = startTime.split(':').map(Number) as [number, number];
  const end = hour * 60 + minute + Math.round(durationHours * 60);
  const daysOn = Math.floor(end / 1440);
  const two = (value: number) => String(value).padStart(2, '0');
  // A YYYY-MM-DD is a date: noon UTC is that date everywhere.
  const endDate = daysOn
    ? new Date(Date.parse(`${date}T12:00:00.000Z`) + daysOn * 86_400_000).toISOString().slice(0, 10)
    : date;
  return {
    startAt: { date, time: `${startTime}:00`, timezone },
    endAt: { date: endDate, time: `${two(Math.floor((end % 1440) / 60))}:${two(end % 60)}:00`, timezone },
  };
}

/**
 * The kinds of inspection the small window can make (the office, 2026-12-16:
 * a job made there, "especially inspection, it should be search in inspection
 * page at the same time sync to jobber"). The visits the office books in
 * Jobber as inspections; a work order is not one, and is left as the title
 * says.
 */
export const SCHEDULE_JOB_INSPECTION_KINDS = [
  { value: 'OCCUPIED', label: 'Occupied inspection' },
  { value: 'MOVE_IN', label: 'Move-in inspection' },
  { value: 'MOVE_OUT', label: 'Move-out inspection' },
  { value: 'BACK_TO_MARKET', label: 'Back-to-market inspection' },
  { value: 'HVAC', label: 'HVAC inspection' },
] as const;
export type ScheduleJobInspectionKind = (typeof SCHEDULE_JOB_INSPECTION_KINDS)[number]['value'];

export const scheduleJobberJobCreateSchema = z.object({
  /** Made once by the form: a retried Save never makes a second job. */
  requestKey: z.string().uuid(),
  propertywareBuildingId: z.string().uuid('Choose the client or address.'),
  propertywareUnitId: z.string().uuid().nullable().default(null),
  title: z.string().trim().max(255).default(''),
  /**
   * The kind of inspection the office says this job is; null to leave it as
   * the title says, as before. Chosen, the job is sent to Jobber named so that
   * it is read as that inspection, and it is an inspection here by the time
   * Save answers.
   */
  inspectionType: z
    .enum(SCHEDULE_JOB_INSPECTION_KINDS.map((kind) => kind.value) as [ScheduleJobInspectionKind, ...ScheduleJobInspectionKind[]])
    .nullable()
    .default(null),
  instructions: z.string().max(10_000).default(''),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.'),
  ...visitClockFields,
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
  /**
   * The inspection the visit became here, read back as Save answers
   * (2026-12-16); null when it is not one here -- other work, or one the sync
   * could not bring in yet. Absent from a server before this existed.
   */
  inspection?: { id: string; inspectionType: string } | null;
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

/**
 * A work order's job, named as the office names one in Jobber (2026-12-02,
 * with a visit of theirs beside the form: "make the naming of the job the
 * same as jobber"):
 *
 *   12419 Iris Hollow Way - Zone 4 - General Maintenance - #44833
 *
 * The street line, the zone, the work order's category, its number. A part
 * the work order does not carry is left out, not invented.
 */
export function workOrderJobberTitle(input: {
  address: string | null | undefined;
  zone: string | null | undefined;
  category: string | null | undefined;
  number: number | null | undefined;
}): string {
  const street = input.address?.split(',')[0]?.trim() || null;
  const digits = input.zone?.match(/\d+/)?.[0];
  const zone = digits ? `Zone ${Number(digits)}` : null;
  const category = input.category?.trim() || null;
  const number = input.number === null || input.number === undefined ? null : `#${input.number}`;
  return [street, zone, category, number].filter(Boolean).join(' - ').slice(0, 255);
}

/**
 * The kind's words in a job's title, as the office writes them in Jobber
 * ("Move in inspection", not the chip's "Move-in inspection"). Each is read by
 * the Jobber sync as its own kind (`DEFAULT_VISIT_TYPE_RULES`).
 */
export const INSPECTION_JOB_TITLE_WORDS: Record<ScheduleJobInspectionKind, string> = {
  OCCUPIED: 'Occupied inspection',
  MOVE_IN: 'Move in inspection',
  MOVE_OUT: 'Move out inspection',
  BACK_TO_MARKET: 'Back to market inspection',
  HVAC: 'HVAC inspection',
};

/** What an inspection job's title is written from, read for the address chosen. */
export interface ScheduleJobTitleParts {
  /** The street line. */
  address: string | null;
  /** The zone's number, from the tenant report; null where it names none. */
  zone: string | null;
}

/**
 * An inspection's job, named as the office names one in Jobber (2026-12-29,
 * with a visit of theirs beside the form: "can we auto fill the title? so that
 * user cant type"):
 *
 *   12 Sample St - Zone 2 - Move in inspection
 *
 * The street line, the zone, the kind. A zone nobody has filed is left out,
 * not invented.
 */
export function inspectionJobTitle(input: {
  address: string | null | undefined;
  zone: string | null | undefined;
  kind: ScheduleJobInspectionKind;
}): string {
  const words = INSPECTION_JOB_TITLE_WORDS[input.kind];
  const digits = input.zone?.match(/\d+/)?.[0];
  const zone = digits ? `Zone ${Number(digits)}` : null;
  const lead = [input.address?.split(',')[0]?.trim() || null, zone].filter(Boolean).join(' - ');
  // The kind is never what is cut from a long address.
  return [lead.slice(0, 255 - words.length - 3), words].filter(Boolean).join(' - ');
}

/** The order the office asked for them in (2026-12-03): "contact,gate,lockbox and key information". */
const ACCESS_ORDER = ['Gate Code', 'Lockbox Code', 'Key Information'];

/**
 * Its instructions, as the office writes them on the visit: what is wrong,
 * then who to ask for and their number --
 * "Ac works fine but ... - Sample Tenant - 5550100".
 *
 * Then the building's gate code, lockbox code and key information from
 * Propertyware, a line each, when the form was given them (2026-12-03: "can e
 * also imort the gate code, lockbox and key information from pW?? put it in
 * instruction"). One Propertyware has nothing for is left out.
 */
export function workOrderJobberInstructions(input: {
  description: string | null | undefined;
  tenants: ReadonlyArray<{ name: string | null; phone: string | null }>;
  access?: ReadonlyArray<{ label: string; value: string }>;
}): string {
  const tenant = input.tenants.find((person) => person.name?.trim() || person.phone?.trim());
  const first = [input.description?.trim(), tenant?.name?.trim(), tenant?.phone?.trim()].filter(Boolean).join(' - ');
  const rank = (label: string) => ACCESS_ORDER.indexOf(label) + 1 || ACCESS_ORDER.length + 1;
  const access = [...(input.access ?? [])]
    .filter((field) => field.value.trim())
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map((field) => `${field.label}: ${field.value.trim()}`);
  return [first, ...access].filter(Boolean).join('\n').slice(0, 10_000);
}

/**
 * The same window's job with "Send to Jobber" switched off (the office,
 * 2026-12-16, testing the console with the phone: "i dont want to synch jobber
 * with this test ... not the more option, i wanna just this modal").
 *
 * It is made in this app and nowhere else: a work-order job as the maintenance
 * app hands one over -- a property, a title, instructions, a person, a day --
 * which walks no rooms and scores no checklist, so a title is all it needs.
 * Line items are Jobber's price list and are not part of it.
 */
export const scheduleAppJobCreateSchema = scheduleJobberJobCreateSchema.omit({ lineItems: true, inspectionType: true });
export type ScheduleAppJobCreate = z.infer<typeof scheduleAppJobCreateSchema>;

export interface ScheduleAppJobResult {
  inspectionId: string;
}
