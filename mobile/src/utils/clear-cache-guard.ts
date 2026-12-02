import type { PhotoUploadStatus, UploadStatus } from '../domain/models';

/**
 * What Clear Local Cache would throw away that TexasRenters does not have yet.
 *
 * It deletes every recording and photograph on the phone. It was held back by
 * unsent videos alone, and the photographs went with the rest -- an occupied
 * visit's thirty, or a move-in's room photos, still waiting for a signal
 * (2026-12-02). A photograph is unsent until the server has it: waiting,
 * sending, or failed and kept.
 */
export function unsentLocalEvidence(input: {
  uploads: readonly { status: UploadStatus }[];
  /** Absent on one never tried yet, which is as unsent as it gets. */
  snapshots: readonly { uploadStatus?: PhotoUploadStatus }[];
  /** Takes filmed and not submitted, not yet in the queue at all; see `unsent-takes`. */
  waitingTakes?: readonly unknown[];
}): { videos: number; photos: number } {
  return {
    videos:
      input.uploads.filter((item) => item.status !== 'COMPLETED').length + (input.waitingTakes?.length ?? 0),
    photos: input.snapshots.filter((snapshot) => snapshot.uploadStatus !== 'UPLOADED').length,
  };
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Why Clear Local Cache will not go yet, or null when nothing unsent would be lost. */
export function clearCacheBlockedMessage(unsent: { videos: number; photos: number }): string | null {
  const parts = [
    unsent.videos ? counted(unsent.videos, 'video') : null,
    unsent.photos ? counted(unsent.photos, 'photo') : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  const one = unsent.videos + unsent.photos === 1;
  return `${parts.join(' and ')} on this phone ${one ? 'has' : 'have'} not reached TexasRenters yet. Clearing now would delete ${one ? 'it' : 'them'}. Let ${one ? 'it' : 'them'} finish sending first.`;
}
