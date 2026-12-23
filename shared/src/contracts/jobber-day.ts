/**
 * One Texas day, the console's inspections set beside the Jobber visits the
 * sync last saved (console-development, 2026-10-09).
 *
 * Read-only: it is built from what the sync has already stored and never calls
 * Jobber, so opening it costs nothing against Jobber's rate limit and cannot
 * race the sync for a token.
 */

import type { JobberScheduleEdits, JobberVisitPendingChange } from './jobber-visit-change.js';
import type { JobberNote } from './jobber-job.js';
import type { ScheduleDayItem } from './schedule-item.js';

/**
 * Where a visit stands between the two systems, most urgent first. A row
 * carries the first that applies; `differences` lists all that do.
 */
export type JobberDayState =
  /** Cancelled here; Jobber still has the visit on the day, open. */
  | 'CANCELLED_HERE'
  /** Submitted or finished here; Jobber has not been told it is done. */
  | 'DONE_HERE'
  /** Jobber says the visit is completed; it is still open here. */
  | 'DONE_IN_JOBBER'
  /** Linked, but the last full sync did not see it: deleted in Jobber, or moved to Unscheduled. */
  | 'UNSEEN'
  /** The two systems put it on different days. */
  | 'DAY_DIFFERS'
  /** Same day, different clock time. */
  | 'TIME_DIFFERS'
  /** Different person on it (only when Jobber names anybody). */
  | 'TECHNICIAN_DIFFERS'
  /**
   * A work order's day and technician were sent to Jobber and refused, or
   * could not be sent (2026-12-18): the one way a work order assigned here is
   * not in Jobber. `differences` carries the reason.
   */
  | 'NOT_SENT_TO_JOBBER'
  /** An inspection here with no Jobber visit linked. */
  | 'NOT_IN_JOBBER'
  /** A work order's day and technician are on their way to Jobber, or just went: nothing to do. */
  | 'SENDING_TO_JOBBER'
  /** A visit named as an inspection in Jobber that did not become one here. */
  | 'ONLY_IN_JOBBER'
  | 'MATCHES';

export interface JobberDaySide {
  /** ISO instant, or null for a whole-day / untimed visit. */
  startAt: string | null;
  /** The person on it, as each system names them. */
  technician: string | null;
}

export interface JobberDayRow {
  /** Stable for the day: the inspection id, else `jobber:<visit id>`. */
  key: string;
  inspectionId: string | null;
  jobberVisitId: string | null;
  /** The property as the office knows it: the building, else Jobber's street. */
  property: string;
  /**
   * A work order from the maintenance app (2026-11-26): whether it is approved
   * and its estimate, as the last hand-off said. The maintenance app now sends
   * THMP's work orders approved or not; approving them is to be done here.
   * Absent for anything that is not a work order.
   */
  workOrder?: JobberDayWorkOrder | null;
  /**
   * Where it is on the map (2026-11-26): the inspection's building, else the
   * building Jobber's property is linked to. Null when neither is known.
   */
  buildingId?: string | null;
  /** e.g. OCCUPIED; null for a Jobber-only visit whose type is not known yet. */
  inspectionType: string | null;
  /** The inspection's own status here; null when there is no inspection. */
  status: string | null;
  /** Console technician id this row is grouped under; null for nobody. */
  technicianId: string | null;
  /**
   * Everyone on it here, `technicianId` first (2026-11-25): a visit Jobber has
   * two people on is in both their columns, as on Jobber's calendar. Empty for
   * nobody. Absent on a day read before this existed.
   */
  technicianIds?: string[];
  here: (JobberDaySide & JobberDayHereExtras) | null;
  jobber: (JobberDaySide & { title: string | null; completed: boolean } & JobberVisitExtras) | null;
  state: JobberDayState;
  /** Every difference that applies, in words. Empty when they match. */
  differences: string[];
  /**
   * A change of ours is queued for Jobber and not sent yet. While it is, the
   * sync holds Jobber's copy back, so a difference here may close on its own.
   */
  waitingToSend: boolean;
  /** Why a Jobber-only visit did not become an inspection, in the sync's words. */
  importNote: string | null;
  /**
   * A work order with a Jobber job and no visit there, and nothing on its way:
   * "Send to Jobber" is offered (2026-12-18). Absent or false for anything else.
   */
  canSendToJobber?: boolean;
  /**
   * The job the inspection was booked in (2026-11-20), so the Schedule draws
   * one card a job. Absent or null for a visit booked before jobs, or one only
   * Jobber has.
   */
  job?: JobberDayJob | null;
  /**
   * Jobber work that is not an inspection -- a work order, a key pickup --
   * drawn on the calendar so it holds what Jobber's does (2026-11-25).
   * Read-only: nothing here sends it anywhere.
   */
  jobberWork?: boolean;
  /**
   * What the office changed on it in the Schedule's windows that Jobber does
   * not show yet (2026-12-01). `jobber` above already has it laid over.
   */
  change?: JobberVisitPendingChange | null;
  /**
   * A task or an event made on the Schedule, drawn as a card (2026-12-01).
   * Set by the console when it lays the day's `items` among the visits; a
   * row with one is not a visit and has neither an inspection nor Jobber's.
   */
  item?: ScheduleDayItem | null;
}

