import type {
  JobberDayComparison,
  JobberDayJob,
  JobberDayOtherWork,
  JobberDayRow,
  JobberDayState,
  JobberDayTechnician,
  JobberDayWorkOrder,
  JobberScheduleEdits,
  JobberVisitExtras,
  JobberVisitPendingChange,
} from '@texasrenters/shared';
import { titleForInspectionType } from '@texasrenters/shared';

import { BUSINESS_TIME_ZONE, businessDate } from '../../common/business-day';
import type { JobberVisit } from './jobber.schemas';

/**
 * One Texas day: the console's inspections beside the Jobber visits the sync
 * last saved. Pure, so the rules are tested without a database; the service
 * only loads the rows.
 *
 * It reads stored payloads, never Jobber itself. The sync refreshes every
 * linked visit's row each run, so "as of the last sync" is what this means by
 * Jobber, and the screen says when that was.
 */

export interface DayInspection {
  id: string;
  status: string;
  inspectionType: string;
  scheduledStartAt: Date | null;
  scheduledEndAt?: Date | null;
  jobberVisitId: string | null;
  /**
   * Walked again on a reservice the sync booked from Jobber: with no visit of
   * its own, its visit went to the reservice, so it is not "not in Jobber".
   */
  walkedAgain?: boolean;
  property: string;
  technician: { id: string; displayName: string; email: string | null } | null;
  /** Outbound kinds of ours still PENDING or FAILED. */
  waitingKinds: string[];
  /**
   * A work order's send of its day and technician to its Jobber job
   * (2026-12-18), however it stands; null when none was ever queued.
   */
  jobberSend?: { status: string; lastError: string | null; sentAt: Date | null } | null;
  /** Whether it is a work order with a Jobber job to book a visit on. */
  hasJobberJob?: boolean;
  /** The job it was booked in, for one card a job on the Schedule. */
  job?: JobberDayJob | null;
  /** A maintenance work order's approval and estimate; absent for anything else. */
  workOrder?: JobberDayWorkOrder | null;
  /** Its building, for the map. */
  buildingId?: string | null;
  /** The office's notes and the property's whole address: its popup, when Jobber has no visit for it. */
  details?: string | null;
  /** The instructions the office wrote for the visit. */
  instructions?: string | null;
  /** The title the office gave the visit, when it gave one. */
  title?: string | null;
  /** Its place in its technician's saved route order that day; null with none. */
  order?: number | null;
  address?: string | null;
}

export interface StoredJobberVisit {
  jobberVisitId: string;
  status: string;
  failureMessage: string | null;
  inspectionId: string | null;
  lastAttemptAt: Date | null;
  payload: JobberVisit | null;
  /**
   * The office's changes from the Schedule's windows that Jobber does not show
   * yet (2026-12-01). `payload` already has them laid over.
   */
  change?: JobberVisitPendingChange | null;
}

export interface DayTechnician {
  id: string;
  displayName: string;
  email: string | null;
}

export interface DayInput {
  date: string;
  inspections: DayInspection[];
  /** Stored visits that start on the day, and every visit linked to an inspection of the day. */
  visits: StoredJobberVisit[];
  /** Inspections elsewhere that a visit of the day is linked to: id -> its day and status. */
  linkedElsewhere: Map<string, { date: string; status: string; property: string; technicianId: string | null }>;
  technicians: DayTechnician[];
  /** Jobber property id -> the building it is linked to, for the map (2026-11-26). */
  buildingOfProperty?: Map<string, string>;
  /** When this is read: how long ago a work order's send went. Now, unless a test says. */
  now?: Date;
  connection: {
    connected: boolean;
    lastSyncCompletedAt: Date | null;
    /**
     * When the last run that read the whole rolling window started: a visit
     * not read since has left Jobber's day. Not `lastSyncStartedAt`, which
     * moves when the next run begins and, before 2026-12-10, left every visit
     * ever stored for the day on it until that run finished.
     */
    lastCompletedSyncStartedAt: Date | null;
  } | null;
  pushesEnabled: boolean;
  /** JOBBER_DAY_ACTIONS_ENABLED: whether the buttons that send to Jobber are offered. */
  actionsEnabled?: boolean;
  /** JOBBER_SCHEDULE_EDITS: whether the Schedule's visit windows change anything. */
  scheduleEdits?: JobberScheduleEdits;
}

