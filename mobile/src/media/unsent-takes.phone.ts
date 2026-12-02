import type { LocalMedia } from '../domain/models';
import { reportError } from '../lib/error-log';
import { repositories } from '../repositories';
import { useDemoStore } from '../stores/demo.store';
import { sentMessage, takesDue, unsubmittedMedia, type UnsentReason } from './unsent-takes';

const newId = () => `local-media-unsent-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

/** The take whose review screen is open, if any; see `takesDue`. */
let reviewing: string | null = null;

/** Called by the review screen while it shows `id`; returns the call that says it is gone. */
export function reviewingTake(id: string): () => void {
  reviewing = id;
  return () => {
    if (reviewing === id) reviewing = null;
  };
}

/**
 * Queues the signed-in technician's waiting takes that are due (`takesDue`),
 * each as Submit would, and says so in the error log once per job.
 *
 * Every take is listed and queued before anything is awaited, so two calls
 * close together (the app leaving as the minute's check runs) never send one
 * twice, and an iPhone suspending the app straight after still finds them
 * queued on the next launch. Needs no signal: the queue sends them when it can.
 * Returns how many it queued.
 */
export function sendUnsentTakes(options: { reason: UnsentReason; inspectionId?: string }): number {
  const state = useDemoStore.getState();
  const userId = state.selectedUserId;
  const due = takesDue(state.draftRecordings, {
    userId,
    now: Date.now(),
    reason: options.reason,
    inspectionId: options.inspectionId,
    reviewing,
  });
  if (!due.length) return 0;

  const records = due.map((take) =>
    unsubmittedMedia(take, { drafts: state.draftRecordings ?? [], media: state.media, id: newId() }),
  );
  for (const record of records) {
    // Removes the waiting entry, as Submit does.
    useDemoStore.getState().saveMedia(record);
    // Its queue entry is written before `enqueue` awaits anything.
    void repositories.uploads
      .enqueue(record)
      .catch((error: unknown) =>
        reportError(error, { source: 'unsent-take', context: { inspectionId: record.inspectionId } }),
      );
  }

  const byJob = new Map<string, LocalMedia[]>();
  for (const record of records) byJob.set(record.inspectionId, [...(byJob.get(record.inspectionId) ?? []), record]);
  for (const [inspectionId, sent] of byJob)
    void reportError(new Error(sentMessage(sent, options.reason)), { source: 'unsent-take', context: { inspectionId } });
  return records.length;
}
