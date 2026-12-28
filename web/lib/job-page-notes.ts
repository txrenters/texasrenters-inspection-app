'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JobPageNote, JobPageNoteInput, JobPageNotes } from '@texasrenters/shared';

import { api } from '@/lib/api';

/**
 * Notes left on a Jobber job's page in this app (2026-12-28): kept here only,
 * never sent to Jobber. Read from this app's own database -- nothing billed,
 * nothing polled -- once as the page opens and again after each change.
 */

const BASE = '/api/v1/admin/job-page-notes';
const jobQuery = (jobberJobId: string) => `?jobberJobId=${encodeURIComponent(jobberJobId)}`;
export const jobPageNotesKey = (jobberJobId: string) => ['admin', 'job-page-notes', jobberJobId] as const;

export const useJobPageNotes = (jobberJobId: string) =>
  useQuery({
    queryKey: jobPageNotesKey(jobberJobId),
    queryFn: ({ signal }) => api<JobPageNotes>(`${BASE}${jobQuery(jobberJobId)}`, { signal }),
    enabled: Boolean(jobberJobId),
  });

function useRefresh(jobberJobId: string) {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: jobPageNotesKey(jobberJobId) });
}

/** The note was kept; this many of its files were not. */
export class NoteFilesNotKept extends Error {
  constructor(
    readonly count: number,
    why: string,
  ) {
    super(why);
  }
}

/**
 * Adds a note, or changes the one named, then its files one at a time: a note
 * is never lost to a file the storage refused -- that is said, and the note
 * is kept.
 */
export function useSaveJobPageNote(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: async ({ id, input, files = [] }: { id?: string; input: JobPageNoteInput; files?: File[] }) => {
      const saved = id
        ? await api<JobPageNote>(`${BASE}/${id}`, { method: 'PUT', body: JSON.stringify(input) })
        : await api<JobPageNote>(`${BASE}${jobQuery(jobberJobId)}`, { method: 'POST', body: JSON.stringify(input) });
      let lost = 0;
      let why = '';
      for (const file of files) {
        const form = new FormData();
        form.append('file', file);
        try {
          await api<JobPageNote>(`${BASE}/${saved.id}/files`, { method: 'POST', body: form });
        } catch (error) {
          lost += 1;
          why = error instanceof Error ? error.message : 'A file could not be kept.';
        }
      }
      if (lost) throw new NoteFilesNotKept(lost, why);
      return saved;
    },
    onSettled: refresh,
  });
}

export function useRemoveJobPageNote(jobberJobId: string) {
  const refresh = useRefresh(jobberJobId);
  return useMutation({
    mutationFn: (id: string) => api<{ id: string; removed: true }>(`${BASE}/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
}

/** Opens a note's file: a short-lived link, or the bytes through the API where there is none. */
export async function openJobPageNoteFile(fileId: string) {
  const { url } = await api<{ url: string | null }>(`${BASE}/files/${fileId}/link`);
  if (url) return void window.open(url, '_blank', 'noopener');
  window.open(`${process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, '') ?? ''}${BASE}/files/${fileId}/content`, '_blank', 'noopener');
}
