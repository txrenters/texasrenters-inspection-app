import { useQuery } from '@tanstack/react-query';

import { repositories } from '@/src/repositories';

/** Its own root: not under `['inspection', id]`, so a re-read of the job does not ask for it again. */
export const officeNotesKey = (inspectionId: string) => ['officeJobNotes', inspectionId] as const;

/**
 * The office's notes on the visit's job (2026-12-29), read-only.
 *
 * Read when the visit's screen opens and on a pull, never on a timer: one
 * request to this app's own API, which reads its own database. Nothing reaches
 * Jobber or a billed provider.
 */
export function useOfficeNotes(inspectionId: string) {
  const query = useQuery({
    queryKey: officeNotesKey(inspectionId),
    queryFn: () => repositories.visitWork.officeNotes(inspectionId),
    enabled: Boolean(inspectionId),
    staleTime: 60_000,
  });
  return { notes: query.data?.notes ?? [], refetch: query.refetch };
}
