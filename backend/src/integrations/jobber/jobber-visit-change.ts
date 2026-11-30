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
    }
  }
  return visit;
}

const WORST: JobberVisitChangeStatus[] = ['ABANDONED', 'FAILED', 'PENDING', 'SENT'];

/** What the Schedule says about a visit's changes; null when there are none to say. */
export function pendingOf(changes: readonly StoredVisitChange[]): JobberVisitPendingChange | null {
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
