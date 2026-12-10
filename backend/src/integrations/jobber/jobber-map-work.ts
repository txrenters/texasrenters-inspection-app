import type { JobberOnlyStop, TechnicianAssignments } from '@texasrenters/shared';

import { businessDate, dayWords } from '../../common/business-day';
import { assignees, type StoredJobberVisit } from './jobber-day';

/**
 * The map's day beside Jobber's (the office, 2026-12-03: "6 jobs on Jobber, on
 * the technician map only 2").
 *
 * The map lists a technician's inspections here. Jobber also sends them to
 * turnovers, maintenance work orders and sign placements, which are never
 * imported as inspections, and to visits whose inspection sits on another day
 * or with another person here. Those are where the technician actually went,
 * so each is listed under them with the reason it is not one of their stops.
 *
 * Pure. The service loads what the sync already stored; nothing here asks
 * Jobber, and none of these joins the drawn route, which is billed per point.
 */

export interface MapTechnician {
  id: string;
  displayName: string;
  email: string | null;
}

/** The inspection here a Jobber visit is linked to. */
export interface LinkedInspection {
  id: string;
  status: string;
  /** Its day, YYYY-MM-DD. */
  date: string;
  technicianId: string | null;
  technicianName: string | null;
}

export interface JobberMapWorkInput {
  /** The Texas day, YYYY-MM-DD. */
  date: string;
  /** Stored visits that may start on the day, with the office's changes laid over. */
  visits: StoredJobberVisit[];
  technicians: MapTechnician[];
  linked: Map<string, LinkedInspection>;
  /** Jobber property id -> the building it is linked to. */
  buildingOfProperty: Map<string, string>;
  /**
   * When the last run that read the whole rolling window started (stored, so a
   * run under way does not move it). A visit it did not touch has left Jobber's
   * day (deleted, or moved to Unscheduled). Null when no such run gives a basis
   * to say so.
   */
  lastCompletedSyncStartedAt: Date | null;
}

export type JobberWorkByTechnician = Map<string, { displayName: string; visits: JobberOnlyStop[] }>;

/** Why a visit with no inspection here is not in the app, from the sync's own outcome. */
function notImportedBecause(visit: StoredJobberVisit): string {
  switch (visit.status) {
    case 'SKIPPED_NOT_SYNCED':
      return 'Not an inspection, so not in the app';
    case 'SKIPPED_COMPLETE':
      return 'Completed in Jobber before the sync saw it';
    case 'IGNORED':
      return 'Ignored by the office';
    case 'UNMATCHED_PROPERTY':
      return 'Its Jobber property is not linked to a property here yet';
    case 'PENDING':
      return 'Waiting for the sync';
    default:
      return visit.failureMessage ?? 'Not in the app';
  }
}

function whyNotTheirs(visit: StoredJobberVisit, linked: LinkedInspection | undefined, technicianId: string, date: string) {
  if (!linked) return notImportedBecause(visit);
  if (linked.status === 'CANCELLED') return 'Cancelled in the app, still in Jobber';
  if (linked.date !== date) return `In the app on ${dayWords(linked.date)}`;
  if (linked.technicianId !== technicianId)
    return linked.technicianName ? `In the app for ${linked.technicianName}` : 'Nobody has it in the app';
  return 'In the app';
}

/** Every visit Jobber has on the day, under each technician here it names. */
export function jobberWorkByTechnician(input: JobberMapWorkInput): JobberWorkByTechnician {
  const byEmail = new Map(
    input.technicians
      .filter((person) => person.email)
      .map((person) => [person.email!.trim().toLowerCase(), person] as const),
  );
  const out: JobberWorkByTechnician = new Map();
  const since = input.lastCompletedSyncStartedAt;

  for (const visit of input.visits) {
    const payload = visit.payload;
    if (!payload?.startAt || businessDate(new Date(payload.startAt)) !== input.date) continue;
    if (since && (!visit.lastAttemptAt || visit.lastAttemptAt < since)) continue;

    const people = [
      ...new Set(
        assignees(payload)
          .map((entry) => (entry.email ? byEmail.get(entry.email) : undefined))
          .filter((person): person is MapTechnician => Boolean(person)),
      ),
    ];
    if (!people.length) continue;

    const linked = visit.inspectionId ? input.linked.get(visit.inspectionId) : undefined;
    const jobNumber = payload.job?.jobNumber;
    for (const person of people) {
      const entry = out.get(person.id) ?? { displayName: person.displayName, visits: [] };
      entry.visits.push({
        jobberVisitId: visit.jobberVisitId,
        inspectionId: linked?.id ?? null,
        buildingId: (payload.property?.id ? input.buildingOfProperty.get(payload.property.id) : undefined) ?? null,
        propertyName: payload.property?.address?.street1?.trim() || payload.client?.name?.trim() || 'Jobber visit',
        title: payload.title?.trim() || null,
        jobNumber: jobNumber === null || jobNumber === undefined || jobNumber === '' ? null : String(jobNumber),
        completed: Boolean(payload.completedAt),
        why: whyNotTheirs(visit, linked, person.id, input.date),
      });
      out.set(person.id, entry);
    }
  }
  return out;
}

