'use client';

import { IT_SWITCHES_OFF, type ItSwitchKey, type ItSwitches } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './api';

const KEY = ['admin', 'it-switches'] as const;

/**
 * IT tools > Switches, as the server has them. A file of its own, since the
 * Schedule's windows read it and nothing of the large `queries.ts` should
 * load with a card. One small read, kept five minutes; no provider is asked.
 */
export const useItSwitches = (enabled = true) =>
  useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api<ItSwitches>('/api/v1/admin/it-switches', { signal }),
    enabled,
    staleTime: 5 * 60_000,
  });

/** Whether one switch is on. Off while it is being read, and when it could not be. */
export const useItSwitch = (key: ItSwitchKey): boolean => (useItSwitches().data ?? IT_SWITCHES_OFF)[key] === true;

export function useSetItSwitch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ key, on }: { key: ItSwitchKey; on: boolean }) =>
      api<ItSwitches>(`/api/v1/admin/it-switches/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ on }) }),
    onSuccess: (switches) => client.setQueryData(KEY, switches),
  });
}
