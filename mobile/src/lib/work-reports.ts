import { reportError } from './error-log';

/**
 * Reports of a technician's work that did not reach the server (2026-12-02).
 *
 * On 2026-11-30 a whole move-in walk -- its start, its videos, its photographs
 * and its submission -- never reached the server, and the office's Error log
 * had nothing: the upload, photograph and queue paths never reported anything
 * at all. Each of these is the one moment a piece of work stops being sent:
 * refused, or out of attempts. They go to the device's error log, which the
 * reporter sends to the office, with the job and area they belong to.
 *
 * Only those moments. A retry is not reported: thirty photographs retrying in
 * a basement would push everything else out of a twenty-entry log.
 */

const send = (message: string, source: string, context: { inspectionId?: string | null; roomId?: string | null }) =>
  void reportError(message, {
    source,
    context: { inspectionId: context.inspectionId ?? undefined, roomId: context.roomId ?? undefined },
  }).catch(() => undefined);

/** A held write the queue let go of: the server refused it, or the phone ran out of attempts. */
export type DroppedWrite = {
  kind: string;
  inspectionId: string | null;
  roomId: string | null;
  gaveUp: boolean;
  reason: string;
  status?: number;
  code?: string;
};

/**
 * One report per job, per drain, for everything the drain let go of.
 *
 * A job Jobber closed has every held write refused at once -- its start, each
 * area's submission, thirty checklist answers -- and one report each would
 * push the rest of the log out. So they are counted by kind under the job,
 * with the first answer the server gave.
 */
export function reportDroppedWrites(drops: readonly DroppedWrite[]) {
  const groups = new Map<string, DroppedWrite[]>();
  for (const drop of drops) {
    const key = `${drop.inspectionId ?? ''}|${drop.gaveUp}`;
    groups.set(key, [...(groups.get(key) ?? []), drop]);
  }
  for (const group of groups.values()) {
    const [first] = group;
    if (!first) continue;
    const counts = new Map<string, number>();
    for (const drop of group) counts.set(drop.kind, (counts.get(drop.kind) ?? 0) + 1);
    const kinds = [...counts].map(([kind, count]) => (count > 1 ? `${kind} x${count}` : kind)).join(', ');
    const rooms = new Set(group.map((drop) => drop.roomId));
    const answer = [first.status, first.code].filter(Boolean).join(' ');
    send(
      first.gaveUp
        ? `Held writes dropped after their last attempt: ${kinds}. ${first.reason}`
        : `Held writes refused by the server${answer ? ` (${answer})` : ''}: ${kinds}. ${first.reason}`,
      'queued-write',
      { inspectionId: first.inspectionId, roomId: rooms.size === 1 ? first.roomId : null },
    );
  }
}

/** How many tries before a video still retrying counts as stuck. About six minutes of them. */
export const VIDEO_STUCK_AFTER_ATTEMPTS = 10;

/**
 * A video that turned FAILED, or -- `stuck` -- one that has retried
 * `VIDEO_STUCK_AFTER_ATTEMPTS` times. A video never gives up on its own, so
 * without the second a recording that can never be sent says nothing either.
 */
export function reportVideoProblem(
  item: { id: string; inspectionId: string; roomId: string; attemptCount?: number },
  lastError: string,
  how: 'failed' | 'stuck',
) {
  send(
    how === 'stuck'
      ? `Video upload ${item.id} still not sent after ${item.attemptCount ?? VIDEO_STUCK_AFTER_ATTEMPTS} attempts: ${lastError}`
      : `Video upload ${item.id} failed: ${lastError}`,
    'video-upload',
    item,
  );
}

/**
 * Areas whose photographs have been reported this run, by how they stopped.
 *
 * One is enough to send somebody looking. A phone that cannot send for an
 * hour -- a sign-in that will not renew -- has every photograph of a visit
 * give up one after another, and thirty reports would push everything else
 * out of a twenty-entry log, the refused Start job among them. So each area
 * is reported once, which keeps its id, until the app is next started.
 */
const photoAreasReported = new Set<string>();

/** A photograph the server refused, or one that used up its automatic attempts. */
export function reportPhotoProblem(
  snapshot: { id: string; inspectionId: string; roomId: string },
  lastError: string,
  how: { refusedWith: number } | { attempts: number },
) {
  const area = `${'refusedWith' in how ? 'refused' : 'gave-up'}|${snapshot.inspectionId}|${snapshot.roomId}`;
  if (photoAreasReported.has(area)) return;
  photoAreasReported.add(area);
  send(
    'refusedWith' in how
      ? `Photo ${snapshot.id} refused by the server (${how.refusedWith}): ${lastError}`
      : `Photo ${snapshot.id} not sent after ${how.attempts} attempts: ${lastError}`,
    'photo-upload',
    snapshot,
  );
}
