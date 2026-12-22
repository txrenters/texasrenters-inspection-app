import { NO_VISIT_REMINDER, type VisitReminder } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '@/lib/api';

/**
 * Jobber's "Team reminder" on a visit only this app has (2026-12-22): read
 * once as a window opens, saved with the window's Save. This app's own row;
 * nothing is asked of Jobber.
 */
const reminderKey = (inspectionId: string) => ['admin', 'inspections', inspectionId, 'visit-reminder'] as const;
const reminderPath = (inspectionId: string) => `/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/visit-reminder`;

export function useVisitReminder(inspectionId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: reminderKey(inspectionId ?? ''),
    queryFn: ({ signal }) => api<VisitReminder>(reminderPath(inspectionId!), { signal }),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 60_000,
  });
  // Whatever answered, the windows are handed a number or none: an older server knows nothing of this.
  const data: VisitReminder | undefined = query.data
    ? typeof query.data.minutesBefore === 'number'
      ? query.data
      : NO_VISIT_REMINDER
    : undefined;
  return { ...query, data };
}

export function useSaveVisitReminder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ inspectionId, minutesBefore }: { inspectionId: string; minutesBefore: number | null }) =>
      api<VisitReminder>(reminderPath(inspectionId), { method: 'PUT', body: JSON.stringify({ minutesBefore }) }),
    onSuccess: (_saved, { inspectionId }) => client.invalidateQueries({ queryKey: reminderKey(inspectionId) }),
  });
}