/**
 * A work order's job as booked in Jobber: its next visit still to do, else its
 * latest one. `scheduled` false when the job has no visit the sync holds.
 */
export interface WorkOrderJobberSchedule {
  scheduled: boolean;
  /** The visit's day (Texas), when it has one. */
  date: string | null;
  /** The clock start; null for Anytime. */
  startAt: string | null;
  /** Who Jobber has on it, as Jobber names them; empty for nobody. */
  team: string[];
  completed: boolean;
}

/** Where a work order stands before anyone goes: approved or not, and its estimate. */
export interface JobberDayWorkOrder {
  /** False while the maintenance app's work order has no approved date. */
  approved: boolean;
  /** Dollars; null when nobody has estimated it yet. */
  estimate: number | null;
  /** The maintenance app marked it an emergency: its card and its row are drawn red (the office, 2026-12-01). */
  emergency: boolean;
  /**
   * Where the maintenance app has the work, in its own words (2026-12-08):
   * "Assigned - Waiting on Scheduling", "COMPLETED - VERIFIED - WAITING ON
   * BILL". Null when the hand-off names none; absent on a copy read before it
   * was carried.
   */
  serviceStatus?: string | null;
  /** The maintenance app has the work as finished: that status says completed, or it has a completed date. */
  finished?: boolean;
  /**
   * The day the maintenance app asked for, `YYYY-MM-DD`: the day the tenant allowed entry, else the day it
   * was to be finished by (2026-12-23). Not a booking -- nobody is on it for that day until the office
   * schedules it -- and so said apart from the day the visit is filed on, which with no day asked for is
   * only the day the work order arrived. Null when the hand-off names none; absent on an older copy.
   */
  requestedDay?: string | null;
}

/** A row's job: its number, its title, and every kind of work in it, the lead first. */
export interface JobberDayJob {
  id: string;
  number: string;
  title: string;
  /** Inspection types still live in the job, the lead first: ["HVAC", "OCCUPIED"]. */
  kinds: string[];
}

export interface JobberDayTechnician {
  /** Console technician id; null groups the visits nobody here is on. */
  technicianId: string | null;
  name: string;
  /** Inspections here on the day, cancelled ones left out. */
  here: number;
  /** Visits named as inspections in Jobber on the day for this person. */
  inJobber: number;
  /** Of `here`, how many are submitted or finished. */
  done: number;
  /** Rows of this person's that do not match. */
  differences: number;
}

/**
 * What Jobber's visit popup shows beside the title (2026-11-25): the job's
 * number, the visit's Details, and the whole address. Optional on a day read
 * before they were carried.
 */
