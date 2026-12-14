import type { JobberUnscheduledVisit } from '@texasrenters/shared';

import { assignees, type DayTechnician } from './jobber-day';
import { jobberVisitSchema, type JobberVisit } from './jobber.schemas';

/**
 * Jobber's Unscheduled list, from this app's own copies of Jobber's visits
 * (the office, 2026-12-10, with Jobber's panel beside ours: "can you reverse
 * engineer the unscheduled feature here? and apply it to our inspection app").
 *
 * What Jobber's panel is, as its screen shows it: every visit with no day,
 * each with whoever is on it, narrowed by the calendar's Team filter (seven
 * cards with three people ticked, three with one), oldest first or newest.
 *
 * A visit is copied twice here. The sync stores the ones it is told of or
 * reads in its window (`JobberVisitImport`), with the assignees' emails; the
 * mirror walks every visit Jobber has once a day and re-reads the ones with a
 * day each hour (`JobberRecord`). Neither alone is the list: the sync's window
 * is by start date, which a visit with no day does not have, and the mirror's
 * copy of one is up to a day old. So the copy read last speaks for a visit,
 * and it is unscheduled when that copy has no start and is not completed.
 *
 * Listed when somebody is on it in Jobber, whatever it is a visit of: a work
 * order waiting here, one a technician is already on here, an inspection
 * Jobber has given no day, a technician's own "House" card (the office,
 * 2026-12-15, with Jobber's panel of thirteen beside ours of none: "house card
 * should also visible in inspection app ... show the jobs in unscheduled
 * section, when tech is assign on that job, but no scheduled yet, for now sync
 * mirror what is in jobber"). For five days it was only the visits of work
 * orders still to come (2026-12-10), and the panel joined those to the work
 * nobody is on here -- so a work order the sync had put Jobber's technician on
 * was never a card, and nothing else of Jobber's was either.
 *
 * A visit nobody is on in Jobber is not listed: Jobber keeps dateless visits
 * of work finished long ago, and they filled the panel (2026-12-10: "it fetch
 * the old work order"). Left out as well, whatever the copy says: a visit gone
 * from Jobber or ruled out by the office, one whose job is archived, and one
 * whose work order here is already done -- finished in the maintenance app, or
 * no longer to come (2026-12-09: "if we can detect if the job is complete
 * somehow do not show it there").
 *
 * Pure, over what is stored: nothing asks Jobber.
 */

/** One stored copy of a visit, from either table. */
export interface StoredVisitCopy {
  jobberVisitId: string;
  payload: unknown;
  /** When this copy was last read from Jobber. */
  seenAt: Date | null;
  /** Deleted in Jobber, or ruled out by the office. */
  gone: boolean;
}

export interface UnscheduledInput {
  copies: readonly StoredVisitCopy[];
  technicians: readonly DayTechnician[];
  /** Jobber property id -> the building it is linked to. */
  buildingOfProperty: ReadonlyMap<string, string>;
  /** Jobber job ids the mirror has as archived. */
  archivedJobs: ReadonlySet<string>;
  /**
   * Jobber job id -> the work order here for it: whether that work is already
   * done, and whether it still waits for somebody here (nobody is on it).
   */
  workOrders: ReadonlyMap<string, { inspectionId: string; done: boolean; waiting: boolean }>;
}

const isUnscheduled = (visit: JobberVisit) => !visit.startAt && !visit.completedAt && visit.visitStatus?.toUpperCase() !== 'COMPLETED';

const oneLine = (visit: JobberVisit) => {
  const address = visit.property?.address;
  const street = [address?.street1, address?.street2].map((part) => part?.trim()).filter(Boolean).join(' ');
  const region = [address?.province, address?.postalCode].map((part) => part?.trim()).filter(Boolean).join(' ');
  return [street, address?.city?.trim(), region].filter(Boolean).join(', ') || null;
};

export function unscheduledVisits(input: UnscheduledInput): JobberUnscheduledVisit[] {
  const byEmail = new Map(
    input.technicians.filter((person) => person.email).map((person) => [person.email!.trim().toLowerCase(), person] as const),
  );
  // The mirror's copy names people without their email: the same full name is the same person.
  const byName = new Map(input.technicians.map((person) => [person.displayName.trim().toLowerCase(), person] as const));

  const gone = new Set(input.copies.filter((copy) => copy.gone).map((copy) => copy.jobberVisitId));
  const latest = new Map<string, StoredVisitCopy>();
  for (const copy of input.copies) {
    const held = latest.get(copy.jobberVisitId);
    if (!held || (copy.seenAt?.getTime() ?? 0) > (held.seenAt?.getTime() ?? 0)) latest.set(copy.jobberVisitId, copy);
  }

  const visits: JobberUnscheduledVisit[] = [];
  for (const copy of latest.values()) {
    if (gone.has(copy.jobberVisitId)) continue;
    const parsed = jobberVisitSchema.safeParse(copy.payload);
    if (!parsed.success || !isUnscheduled(parsed.data)) continue;
    const visit = parsed.data;
    const jobId = visit.job?.id ?? null;
    if (jobId && input.archivedJobs.has(jobId)) continue;
    // A work order here that is done, or no longer to come, waits for no day whatever Jobber still holds.
    const workOrder = jobId ? input.workOrders.get(jobId) : undefined;
    if (workOrder?.done) continue;

    const people = assignees(visit)
      .filter((entry) => entry.email || entry.name)
      .map((entry) => ({
        ...entry,
        here: (entry.email ? byEmail.get(entry.email) : undefined) ?? (entry.name ? byName.get(entry.name.toLowerCase()) : undefined),
      }));
    // Only one somebody is on in Jobber (2026-12-15: "when tech is assign on that job, but no scheduled yet").
    if (!people.length) continue;
    const jobNumber = visit.job?.jobNumber;
    visits.push({
      jobberVisitId: visit.id,
      title: visit.title?.trim() || null,
      property: visit.property?.address?.street1?.trim() || visit.client?.name?.trim() || 'Jobber visit',
      buildingId: (visit.property?.id ? input.buildingOfProperty.get(visit.property.id) : undefined) ?? null,
      team: people.map((person) => person.here?.displayName ?? person.name).filter((name): name is string => Boolean(name)),
      technicianIds: [...new Set(people.map((person) => person.here?.id).filter((id): id is string => Boolean(id)))],
      createdAt: visit.createdAt ?? null,
      inspectionId: workOrder?.inspectionId ?? null,
      waitingHere: Boolean(workOrder?.waiting),
      jobNumber: jobNumber === null || jobNumber === undefined || jobNumber === '' ? null : String(jobNumber),
      jobId,
      clientId: visit.client?.id ?? null,
      details: visit.instructions?.trim() || null,
      address: oneLine(visit),
    });
  }
  // Oldest first, as Jobber's panel opens; one Jobber gave no date goes last.
  return visits.sort(
    (a, b) => (a.createdAt ?? '9999').localeCompare(b.createdAt ?? '9999') || a.jobberVisitId.localeCompare(b.jobberVisitId),
  );
}
