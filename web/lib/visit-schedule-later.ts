import type { VisitScheduleLater } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '@/lib/api';

/**
 * Jobber's "Schedule later" on a visit only this app has (2026-12-22): off
 * the calendar and in Unscheduled, with whoever is on it still on it. Read
 * once as a window opens; this app's own row, and nothing is asked of Jobber.
 */
const laterKey = (inspectionId: string) => ['admin', 'inspections', inspectionId, 'schedule-later'] as const;
const laterPath = (inspectionId: string) => `/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/schedule-later`;

/** What is read again once a visit leaves the calendar or comes back to it. */
const AFFECTED = [
  ['admin', 'inspections'],
  ['admin', 'jobber', 'day'],
] as const;

export function useVisitScheduleLater(inspectionId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: laterKey(inspectionId ?? ''),
    queryFn: ({ signal }) => api<VisitScheduleLater>(laterPath(inspectionId!), { signal }),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 60_000,
  });
  // Whatever answered, the windows are handed yes or no: an older server knows nothing of this.
  return { ...query, later: query.data?.later === true };
}

export function useSaveVisitScheduleLater() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ inspectionId, later }: { inspectionId: string; later: boolean }) =>
      api<VisitScheduleLater>(laterPath(inspectionId), { method: 'PUT', body: JSON.stringify({ later }) }),
    onSuccess: (_saved, { inspectionId }) => {
      void client.invalidateQueries({ queryKey: laterKey(inspectionId) });
      for (const queryKey of AFFECTED) void client.invalidateQueries({ queryKey });
    },
  });
}
