import { AppState, Platform } from 'react-native';

import { backgroundUploader } from './background-upload';
import { UPLOAD_LINK_EXPIRED_MESSAGE } from './stream-upload-runner';
import type { UploadPath } from './tus-upload';
import { WHOLE_FILE_MAX_BYTES } from './whole-file-upload';

/**
 * Which queued recordings may go up now, and how many at once.
 *
 * One at a time, and nothing during a take, from 2026-10-06: the chunked
 * upload read 10 MiB at a time into JavaScript and turned it into a base64
 * string there, while the next room was being filmed, and iPhones in Low Power
 * Mode froze and closed. That step is gone (chunks go by `expo/fetch`), and a
 * fresh take now goes to Cloudflare whole, through the platform's own uploader
 * (`whole-file-upload`), which reads the file from disk without JavaScript.
 *
 * So from 2026-11-14, when the office said slow uploads were holding up its
 * work:
 * - a recording sent whole may start during a take, and two may go at once.
 *   Two, so the next room's video is already in the platform's hands when the
 *   phone locks, and keeps going there;
 * - the chunked path is as it was: alone, between takes. It is the one that
 *   runs JavaScript, and it stops when the phone locks anyway.
 */

/** How many recordings may be in flight at once. */
export const MAX_UPLOADS_AT_ONCE = 2;

/**
 * How many may be handed to `background-upload` at once (2026-11-30).
 *
 * More than go at once, on purpose. That uploader still sends two at a time
 * -- iOS's session two per host, a lock on Android -- and the rest wait in the
 * platform's own queue, where they keep going once the app is put away. Apple
 * asks for exactly this: hand a background session many uploads together,
 * since one started while the app is in the background waits on the system's
 * discretion. So the rooms filmed before the phone goes into a pocket are with
 * iOS, rather than two of them.
 *
 * Four, not every one. Each holds an upload link from the moment it is handed
 * over, and a link lasts about 55 minutes; one that lapses in the queue is
 * renewed by the next pass, so too many costs a wasted link, not a lost video.
 * Each also reserves its 30 minutes (`MAX_DURATION_SECONDS` on the server) of
 * the Stream account's storage until it arrives. That is not billed, but it
 * counts against the account's capacity, so it is kept bounded per phone.
 */
export const MAX_HANDED_OVER_AT_ONCE = 4;

/** How many recordings this binary's uploader may hold at once. */
export function uploadsAtOnce(background = backgroundUploader() !== undefined) {
  return background ? MAX_HANDED_OVER_AT_ONCE : MAX_UPLOADS_AT_ONCE;
}

export interface UploadPlan {
  /** The way it is expected to go; Cloudflare's own offset decides for certain once it starts. */
  path: UploadPath;
  /** Nothing else is sent beside it. */
  alone: boolean;
}

/**
 * How a queued recording is expected to go up.
 *
 * Whole when it is fresh and fits one request, on a phone with the uploader
 * (never the web build). A recording Cloudflare already has part of is resumed
 * in chunks, and so is one too large for one request: takes from before the
 * 195 MiB cap (`MAX_RECORDING_BYTES`).
 *
 * Alone in chunks, as always. And alone once its upload link lapsed before it
 * arrived: a link lasts about 55 minutes from the moment the upload starts, and
 * two transfers side by side each get half the signal. A long take on a weak
 * signal is let have all of it the second time.
 */
export function uploadPlan(
  item: { sizeBytes: number; uploadedBytes?: number; lastError?: string },
  nativeUploader: boolean,
): UploadPlan {
  const fresh = !(item.uploadedBytes && item.uploadedBytes > 0);
  const fits = item.sizeBytes > 0 && item.sizeBytes <= WHOLE_FILE_MAX_BYTES;
  const path: UploadPath = nativeUploader && fresh && fits ? 'whole-file' : 'chunks';
  return { path, alone: path === 'chunks' || item.lastError === UPLOAD_LINK_EXPIRED_MESSAGE };
}

export interface UploadConditions {
  /** A room is being filmed; see `capture-activity`. */
  filming: boolean;
  /** The platform starts a background transfer now, not when it sees fit; see `platformStartsTransfersNow`. */
  handOverNow: boolean;
}

/**
 * Whether a transfer handed to the platform now starts now.
 *
 * iOS treats a background transfer created while the app is in the background
 * as discretionary, and may hold it for Wi-Fi or a charger -- with its upload
 * link running out, and the queue waiting on it. The app runs in the
 * background all shift (location), so the queue does tick there. Android's
 * uploader has no such rule.
 */
export function platformStartsTransfersNow(): boolean {
  return Platform.OS !== 'ios' || AppState.currentState !== 'background';
}

/**
 * How long a recording may hold its place without moving a byte before it
 * stops keeping the others waiting (2026-12-04).
 *
 * A place was given back only when the upload holding it ended, however long
 * that took, so one that never ended held it for good -- and four of them, or
 * one sent alone, stopped every other recording on the phone. On 2026-12-03 a
 * move-in's last ten rooms were filmed and submitted, and not one of them was
 * even started. Past this, the recording keeps its place, so it is never sent
 * twice at once, but the others go beside it, and it is reported once.
 *
 * Longer than `STALLED_AFTER_MS`, which ends a transfer that sends nothing
 * with the app on screen: this is for whatever else might never answer.
 */
export const SLOT_STALLED_AFTER_MS = 10 * 60_000;