/**
 * What this app itself knows of a visit, for its popup on the Schedule
 * (2026-12-21: "i want all pop up to be the same we cant rely on jobber since
 * we are trying to remove it"). A visit Jobber does not have draws the same
 * popup as one it has, from these. Absent on a day read before they were carried.
 */
export interface JobberDayHereExtras {
  /**
   * What its popup shows under Details: for a work order, the description the
   * maintenance app sent with it; for anything else, the office's notes on the
   * visit (the office, 2026-12-21: "for details - this is the description form
   * the maintenance db ... for instruction leave it empty the office will give
   * instruction manually").
   */
  details?: string | null;
  /** The instructions the office wrote for the visit. Empty until somebody writes them. */
  instructions?: string | null;
  /**
   * The title the office gave the visit (2026-12-22): what a job made in the Schedule's window was
   * called, or what Edit visit named it since. Null when it has none: it goes by its job or its property.
   */
  title?: string | null;
  /** The property's whole address, as the popup's Location. */
  address?: string | null;
  /**
   * Its place among its technician's Anytime visits that day, as "Optimize route" saved it (2026-12-22):
   * 0 first. Null when no order was saved, or it is not in the one that was.
   */
  order?: number | null;
  /** ISO instant its hours end, with `startAt`: what Edit visit opens with. Null for Anytime. */
  endAt?: string | null;
}

export interface JobberVisitExtras {
  jobNumber?: string | null;
  /** Jobber's ids for the visit's job and client (2026-12-04): their pages here. Absent on a day read before they were carried. */
  jobId?: string | null;
  clientId?: string | null;
  details?: string | null;
  address?: string | null;
  /**
   * Where the office dragged it among the day's Anytime work in Jobber
   * (`overrideOrder`, 2026-11-25): Jobber lists a person's Anytime visits by
   * it, lowest first.
   */
  order?: number | null;
}

export interface JobberDayOtherWork extends JobberVisitExtras {
  jobberVisitId: string;
  /** The building Jobber's property is linked to, for the map; null when unlinked. */
  buildingId?: string | null;
  title: string | null;
  property: string;
  technician: string | null;
  /** The technician here it is filed under, by Jobber's assignee email; null for nobody (2026-11-25). */
  technicianId: string | null;
  /** Everyone on it here, `technicianId` first; empty for nobody. */
  technicianIds: string[];
  startAt: string | null;
  /** Jobber has it completed. */
  completed: boolean;
  /** Why the sync left it alone: not an inspection, a filter delivery, ignored by the office. */
  reason: string;
  /** The office's changes Jobber does not show yet; already laid over the fields above. */
  change?: JobberVisitPendingChange | null;
}

/**
 * One visit Jobber has with no day yet: a card of the Schedule's Unscheduled
 * panel, as Jobber's own (the office, 2026-12-10, with Jobber's panel: "in
 * jobber the unscheduled is already assigned by technicians, so when select or
 * filter by team the unscheduled card also change").
 */
export interface JobberUnscheduledVisit extends JobberVisitExtras {
  jobberVisitId: string;
  title: string | null;
  property: string;
  /** The building Jobber's property is linked to; null when unlinked. */
  buildingId: string | null;
  /** Who Jobber has on it, as this app names them where it knows them; empty for nobody. */
  team: string[];
  /** The technicians here among them, for the Team filter; empty for nobody known here. */
  technicianIds: string[];
  /** When Jobber made the visit: what "Oldest first" orders by. */
  createdAt: string | null;
  /** The work order here whose Jobber job it is a visit of; null for anything else. */
  inspectionId: string | null;
  /** That work order has nobody on it here: it is already one of the cards of work waiting here, and counted as one. */
  waitingHere: boolean;
}

export interface JobberUnscheduled {
  visits: JobberUnscheduledVisit[];
  /** True when there were more than the list carries. */
  more: boolean;
  readAt: string;
}

