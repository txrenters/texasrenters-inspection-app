import type { OtherMaterialInput, OtherMaterials } from '@texasrenters/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { repositories } from '@/src/repositories';
import { ApiConnectionError, ApiRefusalError } from '@/src/storage/offline-record-cache';

/** Its own root: not under `['inspection', id]`, so a re-read of the job does not ask for it again. */
export const otherMaterialsKey = (inspectionId: string) => ['otherMaterials', inspectionId] as const;

/** Why a send stopped, in words for the screen. */
export const otherMaterialFailure = (caught: unknown) =>
  caught instanceof ApiConnectionError
    ? 'Not saved: no connection. It is still typed here. Try again when there is signal.'
    : // The office's server from before this was built answers "Cannot PUT /api/...": said in plain words (2026-12-29).
      caught instanceof ApiRefusalError && caught.status === 404 && caught.code !== 'ASSIGNED_INSPECTION_NOT_FOUND'
      ? 'Not saved: the office is still being updated for this. It is still typed here. Try again in a little while.'
      : caught instanceof Error && caught.message
      ? caught.message
      : 'It could not be saved. Try again.';

/**
 * What was used on the job that was not on the truck (2026-12-29).
 *
 * Read when a screen that shows it opens and on a pull, never on a timer. An
 * item is sent on its Add, under an id made here, so one sent twice is kept
 * once; the server's answer is the job's list as it now stands, shown at once.
 * Each is one request to this app's own API: nothing reaches Jobber or a
 * billed provider, and no truck's stock is touched. Nothing is held for later:
 * with no signal the screen keeps what was typed and says so.
 */
export function useOtherMaterials(inspectionId: string) {
  const client = useQueryClient();
  const key = otherMaterialsKey(inspectionId);
  const took = (answer: OtherMaterials) => client.setQueryData(key, answer);
  const query = useQuery({
    queryKey: key,
    queryFn: () => repositories.visitWork.otherMaterials(inspectionId),
    enabled: Boolean(inspectionId),
    staleTime: 60_000,
  });
  const add = useMutation({
    mutationFn: ({ materialId, input }: { materialId: string; input: OtherMaterialInput }) =>
      repositories.visitWork.addOtherMaterial(inspectionId, materialId, input),
    onSuccess: took,
  });
  const remove = useMutation({
    mutationFn: (materialId: string) => repositories.visitWork.removeOtherMaterial(inspectionId, materialId),
    onSuccess: took,
  });
  return { items: query.data?.items ?? [], failed: query.isError, refetch: query.refetch, add, remove };
}
