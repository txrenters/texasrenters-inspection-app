'use client';

import type { Checklist, ChecklistInput } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './api';

const KEY = ['admin', 'checklists'] as const;
const PATH = '/api/v1/admin/checklists';

/**
 * The office's own checklists: Settings > Checklists, and the names Edit
 * visit's "Add Checklist" offers. A file of its own, so a Schedule window
 * loads nothing of the large `queries.ts`. This app's own rows; kept a minute.
 */
export const useChecklists = (enabled = true) =>
  useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api<Checklist[]>(PATH, { signal }),
    enabled,
    staleTime: 60_000,
  });

export function useChecklistMutations() {
  const client = useQueryClient();
  // A visit's own copy names its checklists and counts their questions, so it is read again too.
  const onSuccess = () => {
    void client.invalidateQueries({ queryKey: KEY });
    void client.invalidateQueries({ queryKey: ['admin', 'inspections'], predicate: (query) => query.queryKey.includes('visit-extras') });
  };
  return {
    create: useMutation({
      mutationFn: (input: ChecklistInput) => api<Checklist>(PATH, { method: 'POST', body: JSON.stringify(input) }),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: ChecklistInput }) =>
        api<Checklist>(`${PATH}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api<{ id: string }>(`${PATH}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      onSuccess,
    }),
  };
}