export interface JobberDayComparison {
  /** The Texas day, `YYYY-MM-DD`. */
  date: string;
  /** When the last full sync finished; what "Jobber" means on this screen. */
  syncedAt: string | null;
  /** Whether the console may send its edits to Jobber at all. */
  pushesEnabled: boolean;
  /**
   * Whether this screen's buttons that send to Jobber (our time or
   * technician, a cancellation, a completion) are switched on:
   * JOBBER_DAY_ACTIONS_ENABLED, off until one has been tried on a demo visit.
   * The buttons that only read from Jobber do not depend on it.
   */
  actionsEnabled: boolean;
  /**
   * Whether the Schedule's visit windows change anything (2026-12-01):
   * JOBBER_SCHEDULE_EDITS. Absent on a day read before it existed, which is off.
   */
  scheduleEdits?: JobberScheduleEdits;
  connected: boolean;
  technicians: JobberDayTechnician[];
  /**
   * Every technician here, with work on the day or not (the office,
   * 2026-12-02: "i wanna see john carlo here in calendar"): the Day view gives
   * each a column, as Jobber's does, so an empty day can be given work.
   * Absent on a day read before it existed.
   */
  team?: { technicianId: string; name: string }[];
  rows: JobberDayRow[];
  /** Jobber work that is not an inspection, listed so the counts add up. */
  otherWork: JobberDayOtherWork[];
  /**
   * The tasks and events the office made on the Schedule for the day
   * (2026-12-01). The app's own: none is a Jobber visit. Absent on a day read
   * before they existed, and empty while JOBBER_SCHEDULE_EDITS is off.
   */
  items?: ScheduleDayItem[];
}

export interface JobberNoteFile {
  name: string | null;
  contentType: string | null;
  url: string;
  createdAt: string | null;
}

/** How a note's file is shown: a picture, a video to play, or a link to open. */
export function noteFileKind(file: Pick<JobberNoteFile, 'contentType' | 'name'>): 'image' | 'video' | 'file' {
  const type = file.contentType?.toLowerCase() ?? '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  const name = file.name?.toLowerCase() ?? '';
  if (/\.(?:jpe?g|png|gif|webp)$/.test(name)) return 'image';
  if (/\.(?:mp4|mov|m4v|webm)$/.test(name)) return 'video';
  return 'file';
}

/**
 * Everything Jobber's "Visit details" window shows for one visit (2026-11-25):
 * read from Jobber when the office opens it, never written back.
 */
export interface JobberVisitDetails {
  jobberVisitId: string;
  title: string | null;
  completed: boolean;
  /** The clock start, or null for Anytime. */
  startAt: string | null;
  /** The Texas day it is on. */
  date: string | null;
  /** The address one line a part, as Jobber prints it. */
  addressLines: string[];
  instructions: string | null;
  /** `id` is Jobber's, for the job's page here; absent on a copy read before it was asked for. */
  job: { id?: string | null; number: string | null; title: string | null; url: string | null } | null;
  team: string[];
  client: { name: string | null; phones: string[]; emails: string[]; url: string | null } | null;
  /**
   * As Jobber's Notes tab lists them (2026-12-18: "make jobber and the
   * inspection app the same as possible"): newest first, each with who wrote
   * it and the files added with it. A note of pictures alone has no words.
   */
  notes: JobberNote[];
  notesTotal: number;
  /**
   * The pictures, videos and other files attached to the job's notes
   * (2026-12-03: "in jobber there is attachment, its either pictures or video,
   * can we also include it here"). Null when they could not be read; absent on
   * a copy read before they were asked for. `url` is Jobber's own link, which
   * is short-lived: it is shown, never kept.
   */
  noteFiles?: JobberNoteFile[] | null;
  /** How many Jobber has, when that is more than were read. */
  noteFilesTotal?: number;
  /** Checklists still to fill in on it, as Jobber counts them. */
  checklistsToDo: number | null;
  /** Null when Jobber's line items could not be read. */
  lineItems: { name: string | null; description: string | null; quantity: number | null; totalPrice: number | null }[] | null;
  /** When this was read from Jobber. */
  readAt: string;
}
