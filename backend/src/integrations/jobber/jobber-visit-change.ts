import {
  JOBBER_VISIT_CHANGE_SCHEMAS,
  type JobberPerson,
  type JobberVisitChangeKind,
  type JobberVisitChangeStatus,
  type JobberVisitPendingChange,
  type JobberVisitSchedule,
} from '@texasrenters/shared';

import { businessClockTime, businessDate, businessInstant } from '../../common/business-day';
import type { JobberVisit } from './jobber.schemas';

/**
 * The office's changes to a Jobber visit, laid over Jobber's copy (2026-12-01).
 *
 * Pure: the day's read and the Edit visit window both show a visit as the
 * office left it, without anything having been written to the visit the sync
 * stored. That copy stays exactly what Jobber said, so withdrawing a change --
 * or leaving every test change behind at go-live -- is only not laying it over.
 */

/** Somebody on a visit, as far as the live guard reads them. */
export interface GuardedPerson {
  id: string;
  email?: string | null;
}

export const LIVE_GUARD_OTHER_VISIT =
  'Sending to Jobber is being tested on one person. Only a visit that is theirs alone can be changed here for now. Make this change in Jobber.';
export const LIVE_GUARD_OTHER_PERSON =
  'Sending to Jobber is being tested on one person. Nobody else can be put on a visit from here for now. Do it in Jobber.';

/** Who is on the visit as Jobber's stored copy has it -- not as a change waiting to be sent would leave it. */
export function guardedTeamOf(visit: JobberVisit): GuardedPerson[] {
  return (visit.assignedUsers?.nodes ?? []).map((node) => ({ id: node.id, email: node.email?.raw ?? null }));
}

/**
 * The guard on a first live test (2026-12-02: "only ronil cajan"). `only` is
 * JOBBER_SCHEDULE_EDITS_LIVE_ONLY: Jobber user ids, matched exactly, or emails,
 * matched without regard to case. Returns why a change may not be sent, or null.
 *
 * A visit may be changed when everybody on it is on the list -- theirs alone.
 * A visit two people share is not, and neither is one that is somebody else's.
 * Its team may also be set on a visit nobody is on, since that visit is nobody
 * else's; either way the new team may hold only people on the list (or nobody).
 * With nobody on the list there is no guard, and `live` is for everyone.
 */
export function liveGuardProblem(
  only: readonly string[],
  kind: JobberVisitChangeKind,
  team: readonly GuardedPerson[],
  nextTeam: readonly GuardedPerson[] | null,
): string | null {
  if (!only.length) return null;
  const listed = (person: GuardedPerson) =>
    only.some((entry) => entry === person.id || (Boolean(person.email) && entry.toLowerCase() === person.email!.trim().toLowerCase()));
  const theirs = team.length > 0 && team.every(listed);
  if (kind !== 'TEAM') return theirs ? null : LIVE_GUARD_OTHER_VISIT;
  if (!theirs && team.length > 0) return LIVE_GUARD_OTHER_VISIT;
  // A team change with no team to read is not guessed at.
  if (!nextTeam) return LIVE_GUARD_OTHER_PERSON;
  return nextTeam.every(listed) ? null : LIVE_GUARD_OTHER_PERSON;
}

export interface StoredVisitChange {
  jobberVisitId: string;
  kind: JobberVisitChangeKind;
  mode: 'TEST' | 'LIVE';
  status: JobberVisitChangeStatus;
  value: unknown;
  lastError: string | null;
  updatedAt: Date;
}

/** The visit's days and clock times as the Edit visit window holds them. */
export function scheduleOf(payload: JobberVisit, today: string = businessDate()): JobberVisitSchedule {
  const start = payload.startAt ? new Date(payload.startAt) : null;
  const end = payload.endAt ? new Date(payload.endAt) : null;
  const startDate = start ? businessDate(start) : today;
  const endDate = end ? businessDate(end) : startDate;
  const timed = Boolean(start && end && !payload.allDay);
  return {
    startDate,
    // Jobber ends a whole-day visit at the next midnight on some accounts; a
    // visit never ends before it starts here.
    endDate: endDate < startDate ? startDate : endDate,
    startTime: timed ? businessClockTime(start!).slice(0, 5) : null,
    endTime: timed ? businessClockTime(end!).slice(0, 5) : null,
    // On no day in Jobber: the window opens with Schedule later ticked, on today's date.
    ...(start ? {} : { later: true }),
  };
}

