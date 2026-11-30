'use client';

import type {
  JobberPerson,
  JobberScheduleEdits,
  JobberVisitChangeKind,
  JobberVisitChangeValues,
  JobberVisitEditable,
} from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';

import { api } from './api';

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

const ROUTE: Record<JobberVisitChangeKind, { method: 'PUT' | 'POST' | 'DELETE'; path: string }> = {
  TEAM: { method: 'PUT', path: '/team' },
  SCHEDULE: { method: 'PUT', path: '/schedule' },
  DETAILS: { method: 'PUT', path: '/details' },
  COMPLETE: { method: 'POST', path: '/complete' },
  DELETE: { method: 'DELETE', path: '' },
};

export type JobberVisitChangeRequest = {
  [Kind in JobberVisitChangeKind]: { jobberVisitId: string; kind: Kind; value: JobberVisitChangeValues[Kind] };
}[JobberVisitChangeKind];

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
