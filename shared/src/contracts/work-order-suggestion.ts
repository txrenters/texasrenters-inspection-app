/**
 * What the matcher would do with a work order nobody is on yet, for the
 * Schedule's "AI suggestions" card (2026-12-01).
 *
 * Read from the readings the matcher already stored when each work order
 * arrived. Listing them asks no AI anything and assigns nobody: the office
 * reads who would be sent and why, and assigns on the work order as before.
 */
export type WorkOrderSuggestionKind =
  /** The matcher picked somebody: "would send ...". */
  | 'SUGGESTED'
  /** Nobody holds the skills the job needs. */
  | 'NO_FIT'
  /** The AI was not sure enough of what the job is. */
  | 'LOW_CONFIDENCE';

export interface WorkOrderSuggestion {
  inspectionId: string;
  /** The maintenance app's work-order number, when the hand-off carried one. */
  workOrderNumber: number | null;
  /** The property as the office knows it. */
  property: string;
  /** Its building, so the Schedule's map can point to it; null when the work order has none. */
  buildingId: string | null;
  /** The Texas day the visit is on, `YYYY-MM-DD`. */
  date: string;
  kind: WorkOrderSuggestionKind;
  /** Who would be sent; null when nobody was picked. */
  technician: { id: string; name: string } | null;
  /** The matcher's why, in the office's words: who and on what, or why nobody. */
  reason: string;
  /** One sentence: what the AI understood the problem to be. */
  summary: string | null;
  /** 0-100, as the AI gave it; null when there was no reading. */
  confidence: number | null;
  scope: 'MINOR' | 'MAJOR' | null;
  /** False while the maintenance app's work order has no approval yet. */
  approved: boolean;
  /** Dollars; null when nobody has estimated it. */
  estimate: number | null;
  /** The maintenance app marked it an emergency: done the same day it is created. */
  emergency: boolean;
  /** The Texas day the work order was created, `YYYY-MM-DD`. */
  created: string;
  /**
   * The day to do it, by the office's rules (2026-12-01): the same day for an
   * emergency; otherwise once it is 24 hours old, within 4 business days of
   * being created, on the day the technician already has work nearby.
   */
  suggestedDate: string;
  /** The last day the rule allows. */
  dueBy: string;
  /** Today is already past `dueBy`. */
  overdue: boolean;
  /** Why that day: an emergency, beside the technician's other work, or the first day allowed. */
  dayRule: 'EMERGENCY' | 'CLUSTER' | 'EARLIEST';
  /** The technician's stop it would go beside that day, and how far that is; null with nothing nearby. */
  near: { buildingId: string; property: string; miles: number } | null;
}

/**
 * What pressing Assign on a suggestion did (2026-12-10): the work order now
 * has that technician on that day, in this app. `sentToJobber` says whether
 * its Jobber job's visit was queued for the same day and person (2026-12-18:
 * "everything we do in inspection app it should also go to jobber"); false
 * where the work order has no Jobber job, or sending is switched off.
 */
export interface WorkOrderSuggestionAssigned {
  inspectionId: string;
  technician: { id: string; name: string };
  /** The Texas day it was put on, `YYYY-MM-DD`. */
  date: string;
  sentToJobber: boolean;
}

export interface WorkOrderSuggestionList {
  /** Whether the matcher assigns by itself (`live`) or only suggests. */
  mode: 'suggest' | 'calendar' | 'assign';
  items: WorkOrderSuggestion[];
  /** More than were listed are waiting; the Work orders page has them all. */
  more: boolean;
}
