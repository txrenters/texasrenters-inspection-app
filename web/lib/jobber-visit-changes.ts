'use client';

import type {
  JobberDayComparison,
  JobberPerson,
  JobberScheduleEdits,
  JobberVisitChangeKind,
  JobberVisitChangeValues,
  JobberVisitEditable,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';

import { api } from './api';
import { dayWithOrders, jobberUserOf, movedSchedule, movedTeam, movedToDay } from './schedule-drag';

/**
 * The Schedule's visit windows (2026-12-01): the team, the schedule, the title
 * and instructions, done, deleted.
 *
 * Whether they change anything is the server's switch, carried on the day the
 * calendar already reads: off (the buttons say "Not in this app yet"), test
 * (saved here, never sent to Jobber) or live (saved here and sent). Nothing
 * here calls Jobber or any billed provider -- each is a read or a write of this
 * app's own database, made once, on a click.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';

/** The mode the calendar's days were read in. Off outside a calendar, and until a day has loaded. */
export const ScheduleEditsContext = createContext<JobberScheduleEdits>('off');
export const useScheduleEdits = () => useContext(ScheduleEditsContext);

const keys = {
  people: ['admin', 'jobber', 'people'] as const,
  editable: (jobberVisitId: string) => ['admin', 'jobber', 'visit-editable', jobberVisitId] as const,
};

/** Who can be put on a visit. Read when a picker opens, and kept: the list changes when Jobber hires. */
export const useJobberPeople = (enabled: boolean) =>
  useQuery({
    queryKey: keys.people,
    queryFn: ({ signal }) => api<JobberPerson[]>(`${JOBBER}/day/people`, { signal }),
    enabled,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

/** One visit as the office left it, read only while its popup or Edit visit is open. */
export const useJobberVisitEditable = (jobberVisitId: string | null, enabled: boolean) =>
  useQuery({
    queryKey: keys.editable(jobberVisitId ?? ''),
    queryFn: ({ signal }) =>
      api<JobberVisitEditable>(`${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId!)}/editable`, { signal }),
    enabled: enabled && Boolean(jobberVisitId),
    refetchOnWindowFocus: false,
  });

/** A place in the day's order is not one of the windows': it is saved a list at a time (useJobberDayReorder). */
type WindowKind = Exclude<JobberVisitChangeKind, 'ORDER'>;

const ROUTE: Record<WindowKind, { method: 'PUT' | 'POST' | 'DELETE'; path: string }> = {
  TEAM: { method: 'PUT', path: '/team' },
  SCHEDULE: { method: 'PUT', path: '/schedule' },
  DETAILS: { method: 'PUT', path: '/details' },
  COMPLETE: { method: 'POST', path: '/complete' },
  DELETE: { method: 'DELETE', path: '' },
};

export type JobberVisitChangeRequest = {
  [Kind in WindowKind]: { jobberVisitId: string; kind: Kind; value: JobberVisitChangeValues[Kind] };
}[WindowKind];

/**
 * What a save refreshes: the days and the visit as the office left it. Not
 * Visit details, which is read from Jobber and has nothing new to say until
 * Jobber has the change.
 */
function useRefresh() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day'] });
    void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'visit-editable'] });
    // A visit taken off its day, or given one (Schedule later, 2026-12-21): this app's own copies, read again.
    void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'unscheduled'] });
    // A work order given a person or a day is no longer one the matcher suggests (2026-12-21).
    void client.invalidateQueries({ queryKey: ['admin', 'work-order-matching', 'suggestions'] });
  };
}

/** One change of one kind: the whole new value. */
export const useJobberVisitChange = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ jobberVisitId, kind, value }: JobberVisitChangeRequest) =>
      api<{ kind: JobberVisitChangeKind; mode: 'test' | 'live'; queued: boolean }>(
        `${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId)}${ROUTE[kind].path}`,
        { method: ROUTE[kind].method, ...(kind === 'DELETE' ? {} : { body: JSON.stringify(value) }) },
      ),
    onSuccess: refresh,
  });
};

/** A change sent again after Jobber refused it, or taken back ("Use Jobber's"). */
export const useJobberVisitChangeAction = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({
      jobberVisitId,
      kinds,
      action,
    }: {
      jobberVisitId: string;
      kinds: JobberVisitChangeKind[];
      action: 'retry' | 'withdraw';
    }) =>
      Promise.all(
        kinds.map((kind) =>
          api<Record<string, unknown>>(
            `${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId)}/changes/${kind}${action === 'retry' ? '/retry' : ''}`,
            { method: action === 'retry' ? 'POST' : 'DELETE' },
          ),
        ),
      ),
    onSettled: refresh,
  });
};

/** Where a dragged card was dropped: whose column, and the Anytime row (null) or a clock time. */
export interface VisitDrop {
  jobberVisitId: string;
  /** The column it was dragged from and the one it was dropped in; a null id is Unassigned. */
  from: { technicianId: string | null; name: string };
  to: { technicianId: string | null; name: string };
  /** Undefined to leave when it is alone; null for Anytime; else "HH:MM". */
  start?: string | null;
}

