'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JobCosts, JobExpense, JobExpenseInput, JobTimeEntry, JobTimeEntryInput } from '@texasrenters/shared';

import { api } from '@/lib/api';

/**
 * Time and expenses entered on a Jobber job's page in this app (2026-12-10):
 * kept here only, never sent to Jobber. Read from this app's own database --
 * nothing billed, nothing polled -- once as the page opens and again after
 * each change.
 */

const BASE = '/api/v1/admin/job-costs';
const jobQuery = (jobberJobId: string) => `?jobberJobId=${encodeURIComponent(jobberJobId)}`;
export const jobCostsKey = (jobberJobId: string) => ['admin', 'job-costs', jobberJobId] as const;

export const useJobCosts = (jobberJobId: string) =>
  useQuery({
    queryKey: jobCostsKey(jobberJobId),
    queryFn: ({ signal }) => api<JobCosts>(`${BASE}${jobQuery(jobberJobId)}`, { signal }),
    enabled: Boolean(jobberJobId),
  });

function useRefresh(jobberJobId: string) {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: jobCostsKey(jobberJobId) });
}

/** Adds a time entry, or changes the one named. */
export function useSaveJobTimeEntry(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: JobTimeEntryInput }) =>
      id
        ? api<JobTimeEntry>(`${BASE}/time-entries/${id}`, { method: 'PUT', body: JSON.stringify(input) })
        : api<JobTimeEntry>(`${BASE}/time-entries${jobQuery(jobberJobId)}`, { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: refresh,
  });
}

export function useRemoveJobTimeEntry(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: (id: string) => api<{ id: string; removed: true }>(`${BASE}/time-entries/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
}

/**
 * Adds an expense, or changes the one named, then its receipt when one was
 * chosen: two requests, so an expense is never lost to a receipt the storage
 * refused -- that one is said, and the expense is kept.
 */
export function useSaveJobExpense(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: async ({ id, input, receipt }: { id?: string; input: JobExpenseInput; receipt?: File | null }) => {
      const saved = id
        ? await api<JobExpense>(`${BASE}/expenses/${id}`, { method: 'PUT', body: JSON.stringify(input) })
        : await api<JobExpense>(`${BASE}/expenses${jobQuery(jobberJobId)}`, { method: 'POST', body: JSON.stringify(input) });
      if (!receipt) return saved;
      const form = new FormData();
      form.append('file', receipt);
      try {
        return await api<JobExpense>(`${BASE}/expenses/${saved.id}/receipt`, { method: 'POST', body: form });
      } catch (error) {
        throw new ReceiptNotKept(error instanceof Error ? error.message : 'The receipt could not be kept.');
      }
    },
    onSettled: refresh,
  });
}

/** The expense was kept; its receipt was not. */
export class ReceiptNotKept extends Error {}

export function useRemoveJobExpense(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: (id: string) => api<{ id: string; removed: true }>(`${BASE}/expenses/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
}

/** Opens a receipt: a short-lived link, or the bytes through the API where there is none. */
export async function openReceipt(expenseId: string) {
  const { url } = await api<{ url: string | null }>(`${BASE}/expenses/${expenseId}/receipt/link`);
  if (url) return void window.open(url, '_blank', 'noopener');
  window.open(`${process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, '') ?? ''}${BASE}/expenses/${expenseId}/receipt/content`, '_blank', 'noopener');
}