/**
 * Jobber's copy of a visit with the office's changes over it. A change whose
 * stored value no longer passes its schema is left out rather than guessed at.
 */
export function layChanges(
  payload: JobberVisit,
  changes: readonly StoredVisitChange[],
  people: ReadonlyMap<string, JobberPerson>,
): JobberVisit {
  let visit = payload;
  for (const change of changes) {
    const parsed = JOBBER_VISIT_CHANGE_SCHEMAS[change.kind].safeParse(change.value);
    if (!parsed.success) continue;
    if (change.kind === 'TEAM') {
      const { jobberUserIds } = parsed.data as { jobberUserIds: string[] };
      visit = {
        ...visit,
        assignedUsers: {
          nodes: jobberUserIds.map((id) => {
            const person = people.get(id);
            return { id, email: { raw: person?.email ?? null }, name: { full: person?.name ?? null } };
          }),
        },
      };
    } else if (change.kind === 'SCHEDULE') {
      const schedule = parsed.data as JobberVisitSchedule;
      const timed = schedule.startTime !== null && schedule.endTime !== null;
      // Schedule later: on no day, so it leaves the day it was on as soon as it is saved.
      if (schedule.later) {
        visit = { ...visit, startAt: null, endAt: null };
        continue;
      }
      visit = {
        ...visit,
        startAt: businessInstant(schedule.startDate, timed ? `${schedule.startTime}:00` : '00:00:00').toISOString(),
        endAt: businessInstant(schedule.endDate, timed ? `${schedule.endTime}:00` : '23:59:00').toISOString(),
        allDay: !timed,
      };
    } else if (change.kind === 'DETAILS') {
      const text = parsed.data as { title: string; instructions: string };
      visit = { ...visit, title: text.title, instructions: text.instructions };
    } else if (change.kind === 'COMPLETE') {
      const { completed } = parsed.data as { completed: boolean };
      visit = { ...visit, completedAt: completed ? (visit.completedAt ?? change.updatedAt.toISOString()) : null };
    } else if (change.kind === 'ORDER') {
      // Where the office dragged it here: the calendar and the map read the day's order from this.
      // Only while Jobber still has it where it was then: a drag made in Jobber since is the newer word.
      const { order, over } = parsed.data as { order: number; over?: number | null };
      // One saved before Jobber's place was kept with it (v2.5.292 to v2.5.297) cannot say whether Jobber has
      // moved the visit since, and those were the ones Jobber refused: Jobber's order is shown for them.
      if (over !== undefined && (payload.overrideOrder ?? null) === over) visit = { ...visit, overrideOrder: order };
    }
  }
  return visit;
}

const WORST: JobberVisitChangeStatus[] = ['ABANDONED', 'FAILED', 'PENDING', 'SENT'];

/** What the Schedule says about a visit's changes; null when there are none to say. */
export function pendingOf(all: readonly StoredVisitChange[]): JobberVisitPendingChange | null {
  // A place in the day's order is this app's own and is never sent: there is nothing waiting to say of it.
  const changes = all.filter((change) => change.kind !== 'ORDER');
  const first = changes[0];
  if (!first) return null;
  const status = WORST.find((candidate) => changes.some((change) => change.status === candidate)) ?? 'PENDING';
  return {
    mode: first.mode === 'TEST' ? 'test' : 'live',
    kinds: changes.map((change) => change.kind),
    status,
    error: changes.find((change) => change.status === status && change.lastError)?.lastError ?? null,
    deleted: changes.some((change) => change.kind === 'DELETE'),
  };
}
