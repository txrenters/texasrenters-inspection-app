'use client';

import type { ScheduleAssignee, ScheduleDayItem, ScheduleItemCreate, SupplyStoreOption } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './api';

/**
 * Tasks and events made on the Schedule (2026-12-01), as Jobber's calendar has
 * them. The app's own records: each of these is one read or one write of this
 * app's database, on a click. None calls Jobber or a billed provider.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';

/** Where one of a task's photographs is read from: this app's own storage, through the API. */
export const scheduleItemPhotoPath = (itemId: string, photoId: string) =>
  `${JOBBER}/day/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(photoId)}/content`;

/** Who a task can be given to. Read when the list first opens, and kept. */
export const useScheduleAssignees = (enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'assignees'] as const,
    queryFn: ({ signal }) => api<ScheduleAssignee[]>(`${JOBBER}/day/assignees`, { signal }),
    enabled,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

/**
 * The supply stores a task can be at (2026-12-29): the office's own list, every Home Depot in Texas. Read
 * when a Task form first opens and kept for the session: one read of this app's table, no service behind it.
 * An answer that is no list is no stores.
 */
export const useSupplyStores = (enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'jobber', 'stores'] as const,
    queryFn: async ({ signal }) => {
      const stores = await api<SupplyStoreOption[]>(`${JOBBER}/day/stores`, { signal });
      return Array.isArray(stores) ? stores : [];
    },
    enabled,
    staleTime: 60 * 60_000,
    refetchOnWindowFocus: false,
  });

/** The days are what change: the item is drawn from the day it is on. */
function useRefreshDays() {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'day'] });
}

export const useCreateScheduleItem = () => {
  const refresh = useRefreshDays();
  return useMutation({
    mutationFn: (item: ScheduleItemCreate) =>
      api<ScheduleDayItem>(`${JOBBER}/day/items`, { method: 'POST', body: JSON.stringify(item) }),
    onSuccess: refresh,
  });
};

/**
 * A task or an event dragged on the Schedule (2026-12-23): to another day, another time of day, or -- a
 * task -- from one person's column to another's. Only what changes is said. One request to this app.
 */
export interface ScheduleItemMove {
  id: string;
  date?: string;
  /** "HH:MM" on the Texas clock; null for Anytime. */
  startTime?: string | null;
  /** Whose column it was picked up in, null for Unassigned's, and whose it was dropped on. */
  from?: string | null;
  to?: string | null;
}

export const useMoveScheduleItem = () => {
  const refresh = useRefreshDays();
  return useMutation({
    mutationFn: ({ id, ...move }: ScheduleItemMove) =>
      api<{ moved: boolean }>(`${JOBBER}/day/items/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify(move) }),
    onSuccess: refresh,
  });
};

export type ScheduleItemAction = { id: string; action: 'complete'; completed: boolean } | { id: string; action: 'delete' };

export const useScheduleItemAction = () => {
  const refresh = useRefreshDays();
  return useMutation({
    mutationFn: (request: ScheduleItemAction): Promise<Record<string, boolean>> =>
      request.action === 'delete'
        ? api<Record<string, boolean>>(`${JOBBER}/day/items/${request.id}`, { method: 'DELETE' })
        : api<Record<string, boolean>>(`${JOBBER}/day/items/${request.id}/complete`, {
            method: 'POST',
            body: JSON.stringify({ completed: request.completed }),
          }),
    onSuccess: refresh,
  });
};

/** A Jobber task's id on the Schedule is Jobber's own behind this. */
const JOBBER_TASK = 'jobber-task:';

/**
 * Completed ticked or unticked on one of Jobber's own tasks (2026-12-21). The
 * one thing here that reaches Jobber: one mutation on the click, none on a
 * read. Its day is read again once Jobber has taken it.
 */
export const useJobberTaskComplete = () => {
  const refresh = useRefreshDays();
  return useMutation({
    mutationFn: (request: { id: string; completed: boolean }) =>
      api<{ completed: boolean; sent: boolean }>(`${JOBBER}/day/tasks/complete`, {
        method: 'POST',
        body: JSON.stringify({
          jobberTaskId: request.id.startsWith(JOBBER_TASK) ? request.id.slice(JOBBER_TASK.length) : request.id,
          completed: request.completed,
        }),
      }),
    onSuccess: refresh,
  });
};