export interface UploadSlotsOptions {
  now?: () => number;
  stalledAfterMs?: number;
  /** Whether the app is on screen: only that time counts towards `SLOT_STALLED_AFTER_MS`. */
  watching?: () => boolean;
  /** Called with a listener for the app coming back on screen; returns nothing to keep. */
  onForeground?: (listener: () => void) => void;
}

/** The recordings in flight. Module state, like the lock it replaces: one queue per app. */
export function createUploadSlots(
  limit = uploadsAtOnce(),
  {
    now = Date.now,
    stalledAfterMs = SLOT_STALLED_AFTER_MS,
    watching = () => AppState.currentState === 'active',
    onForeground = (listener) => {
      AppState.addEventListener('change', (state) => state === 'active' && listener());
    },
  }: UploadSlotsOptions = {},
) {
  /** Recording id → whether it goes alone, when it last moved, and whether it was reported stalled. */
  const held = new Map<string, { alone: boolean; movedAt: number; reported: boolean }>();
  /**
   * Time off screen is not time stalled: the platform sends behind the lock
   * screen as it can, and JavaScript may not be awake to hear it. The clock
   * starts again when the technician is back.
   */
  const restartClocks = () => {
    for (const slot of held.values()) slot.movedAt = now();
  };
  onForeground(restartClocks);
  const moving = (slot: { movedAt: number }) => {
    if (!watching()) slot.movedAt = now();
    return now() - slot.movedAt < stalledAfterMs;
  };
  /** The places still taken: a recording that has not moved for too long keeps its own, and no other. */
  const going = () => [...held.values()].filter(moving);
  const onlyOne = (id: string) => [...held].every(([other, slot]) => other === id || !moving(slot));

  return {
    get size() {
      return held.size;
    },
    holds(id: string) {
      return held.has(id);
    },
    /** Whether a recording with this plan may start now. */
    mayStart(plan: UploadPlan, { filming, handOverNow }: UploadConditions): boolean {
      const taken = going();
      if (taken.length >= limit || taken.some((slot) => slot.alone)) return false;
      if (plan.alone && taken.length > 0) return false;
      return plan.path === 'whole-file' ? handOverNow : !filming;
    },
    /** Claimed before anything is awaited, so two ticks never take the same recording. */
    start(id: string, plan: UploadPlan) {
      held.set(id, { alone: plan.alone, movedAt: now(), reported: false });
    },
    /** The recording moved: a session, a byte, an answer. */
    moved(id: string) {
      const slot = held.get(id);
      if (slot) slot.movedAt = now();
    },
    /**
     * Asked before every chunk: alone, and not during a take. A recording that
     * set out whole and has to finish in chunks waits here for the others.
     */
    mayChunk(id: string, filming: boolean): boolean {
      return !filming && onlyOne(id);
    },
    /** Recordings that stopped moving since last asked; each is named once. */
    newlyStalled(): string[] {
      const stalled: string[] = [];
      for (const [id, slot] of held)
        if (!slot.reported && !moving(slot)) {
          slot.reported = true;
          stalled.push(id);
        }
      return stalled;
    },
    finish(id: string) {
      held.delete(id);
    },
  };
}

export type UploadSlots = ReturnType<typeof createUploadSlots>;

/**
 * How long one pass of the upload runner may run before the next may start
 * beside it (2026-12-04). See `createDrainLock`.
 */
export const DRAIN_STALLED_AFTER_MS = 10 * 60_000;

/**
 * Lets one pass of the upload runner run at a time, as `running` did -- until
 * a pass has run for `DRAIN_STALLED_AFTER_MS`.
 *
 * A pass waits for what it sends. One that never ended kept every pass after
 * it from starting, for as long as the app stayed open: no photograph went,
 * no failed video was tried again, and nothing said so (2026-12-03, the last
 * forty minutes of a move-in). Past that time the next pass starts beside it,
 * and says how long the one before had run, once. The stuck pass still owns
 * the recordings it holds (`createUploadSlots`), so nothing is sent twice at
 * once; one that ends late changes nothing for the pass that replaced it.
 *
 * Only time on screen counts, as for the recordings' places: a pass left
 * waiting behind the lock screen is the platform sending, not a stuck queue.
 */
export function createDrainLock({
  now = Date.now,
  stalledAfterMs = DRAIN_STALLED_AFTER_MS,
  watching = () => AppState.currentState === 'active',
  onForeground = (listener) => {
    AppState.addEventListener('change', (state) => state === 'active' && listener());
  },
}: Omit<UploadSlotsOptions, 'stalledAfterMs'> & { stalledAfterMs?: number } = {}) {
  let current: { token: number; since: number } | null = null;
  let next = 0;
  onForeground(() => {
    if (current) current.since = now();
  });
  return {
    /** A pass may run: its token, and how long a pass it replaced had run, if it replaced one. */
    acquire(): { token: number; replacedAfterMs?: number } | null {
      const at = now();
      if (current && !watching()) current.since = at;
      if (current && at - current.since < stalledAfterMs) return null;
      const replacedAfterMs = current ? at - current.since : undefined;
      next += 1;
      current = { token: next, since: at };
      return replacedAfterMs === undefined ? { token: next } : { token: next, replacedAfterMs };
    },
    /** The pass is over; a pass that was replaced changes nothing. */
    release(token: number) {
      if (current?.token === token) current = null;
    },
  };
}