/**
 * A card dragged on the Day view (2026-12-03). The whole new team and the whole
 * new schedule, sent by the same two requests the visit's own windows send --
 * so the switch, the guard, the audit line and the queue to Jobber are theirs.
 *
 * One drop: the people list (kept ten minutes), the visit as the office left
 * it, then one write for the team and one for the time, each only if it
 * changed. All of this app's own database; nothing calls Jobber here.
 */
export const useJobberVisitDrop = () => {
  const client = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ jobberVisitId, from, to, start }: VisitDrop) => {
      const visitPath = `${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId)}`;
      const [people, visit] = await Promise.all([
        client.fetchQuery({
          queryKey: keys.people,
          queryFn: () => api<JobberPerson[]>(`${JOBBER}/day/people`),
          staleTime: 10 * 60_000,
        }),
        api<JobberVisitEditable>(`${visitPath}/editable`),
      ]);
      const team = visit.team.map((person) => person.jobberUserId);
      const toUser = jobberUserOf(people, to.technicianId);
      if (to.technicianId && !toUser)
        throw new Error(`${to.name} has not been on a visit in Jobber yet, so a visit cannot be dragged to them. Use Edit on the visit.`);
      // The column it came from, as Jobber knows them; when that cannot be told and one person is on it, it is them.
      const fromUser = jobberUserOf(people, from.technicianId) ?? (from.technicianId && team.length === 1 ? team[0]! : null);
      if (from.technicianId && !fromUser)
        throw new Error(`${from.name} could not be found on this visit. Use Edit on the visit.`);
      const nextTeam = from.technicianId === to.technicianId ? null : movedTeam(team, fromUser, toUser);
      const nextSchedule = start === undefined ? null : movedSchedule(visit.schedule, start);
      if (nextTeam) await api(`${visitPath}/team`, { method: 'PUT', body: JSON.stringify({ jobberUserIds: nextTeam }) });
      if (nextSchedule) await api(`${visitPath}/schedule`, { method: 'PUT', body: JSON.stringify(nextSchedule) });
      return { team: Boolean(nextTeam), schedule: Boolean(nextSchedule) };
    },
    onSettled: refresh,
  });
};

/** Where a card dragged on the Week or the Month view was dropped: the day, and on the Week view its Anytime row or a clock time. */
export interface VisitDayDrop {
  jobberVisitId: string;
  /** The day its card was drawn on, `yyyy-MM-dd`. */
  from: string;
  /** The day it was let go on, `yyyy-MM-dd`. */
  day: string;
  /** Null for Anytime; "HH:MM" for an hour; left out on the Month view, where a day has neither and the clock time stays. */
  start?: string | null;
}

/**
 * A card dragged to another day on the Week view or the Month view
 * (2026-12-08). The whole new schedule, sent by the request the visit's Edit
 * window sends for a new day -- so the switch, the guard, the audit line and
 * the queue to Jobber are its. Who is on the visit is not touched: that is
 * the Day view's columns.
 *
 * One drop: the visit as the office left it, one write if its schedule
 * changes, then one read each of the day it left and the day it landed on.
 * Not of every day on screen, as the other saves make: the Month view shows
 * thirty, and only those two have changed. All of this app's own database;
 * nothing here calls Jobber, Mapbox or any billed provider. The card stays
 * dimmed until the two days are read, so it is not seen back on its old day
 * in between.
 */
export const useJobberVisitDayDrop = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobberVisitId, day, start }: VisitDayDrop) => {
      const visitPath = `${JOBBER}/day/visits/${encodeURIComponent(jobberVisitId)}`;
      const visit = await api<JobberVisitEditable>(`${visitPath}/editable`);
      const next = movedToDay(visit.schedule, day, start);
      if (next) await api(`${visitPath}/schedule`, { method: 'PUT', body: JSON.stringify(next) });
      return { day: next ? next.startDate !== visit.schedule.startDate : false, schedule: Boolean(next) };
    },
    onSettled: (_changed, _error, { from, day }) =>
      Promise.all([
        ...[...new Set([from, day])].map((date) => client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day', date] })),
        client.invalidateQueries({ queryKey: ['admin', 'jobber', 'visit-editable'] }),
      ]),
  });
};

/**
 * A card dragged up or down a person's Anytime list (2026-12-04): the new
 * place of each visit that moved, saved together by one request.
 *
 * The day is redrawn at once from what was dropped -- the calendar's list and
 * the map's arrows -- and then read again, so what the server kept is what
 * stays. The order is kept in this app and never sent to Jobber, whose API has
 * no way to take it (2026-12-05). One write of this app's own database a drop, then the one read of the
 * day every save makes; nothing calls Jobber or Mapbox here. The map's arrows
 * are straight lines drawn in the browser from places it already has.
 */
export const useJobberDayReorder = () => {
  const client = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ visits }: { date: string; visits: { jobberVisitId: string; order: number }[] }) =>
      api<{ visits: number; mode: 'test' | 'live'; queued: boolean }>(`${JOBBER}/day/order`, {
        method: 'PUT',
        body: JSON.stringify({ visits }),
      }),
    onMutate: async ({ date, visits }) => {
      // A read of the day already on its way would put the old order back over this one.
      await client.cancelQueries({ queryKey: ['admin', 'jobber', 'day', date] });
      client.setQueryData<JobberDayComparison>(['admin', 'jobber', 'day', date], (day) =>
        day ? dayWithOrders(day, visits) : day,
      );
    },
    onSettled: refresh,
  });
};