const OPEN = new Set(['SCHEDULED', 'IN_PROGRESS']);
const CANCELLED = 'CANCELLED';
const isDone = (status: string) => !OPEN.has(status) && status !== CANCELLED;

/** Import outcomes that mean "not an inspection, by rule or by a person". */
const OTHER_WORK = new Set(['SKIPPED_NOT_SYNCED', 'SKIPPED_COMPLETE', 'IGNORED']);

const ORDER: JobberDayState[] = [
  'CANCELLED_HERE',
  'DONE_HERE',
  'DONE_IN_JOBBER',
  'UNSEEN',
  'DAY_DIFFERS',
  'TIME_DIFFERS',
  'TECHNICIAN_DIFFERS',
  'NOT_SENT_TO_JOBBER',
  'NOT_IN_JOBBER',
  'ONLY_IN_JOBBER',
  'SENDING_TO_JOBBER',
  'MATCHES',
];

/** A send that went is believed for this long; a visit the sync has not brought back by then is not in Jobber. */
const SENT_BELIEVED_MS = 60 * 60_000;

/**
 * How a work order with no Jobber visit yet stands, from its send
 * (2026-12-18): on its way, just gone, or refused with Jobber's reason. Null
 * when nothing was queued, or a send went long ago and nothing came back.
 */
function sendStanding(
  send: { status: string; lastError: string | null; sentAt: Date | null } | null,
  now: Date,
): [JobberDayState, string] | null {
  if (!send) return null;
  if (send.status === 'ABANDONED')
    return ['NOT_SENT_TO_JOBBER', `Not sent to Jobber: ${send.lastError ?? 'Jobber did not take it.'}`];
  if (send.status === 'FAILED')
    return ['SENDING_TO_JOBBER', `Jobber did not take it yet, and it is being tried again: ${send.lastError ?? 'no reason given'}`];
  if (send.status === 'PENDING') return ['SENDING_TO_JOBBER', 'Being sent to Jobber'];
  if (send.status === 'SENT' && send.sentAt && now.getTime() - send.sentAt.getTime() < SENT_BELIEVED_MS)
    return ['SENDING_TO_JOBBER', 'Sent to Jobber; it is read back at the next sync'];
  return null;
}

/** The Day view's order, most pressing first. The daily check lists in the same one (2026-12-04). */
export const JOBBER_DAY_STATE_ORDER: readonly JobberDayState[] = ORDER;

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIME_ZONE,
  hour: 'numeric',
  minute: '2-digit',
});
const longDay = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
const timeOf = (instant: Date) => clock.format(instant);
const dayWords = (date: string) => longDay.format(new Date(`${date}T12:00:00.000Z`));

/** Everyone Jobber has on a visit, by lower-cased email and name. Also read by the map (`jobber-map-work.ts`). */
export function assignees(payload: JobberVisit | null) {
  return (payload?.assignedUsers?.nodes ?? []).map((node) => ({
    email: node.email?.raw?.trim().toLowerCase() || null,
    name: node.name?.full?.trim() || null,
  }));
}

/** A Jobber start time, or null when the visit is whole-day (Jobber still sends a startAt). */
function timedStart(payload: JobberVisit | null): Date | null {
  if (!payload?.startAt || payload.allDay) return null;
  return new Date(payload.startAt);
}

