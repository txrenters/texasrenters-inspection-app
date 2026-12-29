import { z } from 'zod';

import type { TaskPhoto } from './technician-task.js';

/**
 * A task or an event made on the Schedule (2026-12-01), as Jobber's calendar
 * has them: a click on a person's empty ground, a title, a day, how long.
 *
 * The app's own record. It is not a Jobber visit and is not sent to Jobber.
 * Made only while JOBBER_SCHEDULE_EDITS is `test` or `live`, and kept apart by
 * the mode it was made in: what the office made while testing is left behind
 * at go-live.
 */
export const SCHEDULE_ITEM_KINDS = ['TASK', 'EVENT'] as const;
export type ScheduleItemKind = (typeof SCHEDULE_ITEM_KINDS)[number];

export const scheduleItemCreateSchema = z
  .object({
    /** Made once by the form: a retried Save returns the item the first one made. */
    requestKey: z.string().uuid(),
    kind: z.enum(SCHEDULE_ITEM_KINDS),
    title: z.string().trim().min(1, 'Give it a title.').max(255),
    details: z.string().max(10_000).default(''),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.'),
    /** The Texas clock; null for Anytime. */
    startTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM.')
      .nullable(),
    durationHours: z
      .number({ message: 'How long, in hours.' })
      .gt(0, 'How long, in hours.')
      .max(24, 'A day at most.')
      .refine((hours) => Number.isInteger(hours * 4), 'To the quarter hour.'),
    /** Where a task is, when it is somewhere: one of this app's properties. Never for an event. */
    propertywareBuildingId: z.string().uuid().nullable().default(null),
    /** Or a supply store of the office's list (2026-12-29): a task to pick something up. Never with a property, never for an event. */
    supplyStoreId: z.string().uuid().nullable().default(null),
    /**
     * The office wants the task's time (2026-12-08): whoever it is for starts
     * it on their phone and its clock runs until they complete it, as a job's
     * does. Never for an event.
     */
    trackTime: z.boolean().default(false),
    technicianIds: z
      .array(z.string().uuid())
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'A person is on it once.'),
  })
  .superRefine((value, context) => {
    if (value.kind === 'EVENT' && value.technicianIds.length)
      context.addIssue({ code: 'custom', path: ['technicianIds'], message: 'An event is for everyone: nobody is assigned to it.' });
    if (value.kind === 'EVENT' && value.propertywareBuildingId)
      context.addIssue({ code: 'custom', path: ['propertywareBuildingId'], message: 'An event has no address.' });
    if (value.kind === 'EVENT' && value.supplyStoreId)
      context.addIssue({ code: 'custom', path: ['supplyStoreId'], message: 'An event has no address.' });
    if (value.propertywareBuildingId && value.supplyStoreId)
      context.addIssue({ code: 'custom', path: ['supplyStoreId'], message: 'A task is at an address or at a store, not both.' });
    if (value.kind === 'EVENT' && value.trackTime)
      context.addIssue({ code: 'custom', path: ['trackTime'], message: 'An event has no time to track: nobody does it.' });
  });
export type ScheduleItemCreate = z.infer<typeof scheduleItemCreateSchema>;

export const scheduleItemCompleteSchema = z.object({ completed: z.boolean() });

/** One task or event on a Texas day, as the calendar draws it. */
export interface ScheduleDayItem {
  id: string;
  kind: ScheduleItemKind;
  title: string;
  details: string;
  /** The Texas day, `YYYY-MM-DD`. */
  date: string;
  /** ISO instant; null for Anytime. */
  startAt: string | null;
  durationMinutes: number;
  /** Who a task is for, by name. Empty for nobody yet, and for an event. */
  team: { technicianId: string; name: string }[];
  completed: boolean;
  /** Where a task is, as the address read when it was saved; null or absent for none. */
  address?: string | null;
  /** The property that address was, while it still exists. */
  buildingId?: string | null;
  /**
   * Where the address is on the map when it is no property here (2026-12-29): one of Jobber's tasks at a
   * supply store. Looked up once by the sync; null or absent until then, and for an address found nowhere.
   */
  place?: { latitude: number; longitude: number } | null;
  /** Made while the office was testing: here only until go-live, then left behind. */
  mode: 'test' | 'live';
  /**
   * Its place among its person's Anytime cards, where the office dragged it to (2026-12-23): lowest first,
   * with the visits of the same day. Absent when nobody has put that day in order.
   */
  routeOrder?: number | null;
  /**
   * It cannot be completed without a photograph (2026-12-08): every task made
   * in this app since then. Absent or false for an older task, an event, and
   * one of Jobber's.
   */
  photoRequired?: boolean;
  /** The office asked for its time: it is started on the phone, and its clock runs to Completed. */
  trackTime?: boolean;
  /** When whoever it is for started it. Only with `trackTime`. */
  startedAt?: string | null;
  completedAt?: string | null;
  /** The photographs of the work, oldest first. */
  photos?: TaskPhoto[];
  /**
   * Jobber's own task, as the sync last read it (2026-12-08): "Key
   * information". Shown and never changed here -- it cannot be ticked or
   * deleted from this app. Absent for one made in this app.
   */
  source?: 'jobber';
  /** Who Jobber has on it, by name, a technician here or not. Only with `source`. */
  jobberTeam?: string[];
  /** The client Jobber has it under. Only with `source`. */
  client?: string | null;
}

/**
 * A supply store the office sends technicians to (2026-12-29): picked for a task, so its address is never
 * typed. Store locations (c) OpenStreetMap contributors.
 */
export interface SupplyStoreOption {
  id: string;
  name: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  phone: string | null;
  latitude: number;
  longitude: number;
}

/** A store on one line, as a task at it says where: "The Home Depot, 18251 Gulf Freeway, Webster, TX 77598". */
export const supplyStoreLine = (store: Pick<SupplyStoreOption, 'name' | 'addressLine1' | 'city' | 'state' | 'postalCode'>) =>
  `${store.name}, ${store.addressLine1}, ${store.city}, ${store.state} ${store.postalCode}`;

/** Somebody a task can be given to. */
export interface ScheduleAssignee {
  technicianId: string;
  name: string;
}
