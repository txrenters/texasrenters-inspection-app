'use client';

import type { InspectionOnFile } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './api';
import { verifyAffectedQueries } from './state-consistency';

/**
 * Everything a change to a visit can show up in: the lists, the counts and the
 * Schedule's days. Written out, as `queries.ts` has them under `keys`: this is
 * read as the Schedule's cards load, and nothing of that large module should be.
 */
const VISIT_AFFECTS: (readonly unknown[])[] = [
  ['admin', 'inspections'],
  ['admin', 'assignments'],
  ['admin', 'dashboard'],
  ['admin', 'jobber', 'day'],
  // Somebody put on a work order here takes it out of the AI suggestions.
  ['admin', 'work-order-matching', 'suggestions'],
];

const post = (inspectionId: string, action: string, body: unknown) =>
  api(`/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/${action}`, { method: 'POST', body: JSON.stringify(body) });

/**
 * The tenant's contact and the gate, lockbox and key codes on file for a
 * visit's home, for its Details (the office, 2026-12-21: "the tenant ccontact
 * gate, lock codes put em in details"). Asked for when the popup or a window
 * opens, one visit at a time, through the request the visit's own page makes:
 * the codes of every home on the day are not sent with the calendar.
 */
export const useVisitOnFile = (inspectionId: string | null | undefined, enabled = true) =>
  useQuery({
    queryKey: ['admin', 'inspections', inspectionId, 'on-file', 'schedule'] as const,
    queryFn: ({ signal }) => api<InspectionOnFile>(`/api/v1/admin/inspections/${encodeURIComponent(inspectionId!)}/on-file`, { signal }),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 5 * 60_000,
  });

/**
 * What the Schedule's popup changes on a visit that only this app has
 * (2026-12-21: "i want all pop up to be the same we cant rely on jobber since
 * we are trying to remove it").
 *
 * No new endpoint: each is the request the visit's own page already makes, so
 * the server's permissions and its audit rows are the same ones. A visit Jobber
 * has keeps going through `useJobberVisitChange`, which mirrors to Jobber.
 */
export function useAppVisitActions() {
  const client = useQueryClient();
  const onSuccess = () => void verifyAffectedQueries(client, VISIT_AFFECTS);
  return {
    /** Put a technician on it, change who, or take them off. `assigned`: whether somebody is on it now. */
    team: useMutation({
      mutationFn: ({ inspectionId, technicianId, assigned }: { inspectionId: string; technicianId: string | null; assigned: boolean }) =>
        technicianId
          ? post(inspectionId, assigned ? 'reassign' : 'assign', {
              technicianId,
              reason: 'Changed on the Schedule',
              idempotencyKey: crypto.randomUUID(),
            })
          : post(inspectionId, 'unassign', { reason: 'Removed on the Schedule' }),
      onSuccess,
    }),
    /** The Completed tick: closes the visit by hand, or opens it again. */
    completed: useMutation({
      mutationFn: ({ inspectionId, completed }: { inspectionId: string; completed: boolean }) =>
        completed
          ? post(inspectionId, 'complete', { reason: 'Marked completed on the Schedule' })
          : post(inspectionId, 'reopen', { reason: 'Completed was unticked on the Schedule' }),
      onSuccess,
    }),
    /** Edit visit: its day, its hours or Anytime, and the office's notes; Delete cancels it. */
    edit: useMutation({
      mutationFn: ({
        inspectionId,
        ...changes
      }: {
        inspectionId: string;
        scheduledAt?: string;
        internalNotes?: string;
        /** Texas clock times, "09:00": both or neither. */
        startTime?: string;
        endTime?: string;
        anytime?: boolean;
        status?: 'CANCELLED';
        cancellationReason?: string;
      }) =>
        api(`/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}`, { method: 'PATCH', body: JSON.stringify(changes) }),
      onSuccess,
    }),
    /** The instructions the office writes for the visit: its own field, apart from its Details. */
    instructions: useMutation({
      // `title`: the visit's own title, sent only when it was changed to something (2026-12-22); the
      // server keeps the one it has when none is sent.
      mutationFn: ({ inspectionId, instructions, title }: { inspectionId: string; instructions: string; title?: string }) =>
        api(`/api/v1/admin/inspections/${encodeURIComponent(inspectionId)}/jobber-visit`, {
          method: 'PATCH',
          body: JSON.stringify({ details: instructions, ...(title ? { title } : {}) }),
        }),
      onSuccess,
    }),
  };
}