/** The job number, the visit's Details and the whole address, as Jobber's popup shows them. */
function extrasOf(payload: JobberVisit | null): JobberVisitExtras {
  const address = payload?.property?.address;
  const street = [address?.street1, address?.street2].map((part) => part?.trim()).filter(Boolean).join(' ');
  const region = [address?.province, address?.postalCode].map((part) => part?.trim()).filter(Boolean).join(' ');
  const jobNumber = payload?.job?.jobNumber;
  return {
    jobNumber: jobNumber === null || jobNumber === undefined || jobNumber === '' ? null : String(jobNumber),
    jobId: payload?.job?.id ?? null,
    clientId: payload?.client?.id ?? null,
    details: payload?.instructions?.trim() || null,
    address: [street, address?.city?.trim(), region].filter(Boolean).join(', ') || null,
    order: payload?.overrideOrder ?? null,
  };
}

function streetOf(payload: JobberVisit | null) {
  return payload?.property?.address?.street1?.trim() || payload?.client?.name?.trim() || 'Jobber visit';
}

/**
 * Whose columns an inspection's card is drawn in on the Day view.
 *
 * Everyone Jobber has on its visit who is a technician here, as Jobber's
 * calendar draws a shared visit in each of their columns -- the person this
 * app has first when they are one of them. When Jobber names a different
 * person, the card is in Jobber's column only: it used to be drawn under the
 * person here as well, so a visit dragged in Jobber from one person to another
 * showed twice until the sync moved the inspection -- and for good once the
 * inspection had been started, which the sync never reassigns (the office,
 * 2026-12-03: "it duplicates here, there are two sitella now"). The row still
 * says the two differ. With nobody Jobber names known here, it is the person
 * this app has.
 */
export function columnsOf(here: string | null, inJobber: readonly string[]): string[] {
  if (!inJobber.length) return here ? [here] : [];
  return inJobber.includes(here ?? '') ? [here!, ...inJobber.filter((id) => id !== here)] : [...inJobber];
}

