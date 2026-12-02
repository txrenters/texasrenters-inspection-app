import type { LocalMedia } from '../domain/models';

/**
 * Takes the technician filmed and did not submit, sent on their own (2026-12-02).
 *
 * A take used to become an upload only when Submit was pressed on the review
 * screen, after the confirmation was ticked. Until then a single slot on the
 * phone pointed at it, so leaving the review screen, switching to Jobber to
 * close the visit, the app being closed, or filming the next area first left
 * the video in the recordings folder with nothing to send it, while its area
 * read "Not started". On 2026-11-30 a whole move-in reached the server as
 * nothing at all. Background uploads cannot help with that: they carry what
 * has been queued, and these never were.
 *
 * Now every take keeps its own entry until it is submitted or discarded, the
 * area says it is waiting (`unsentTakes`), and the phone queues it itself:
 *
 * - when the technician leaves the app, presses End job, or opens the app
 *   again after it was closed, every waiting take of theirs goes;
 * - otherwise each goes once it is `SEND_UNSUBMITTED_AFTER_MS` old;
 * - but never the one whose review screen is open, until that screen is left
 *   (or the app is closed on it, when the next launch sends it). Android says
 *   the app went to the background when its own full-screen player or a
 *   permission prompt covers it, and an iPhone when it locks itself while the
 *   video is reviewed: none of those is the technician leaving.
 *
 * A take is sent as Submit would have sent it, except that nobody confirmed
 * it: its capture summary keeps `manualConfirmation: false` and no note. A
 * walkthrough stays the area's walkthrough unless the phone holds a later one
 * for the same area, in which case it goes as an extra clip, so nothing filmed
 * is hidden and nothing newer is displaced. Discarding still sends nothing.
 */
export const SEND_UNSUBMITTED_AFTER_MS = 15 * 60_000;
/** The label of an unsubmitted walkthrough sent as an extra clip. */
export const UNSUBMITTED_LABEL = 'Unsubmitted take';

export type UnsentReason = 'left-app' | 'launch' | 'end-job' | 'waited';

const filmedAt = (take: Pick<LocalMedia, 'recordedAt'>) => Date.parse(take.recordedAt) || 0;
const isWalkthrough = (take: Pick<LocalMedia, 'recordingType'>) =>
  (take.recordingType ?? 'PRIMARY_AREA') === 'PRIMARY_AREA';

/** This technician's waiting takes, newest first, optionally for one job or one area. */
export function waitingTakes(
  drafts: readonly LocalMedia[] | undefined,
  filter: { userId: string | null | undefined; inspectionId?: string; roomId?: string },
): LocalMedia[] {
  if (!filter.userId) return [];
  return (drafts ?? [])
    .filter(
      (take) =>
        take.ownerUserId === filter.userId &&
        (!filter.inspectionId || take.inspectionId === filter.inspectionId) &&
        (!filter.roomId || take.roomId === filter.roomId),
    )
    .sort((left, right) => filmedAt(right) - filmedAt(left));
}

/**
 * The takes to send now: all of the technician's for any reason but waiting,
 * else the old enough ones -- leaving out the one under review while the app
 * is open (`reviewing`).
 */
export function takesDue(
  drafts: readonly LocalMedia[] | undefined,
  options: {
    userId: string | null | undefined;
    now: number;
    reason: UnsentReason;
    inspectionId?: string;
    reviewing?: string | null;
  },
): LocalMedia[] {
  const appOpen = options.reason === 'left-app' || options.reason === 'waited';
  return waitingTakes(drafts, options).filter(
    (take) =>
      !(appOpen && take.id === options.reviewing) &&
      (options.reason !== 'waited' || options.now - filmedAt(take) >= SEND_UNSUBMITTED_AFTER_MS),
  );
}

/** Whether the phone holds a later walkthrough of the same area, sent or not. */
function laterWalkthrough(take: LocalMedia, others: readonly LocalMedia[]) {
  return others.some(
    (other) =>
      other.uri !== take.uri &&
      other.roomId === take.roomId &&
      isWalkthrough(other) &&
      filmedAt(other) > filmedAt(take),
  );
}

/** A walkthrough take turned into an extra clip, as it is sent when a later walkthrough exists. */
function asExtraClip(take: LocalMedia): LocalMedia {
  return {
    ...take,
    recordingType: 'ADDITIONAL_ISSUE',
    label: UNSUBMITTED_LABEL,
    category: 'OTHER',
    // As `buildRecordingDraft` does for every extra clip: no 360 judgement.
    captureSummary: undefined,
  };
}

/**
 * The record a waiting take becomes: what Submit would make of it, without the
 * technician's confirmation.
 */
export function unsubmittedMedia(
  take: LocalMedia,
  context: { drafts: readonly LocalMedia[]; media: readonly LocalMedia[]; id: string },
): LocalMedia {
  const base: LocalMedia = { ...take, id: context.id, note: '' };
  if (isWalkthrough(take))
    return laterWalkthrough(take, [...context.drafts, ...context.media])
      ? asExtraClip(base)
      : { ...base, recordingType: 'PRIMARY_AREA' };
  // An extra clip, labelled and filed as the review screen's defaults would.
  return {
    ...base,
    label: take.label?.trim() || `${take.roomName ?? 'Room'} additional evidence`,
    category: take.category ?? 'OTHER',
  };
}

/**
 * The waiting takes once `saved` is submitted: its own entry gone, and any
 * earlier walkthrough of the same area turned into an extra clip, so that when
 * it is sent it does not stand beside the one the technician chose.
 */
export function takesAfterSubmit(drafts: readonly LocalMedia[] | undefined, saved: LocalMedia): LocalMedia[] {
  return (drafts ?? [])
    .filter((take) => take.uri !== saved.uri)
    .map((take) =>
      isWalkthrough(saved) &&
      isWalkthrough(take) &&
      take.roomId === saved.roomId &&
      filmedAt(take) <= filmedAt(saved)
        ? asExtraClip(take)
        : take,
    );
}

const WHY: Record<UnsentReason, string> = {
  'left-app': 'when the technician left the app',
  launch: 'when the app was opened again',
  'end-job': 'when End job was pressed',
  waited: `${SEND_UNSUBMITTED_AFTER_MS / 60_000} minutes after filming`,
};

/** What the error log says for one job's takes sent in one go. */
export function sentMessage(sent: readonly LocalMedia[], reason: UnsentReason): string {
  const areas = [...new Set(sent.map((take) => take.roomName ?? take.roomId))].join(', ');
  const first = Math.min(...sent.map(filmedAt));
  const filmed = Number.isFinite(first) && first > 0 ? ` (filmed from ${new Date(first).toISOString()})` : '';
  return `Sent ${sent.length} video${sent.length === 1 ? '' : 's'} the technician filmed and did not submit${filmed}, ${WHY[reason]}: ${areas}`;
}