/** A Jobber visit on somebody's day, as a place their time can be at. */
export interface JobberDayPlace {
  jobberVisitId: string;
  /** The inspection here the visit is linked to, whichever day or person it is on. */
  inspectionId: string | null;
  /** The property here, or null when its Jobber property is not linked to one. */
  buildingId: string | null;
  title: string | null;
  jobNumber: string | null;
  completed: boolean;
}

/**
 * Every visit Jobber has on the day, under each technician here it names, for
 * reading their hours (the office, 2026-12-10: a Jobber visit with a property
 * counts as on site).
 *
 * Unlike `jobberWorkByTechnician`, a visit the last sync did not touch is kept.
 * A day is read again weeks later, when the sync no longer looks that far
 * back, and the same day has to find the same places or the hours on it move;
 * a visit since deleted in Jobber is still a house the trail went into.
 */
export function jobberPlacesByTechnician(input: {
  date: string;
  visits: readonly StoredJobberVisit[];
  technicians: readonly MapTechnician[];
  buildingOfProperty: ReadonlyMap<string, string>;
}): Map<string, JobberDayPlace[]> {
  const byEmail = new Map(
    input.technicians
      .filter((person) => person.email)
      .map((person) => [person.email!.trim().toLowerCase(), person] as const),
  );
  const out = new Map<string, JobberDayPlace[]>();
  for (const visit of input.visits) {
    const payload = visit.payload;
    if (!payload?.startAt || businessDate(new Date(payload.startAt)) !== input.date) continue;
    const jobNumber = payload.job?.jobNumber;
    const place: JobberDayPlace = {
      jobberVisitId: visit.jobberVisitId,
      inspectionId: visit.inspectionId ?? null,
      buildingId: (payload.property?.id ? input.buildingOfProperty.get(payload.property.id) : undefined) ?? null,
      title: payload.title?.trim() || null,
      jobNumber: jobNumber === null || jobNumber === undefined || jobNumber === '' ? null : String(jobNumber),
      completed: Boolean(payload.completedAt),
    };
    const people = new Set(
      assignees(payload)
        .map((entry) => (entry.email ? byEmail.get(entry.email) : undefined))
        .filter((person): person is MapTechnician => Boolean(person)),
    );
    for (const person of people) out.set(person.id, [...(out.get(person.id) ?? []), place]);
  }
  return out;
}

/**
 * The map's roster with each person's Jobber-only visits beside their stops.
 *
 * A visit whose inspection is already one of their stops is that stop, not a
 * second line. Somebody on Jobber work alone is added, so they are on the day.
 */
export function withJobberWork(
  roster: readonly TechnicianAssignments[],
  jobber: JobberWorkByTechnician,
): TechnicianAssignments[] {
  const byId = new Map<string, TechnicianAssignments>(roster.map((entry) => [entry.technicianId, entry]));
  for (const [technicianId, work] of jobber) {
    const entry = byId.get(technicianId) ?? { technicianId, displayName: work.displayName, stops: [] };
    const theirs = new Set(entry.stops.map((stop) => stop.inspectionId));
    const extra = work.visits.filter((visit) => !visit.inspectionId || !theirs.has(visit.inspectionId));
    if (!extra.length) continue;
    byId.set(technicianId, {
      ...entry,
      jobberOnly: [...extra].sort((left, right) => left.propertyName.localeCompare(right.propertyName)),
    });
  }
  return [...byId.values()].sort((left, right) => left.displayName.localeCompare(right.displayName));
}