export function compareJobberDay(input: DayInput): JobberDayComparison {
  const byEmail = new Map(
    input.technicians
      .filter((person) => person.email)
      .map((person) => [person.email!.trim().toLowerCase(), person] as const),
  );
  const visitById = new Map(input.visits.map((visit) => [visit.jobberVisitId, visit]));
  const linkedHere = new Set(input.inspections.map((row) => row.jobberVisitId).filter(Boolean));

  /**
   * A full run of the sync touches every visit in its window. One the last
   * full run did not touch has gone from Jobber's day: deleted, or moved to
   * Unscheduled. Without a full run there is no basis to say so. A run still
   * going does not count: it has not reached every visit yet.
   */
  const since = input.connection?.lastCompletedSyncStartedAt ?? null;
  const unseen = (visit: StoredJobberVisit) =>
    Boolean(since && (!visit.lastAttemptAt || visit.lastAttemptAt < since));

  const rows: JobberDayRow[] = [];
  const otherWork: JobberDayOtherWork[] = [];
  /** Jobber's own count per technician id ('' = nobody here). */
  const inJobber = new Map<string, number>();
  /** Everyone Jobber has on a visit who is a technician here, in Jobber's order, once each. */
  const peopleHere = (payload: JobberVisit | null): string[] => [
    ...new Set(
      assignees(payload)
        .map((entry) => (entry.email ? byEmail.get(entry.email)?.id : undefined))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  /** Somebody on Jobber work only, so the day still names them (2026-11-25). */
  const workPeople = new Set<string>();
  // The building a Jobber property is linked to, for the map (2026-11-26).
  const buildingOf = (payload: JobberVisit | null) =>
    (payload?.property?.id ? input.buildingOfProperty?.get(payload.property.id) : undefined) ?? null;
  const countJobber = (payload: JobberVisit | null) => {
    // Once for each person on it, as Jobber counts a shared visit in each column.
    const people = peopleHere(payload);
    for (const key of people.length ? people : ['']) inJobber.set(key, (inJobber.get(key) ?? 0) + 1);
  };
  const jobberName = (payload: JobberVisit | null) =>
    assignees(payload)
      .map((entry) => (entry.email ? byEmail.get(entry.email)?.displayName : undefined) ?? entry.name)
      .filter(Boolean)
      .join(', ') || null;

  for (const inspection of input.inspections) {
    const visit = inspection.jobberVisitId ? visitById.get(inspection.jobberVisitId) : undefined;
    const payload = visit?.payload ?? null;
    const cancelled = inspection.status === CANCELLED;
    const changed = visit?.change ?? null;
    // Moved to another day in the Schedule's windows: it is drawn there, from
    // the visit, and not here as well.
    if (changed?.kinds.includes('SCHEDULE') && payload?.startAt && businessDate(new Date(payload.startAt)) !== input.date)
      continue;
    // The team the office chose is the team drawn, in place of the inspection's
    // one technician, until Jobber has it and the sync brings it back.
    const chosenTeam = changed?.kinds.includes('TEAM') ? peopleHere(payload) : null;

    // A cancelled inspection with nothing open in Jobber is simply over.
    if (cancelled && (!payload?.startAt || payload.completedAt || visit?.status === 'IGNORED' || (visit && unseen(visit))))
      continue;

    const states: Array<[JobberDayState, string]> = [];
    if (!inspection.jobberVisitId) {
      const send = sendStanding(inspection.jobberSend ?? null, input.now ?? new Date());
      if (send) states.push(send);
      else if (!inspection.walkedAgain) states.push(['NOT_IN_JOBBER', 'Not booked in Jobber']);
    } else if (!payload) {
      states.push(['UNSEEN', 'Linked to a Jobber visit the sync has not read yet']);
    } else {
      const jobberDone = Boolean(payload.completedAt);
      if (cancelled) states.push(['CANCELLED_HERE', 'Cancelled here, still open in Jobber']);
      if (!cancelled && isDone(inspection.status) && !jobberDone)
        states.push(['DONE_HERE', 'Done here, still open in Jobber']);
      if (jobberDone && OPEN.has(inspection.status))
        states.push(['DONE_IN_JOBBER', 'Completed in Jobber, still open here']);
      if (visit && unseen(visit))
        states.push(['UNSEEN', 'Not seen in Jobber at the last sync: deleted there, or moved to Unscheduled']);
      else if (payload.startAt) {
        const jobberDay = businessDate(new Date(payload.startAt));
        if (jobberDay !== input.date) {
          states.push(['DAY_DIFFERS', `Jobber has it on ${dayWords(jobberDay)}`]);
        } else {
          const jobberStart = timedStart(payload);
          if (
            inspection.scheduledStartAt &&
            jobberStart &&
            Math.abs(inspection.scheduledStartAt.getTime() - jobberStart.getTime()) >= 60_000
          )
            states.push([
              'TIME_DIFFERS',
              `Here ${timeOf(inspection.scheduledStartAt)}, Jobber ${timeOf(jobberStart)}`,
            ]);
        }
      }
      // Jobber returns an empty list without its Users scope, so nobody named
      // there proves nothing; only a different named person is a difference.
      const named = assignees(payload);
      const here = inspection.technician?.email?.trim().toLowerCase() ?? null;
      if (named.length && !named.some((entry) => entry.email && entry.email === here))
        states.push([
          'TECHNICIAN_DIFFERS',
          `Jobber has ${jobberName(payload)}${inspection.technician ? `, here ${inspection.technician.displayName}` : ', nobody here'}`,
        ]);
    }
    if (payload?.startAt && businessDate(new Date(payload.startAt)) === input.date && !cancelled) countJobber(payload);

    // Whether Jobber has it on this day now: only then does Jobber say whose column it is in.
    const onDayInJobber = Boolean(
      payload?.startAt && businessDate(new Date(payload.startAt)) === input.date && !(visit && unseen(visit)),
    );
    states.sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]));
    rows.push({
      key: inspection.id,
      inspectionId: inspection.id,
      jobberVisitId: inspection.jobberVisitId,
      property: inspection.property,
      buildingId: inspection.buildingId ?? buildingOf(payload),
      inspectionType: inspection.inspectionType,
      status: inspection.status,
      technicianId: chosenTeam ? (chosenTeam[0] ?? null) : (inspection.technician?.id ?? null),
      technicianIds: chosenTeam ?? columnsOf(inspection.technician?.id ?? null, onDayInJobber ? peopleHere(payload) : []),
      here: {
        startAt: inspection.scheduledStartAt?.toISOString() ?? null,
        technician: inspection.technician?.displayName ?? null,
        details: inspection.details ?? null,
        instructions: inspection.instructions ?? null,
        title: inspection.title ?? null,
        order: inspection.order ?? null,
        address: inspection.address ?? null,
        endAt: inspection.scheduledEndAt?.toISOString() ?? null,
      },
      jobber: payload
        ? {
            startAt: timedStart(payload)?.toISOString() ?? null,
            technician: jobberName(payload),
            // The card's name for it, saying the kind it is here: a move-in made a
            // move-out reads "Move out" before Jobber's copy does (2026-12-17).
            title: titleForInspectionType(payload.title ?? null, inspection.inspectionType),
            completed: Boolean(payload.completedAt),
            ...extrasOf(payload),
          }
        : null,
      state: states[0]?.[0] ?? 'MATCHES',
      differences: states.map(([, words]) => words),
      waitingToSend: inspection.waitingKinds.length > 0,
      importNote: null,
      canSendToJobber:
        Boolean(inspection.hasJobberJob) &&
        !cancelled &&
        !isDone(inspection.status) &&
        (states[0]?.[0] === 'NOT_IN_JOBBER' || states[0]?.[0] === 'NOT_SENT_TO_JOBBER'),
      job: inspection.job ?? null,
      workOrder: inspection.workOrder ?? null,
      change: changed,
    });
  }

  // Jobber visits on the day that no inspection of the day carries.
  for (const visit of input.visits) {
    if (linkedHere.has(visit.jobberVisitId)) continue;
    const payload = visit.payload;
    if (!payload?.startAt || businessDate(new Date(payload.startAt)) !== input.date) continue;
    if (visit.status !== 'IMPORTED' && unseen(visit)) continue;

    // Its inspection on another day here. A work order follows a visit Jobber
    // does not import (2026-12-04): one started here keeps its day, and its
    // visit is that difference, not other work.
    const elsewhere = visit.inspectionId ? input.linkedElsewhere.get(visit.inspectionId) : undefined;
    if (OTHER_WORK.has(visit.status) && !elsewhere) {
      otherWork.push({
        jobberVisitId: visit.jobberVisitId,
        title: payload.title ?? null,
        property: streetOf(payload),
        buildingId: buildingOf(payload),
        technician: jobberName(payload),
        technicianId: peopleHere(payload)[0] ?? null,
        technicianIds: peopleHere(payload),
        startAt: timedStart(payload)?.toISOString() ?? null,
        completed: Boolean(payload.completedAt),
        ...extrasOf(payload),
        reason:
          visit.status === 'IGNORED'
            ? 'Ignored by the office'
            : visit.status === 'SKIPPED_COMPLETE'
              ? 'Already completed in Jobber'
              : (visit.failureMessage ?? 'Not named as an inspection'),
        change: visit.change ?? null,
      });
      for (const id of peopleHere(payload)) workPeople.add(id);
      continue;
    }
    countJobber(payload);

    const people = peopleHere(payload);
    const state: JobberDayState = elsewhere ? 'DAY_DIFFERS' : 'ONLY_IN_JOBBER';
    rows.push({
      key: visit.inspectionId ?? `jobber:${visit.jobberVisitId}`,
      inspectionId: visit.inspectionId,
      jobberVisitId: visit.jobberVisitId,
      property: elsewhere?.property ?? streetOf(payload),
      buildingId: buildingOf(payload),
      inspectionType: null,
      status: elsewhere?.status ?? null,
      technicianId: elsewhere?.technicianId ?? people[0] ?? null,
      technicianIds: [...new Set([...(elsewhere?.technicianId ? [elsewhere.technicianId] : []), ...people])],
      here: null,
      jobber: {
        startAt: timedStart(payload)?.toISOString() ?? null,
        technician: jobberName(payload),
        title: payload.title ?? null,
        completed: Boolean(payload.completedAt),
        ...extrasOf(payload),
      },
      state,
      differences: [
        elsewhere
          ? elsewhere.status === CANCELLED
            ? 'Cancelled here, still open in Jobber on this day'
            : `Here on ${dayWords(elsewhere.date)}, Jobber on this day`
          : 'In Jobber, no inspection here',
      ],
      waitingToSend: false,
      importNote: elsewhere ? null : (visit.failureMessage ?? humanStatus(visit.status)),
      change: visit.change ?? null,
    });
  }

  rows.sort(
    (a, b) =>
      ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
      (a.here?.startAt ?? a.jobber?.startAt ?? '').localeCompare(b.here?.startAt ?? b.jobber?.startAt ?? '') ||
      a.property.localeCompare(b.property),
  );

  const technicians = summarise(rows, input.technicians, inJobber, workPeople);
  return {
    date: input.date,
    syncedAt: input.connection?.lastSyncCompletedAt?.toISOString() ?? null,
    pushesEnabled: input.pushesEnabled,
    actionsEnabled: input.actionsEnabled ?? false,
    scheduleEdits: input.scheduleEdits ?? 'off',
    connected: Boolean(input.connection?.connected),
    technicians,
    // Everybody, not only who has work: the calendar's columns (2026-12-02).
    team: input.technicians.map((person) => ({ technicianId: person.id, name: person.displayName })),
    rows,
    otherWork,
  };
}

