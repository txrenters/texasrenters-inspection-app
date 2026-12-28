import type { ChecklistAnswer, VisitChecklists, VisitNotes } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';

import { repositories } from '@/src/repositories';
import { ApiConnectionError } from '@/src/storage/offline-record-cache';
import { leftToSend, type DraftEntry } from '@/src/utils/visit-work';

/** Their own roots: not under `['inspection', id]`, so a re-read of the job does not ask for these again. */
export const visitWorkKeys = {
  notes: (inspectionId: string) => ['visitNotes', inspectionId] as const,
  checklists: (inspectionId: string) => ['visitChecklists', inspectionId] as const,
};

/** A note the server does not wholly have, and why the last try stopped. */
export interface UnsentEntry {
  draft: DraftEntry;
  problem: string;
}

const words = (caught: unknown) =>
  caught instanceof ApiConnectionError
    ? 'Not sent: no connection. It is still here. Try again.'
    : caught instanceof Error && caught.message
      ? caught.message
      : 'It could not be sent. Try again.';

/**
 * A work order's notes, photographs and checklists while its visit runs
 * (2026-12-28).
 *
 * Read when the visit's screen opens and on a pull, never on a timer: each is
 * one request to this app's own API. A note is sent on its Save and each of
 * its photographs after it, one at a time; the server's answer is the visit's
 * notes as they now stand, shown at once. What could not be sent stays on the
 * screen with why, and Try again sends only what the server does not have --
 * under the same id and keys, so nothing is kept twice.
 */
export function useVisitWork(inspectionId: string, enabled: boolean) {
  const client = useQueryClient();
  const notes = useQuery({
    queryKey: visitWorkKeys.notes(inspectionId),
    queryFn: () => repositories.visitWork.notes(inspectionId),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 60_000,
  });
  const checklists = useQuery({
    queryKey: visitWorkKeys.checklists(inspectionId),
    queryFn: () => repositories.visitWork.checklists(inspectionId),
    enabled: enabled && Boolean(inspectionId),
    staleTime: 60_000,
  });
  const [unsent, setUnsent] = useState<UnsentEntry[]>([]);
  const [sending, setSending] = useState<string | null>(null);
  /** One send at a time: two at once could put a photograph on a note before the note is there. */
  const busy = useRef(false);

  const send = useCallback(
    async (draft: DraftEntry): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      setSending(draft.id);
      const key = visitWorkKeys.notes(inspectionId);
      const took = (answer: VisitNotes) => {
        client.setQueryData(key, answer);
        return answer.notes;
      };
      try {
        let now = client.getQueryData<VisitNotes>(key)?.notes ?? [];
        if (leftToSend(draft, now).note) now = took(await repositories.visitWork.addNote(inspectionId, draft.id, draft.text.trim()));
        for (const photo of leftToSend(draft, now).photos) now = took(await repositories.visitWork.addPhoto(inspectionId, draft.id, photo));
        setUnsent((current) => current.filter((entry) => entry.draft.id !== draft.id));
        return true;
      } catch (caught) {
        const problem = words(caught);
        setUnsent((current) => [...current.filter((entry) => entry.draft.id !== draft.id), { draft, problem }]);
        return false;
      } finally {
        busy.current = false;
        setSending(null);
      }
    },
    [client, inspectionId],
  );

  const discard = useCallback((draftId: string) => setUnsent((current) => current.filter((entry) => entry.draft.id !== draftId)), []);

  const saveChecklist = useMutation({
    mutationFn: ({ checklistId, answers }: { checklistId: string; answers: ChecklistAnswer[] }) =>
      repositories.visitWork.saveChecklist(inspectionId, checklistId, answers),
    onSuccess: (fill) =>
      client.setQueryData<VisitChecklists>(visitWorkKeys.checklists(inspectionId), (current) => ({
        checklists: (current?.checklists ?? []).map((kept) => (kept.checklist.id === fill.checklist.id ? fill : kept)),
      })),
  });

  const refetchNotes = notes.refetch;
  const refetchChecklists = checklists.refetch;
  const refresh = useCallback(() => {
    void refetchNotes();
    void refetchChecklists();
  }, [refetchNotes, refetchChecklists]);

  return {
    notes: notes.data?.notes ?? [],
    checklists: checklists.data?.checklists ?? [],
    loading: notes.isLoading || checklists.isLoading,
    failed: notes.isError,
    unsent,
    sending,
    send,
    discard,
    saveChecklist,
    refresh,
  };
}