function humanStatus(status: string) {
  switch (status) {
    case 'UNMATCHED_PROPERTY':
      return 'Its Jobber property is not linked to a property here yet';
    case 'REJECTED':
      return 'The sync refused it';
    case 'PENDING':
      return 'Waiting for the sync';
    default:
      return status.replaceAll('_', ' ').toLowerCase();
  }
}

function summarise(
  rows: JobberDayRow[],
  people: DayTechnician[],
  inJobber: Map<string, number>,
  workPeople: ReadonlySet<string> = new Set(),
): JobberDayTechnician[] {
  const names = new Map(people.map((person) => [person.id, person.displayName]));
  const groups = new Map<string, JobberDayTechnician>();
  const group = (id: string | null) => {
    const key = id ?? '';
    let entry = groups.get(key);
    if (!entry) {
      entry = {
        technicianId: id,
        name: id ? (names.get(id) ?? 'Technician') : 'Nobody here',
        here: 0,
        inJobber: inJobber.get(key) ?? 0,
        done: 0,
        differences: 0,
      };
      groups.set(key, entry);
    }
    return entry;
  };
  for (const row of rows) {
    const entry = group(row.technicianId);
    if (row.here && row.status !== CANCELLED) {
      entry.here += 1;
      if (row.status && isDone(row.status)) entry.done += 1;
    }
    if (row.state !== 'MATCHES') entry.differences += 1;
  }
  for (const key of inJobber.keys()) group(key || null);
  // A second person on a visit, and anyone with only Jobber work, still has a column.
  for (const row of rows) for (const id of row.technicianIds ?? []) group(id);
  for (const id of workPeople) group(id);
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.technicianId === null) - Number(b.technicianId === null) ||
      b.here + b.inJobber - (a.here + a.inJobber) ||
      a.name.localeCompare(b.name),
  );
}
