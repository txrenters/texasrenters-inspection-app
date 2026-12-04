import { createSign } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { videoStorageState, type VideoStorageUsage } from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';

/**
 * Everything that talks to Cloudflare Stream, and the only place that holds its
 * credentials.
 *
 * Isolated behind one class for two reasons. It is the seam the tests mock —
 * nothing else in the codebase should need a live Cloudflare account to run —
 * and it keeps the API token in a single file, so "does this leak?" is a
 * question with one place to look rather than a search across the backend.
 *
 * Bytes never pass through here. This service asks Cloudflare for a one-time
 * upload URL and hands it to the device; the video itself goes device → Stream.
 */

const API_ROOT = 'https://api.cloudflare.com/client/v4';

/** Cloudflare returns the video id in this response header on a tus create. */
const STREAM_UID_HEADER = 'stream-media-id';

/**
 * How long to wait for Cloudflare to render a downloadable MP4.
 *
 * Only transcription needs one, and it runs in the background, so a couple of
 * minutes of patience costs nothing a technician can see — and is the
 * difference between a transcript existing and not.
 */
const DOWNLOAD_READY_TIMEOUT_MS = 3 * 60_000;

/** Long enough for the backend to pull a walkthrough once, and no longer. */
const DOWNLOAD_TOKEN_TTL_SECONDS = 30 * 60;

/**
 * How long a reviewer's "Download" link stays valid.
 *
 * The browser follows it the moment it arrives, and Cloudflare checks the
 * token only on that first request before redirecting to the file, so a large
 * download is not cut off when the token lapses. Anything longer is only a
 * longer life for a link that may end up pasted somewhere.
 */
const SAVE_LINK_TTL_SECONDS = 5 * 60;

/** Cloudflare's rule for `?filename=`: these characters, at most 120, `.mp4` added by Cloudflare. */
const MAX_SAVE_FILE_NAME_LENGTH = 120;

/**
 * How old a storage reading the console is shown, at most.
 *
 * The console asks on every page it opens, from every office desk; Cloudflare
 * is asked at most this often however many ask here. The reading is free at
 * Cloudflare, and still not worth asking for per page.
 */
const STORAGE_USAGE_MAX_AGE_MS = 15 * 60_000;

/**
 * How old a reading may be to explain a refused upload.
 *
 * A refusal is read against a fresh look, because a reading from before the
 * plan filled would say there is room. A minute at most: a phone asks again
 * every minute for each video it holds, and a whole fleet of them refused at
 * once is still one look a minute.
 */
const REFUSAL_USAGE_MAX_AGE_MS = 60_000;

/**
 * How long an empty upload placeholder is kept before it is let go: three hours.
 *
 * Every upload link Cloudflare makes reserves storage the moment it is made,
 * and holds it until the video arrives or the link lapses -- a day later. On
 * 2026-12-03 a phone's queue stopped with ten room videos unsent; End job had
 * opened their links, so ten empty placeholders held 30 minutes each, 300 of
 * the plan's 1,000, until the plan filled the next morning on 703 minutes of
 * real video and every technician's videos were refused.
 *
 * Three hours is well past any link a phone still uses. A phone starts or
 * resumes an upload only on a link under 55 minutes old (the server says it
 * lapses then), so a placeholder this old is filled only by a transfer that
 * began in its first hour and has been running ever since. Even that loses
 * nothing: Cloudflare answers its next chunk 404, the phone asks again, and the
 * server makes a new link for the same recording (`renewSession`). The video is
 * on the phone until Cloudflare has it.
 */
export const NEVER_ARRIVED_AFTER_MS = 3 * 60 * 60_000;

/** Placeholders let go in one run, at most; an hourly run catches up on more. */
export const PLACEHOLDERS_RELEASED_PER_RUN = 50;

/** An empty upload placeholder let go, as the log names it. */
export interface StreamPlaceholder {
  streamUid: string;
  createdAt: string;
  /** Storage Cloudflare was holding for it. */
  reservedMinutes: number;
  inspectionId: string;
  areaId: string | null;
  name: string | null;
}

/** A video as Cloudflare's list reports it; only what the placeholder rule reads. */
export interface CloudflareListedVideo {
  uid?: string;
  created?: string;
  status?: { state?: string };
  duration?: number | null;
  readyToStream?: boolean;
  maxDurationSeconds?: number | null;
  meta?: Record<string, unknown> | null;
}

/**
 * The placeholder in a listed video, or null if it must be kept.
 *
 * Every condition is required, and each is checked here on what Cloudflare
 * said, never taken from the list's own filter: room videos are move-in
 * evidence and are never deleted to make room. Only an upload still waiting
 * for its first video (`pendingupload`, no duration, not playable), made by
 * this app for an inspection, and older than `NEVER_ARRIVED_AFTER_MS`.
 */
export function neverArrivedPlaceholder(video: CloudflareListedVideo, now: number): StreamPlaceholder | null {
  if (!video.uid) return null;
  if (video.status?.state !== 'pendingupload') return null;
  if (video.readyToStream) return null;
  if (typeof video.duration === 'number' && video.duration > 0) return null;
  const inspectionId = typeof video.meta?.inspectionid === 'string' ? video.meta.inspectionid : '';
  if (!inspectionId) return null;
  const created = Date.parse(video.created ?? '');
  if (!Number.isFinite(created) || now - created < NEVER_ARRIVED_AFTER_MS) return null;
  return {
    streamUid: video.uid,
    createdAt: new Date(created).toISOString(),
    reservedMinutes: Math.max(0, Number(video.maxDurationSeconds) || 0) / 60,
    inspectionId,
    areaId: typeof video.meta?.areaid === 'string' ? video.meta.areaid : null,
    name: typeof video.meta?.name === 'string' ? video.meta.name : null,
  };
}

/** Cloudflare's answers when an upload link would take the account past its plan. */
const STORAGE_REFUSAL_STATUSES = new Set([413, 429]);

/** What a refusal says when it is about room, in Cloudflare's own words. */
const STORAGE_REFUSAL_WORDS = /storage|capacity|quota/i;

/**
 * What the phone shows under a video that cannot be sent for lack of room.
 *
 * Says that nothing is lost, because nothing is: the phone keeps the video and
 * asks again every minute (any 5xx is worth asking again), so it goes the
 * moment storage is added, with nobody touching the phone.
 */
export const STREAM_STORAGE_FULL_MESSAGE =
  'Video storage is full. The video is kept on this phone and sends by itself once the office adds storage.';

/** One look at a video's MP4, for a person waiting on it rather than a background job. */
export type StreamSaveLink =
  | { status: 'ready'; url: string; expiresAt: string }
  | { status: 'preparing'; percentComplete: number | null }
  | { status: 'failed' };

export interface StreamDirectUpload {
  streamUid: string;
  uploadUrl: string;
  expiresAt: string;
}

export interface StreamVideoState {
  streamUid: string;
  /** Cloudflare's own vocabulary: pendingupload | downloading | queued | inprogress | ready | error */
  state: string;
  durationSeconds: number | null;
  widthPx: number | null;
  heightPx: number | null;
  thumbnailUrl: string | null;
  errorReasonText: string | null;
}

/**
 * Readiness of the video pipeline, for the administrator's provider panel.
 *
 * Exported as a plain function rather than a method so the panel can report it
 * without AdminModule taking a dependency on MediaModule — and, more to the
 * point, so there is one place that knows which variables Stream needs. The
 * panel previously kept its own idea of that and got it wrong in both
 * directions: it once warned that video upload was broken while uploads worked,
 * and the row was then deleted on the belief that nothing called Stream at all.
 * Stream is the video path.
 *
 * Three stages fail independently, which is why this reports which one:
 *
 *   - account id + API token   → the device can be given an upload URL
 *   - webhook secret           → a finished upload is ever marked ready
 *   - customer code + signing  → a ready video can be played
 *
 * Missing the last two looks like "uploads work but nothing ever plays", which
 * is a much harder thing to diagnose from the outside than a failed upload.
 */
export function cloudflareStreamReadiness() {
  const missing = (
    [
      ['CLOUDFLARE_ACCOUNT_ID', 'upload'],
      ['CLOUDFLARE_STREAM_API_TOKEN', 'upload'],
      ['CLOUDFLARE_STREAM_WEBHOOK_SECRET', 'completion'],
      ['CLOUDFLARE_STREAM_CUSTOMER_CODE', 'playback'],
      ['CLOUDFLARE_STREAM_SIGNING_KEY_ID', 'playback'],
      ['CLOUDFLARE_STREAM_SIGNING_KEY_PEM', 'playback'],
    ] as const
  ).filter(([name]) => !process.env[name]?.trim());

  const stages = new Set(missing.map(([, stage]) => stage));
  if (stages.has('upload'))
    return {
      provider: 'Cloudflare Stream',
      status: 'NOT_CONFIGURED' as const,
      detail: 'Room video upload will fail until the account id and API token are set.',
    };
  if (stages.size > 0)
    return {
      provider: 'Cloudflare Stream',
      status: 'DEGRADED' as const,
      // Named, because "degraded" on its own sends someone to the wrong half of
      // the pipeline: uploads are fine, and it is everything after them that
      // is not.
      detail: `Uploads work. ${
        stages.has('completion') ? 'Video never leaves processing' : 'Playback URLs cannot be signed'
      } — missing ${missing.map(([name]) => name).join(', ')}.`,
    };
  return {
    provider: 'Cloudflare Stream',
    status: 'READY' as const,
    detail: 'Signed playback, direct upload, and completion webhook all configured.',
  };
}

@Injectable()
export class CloudflareStreamService {
  private readonly logger = new Logger(CloudflareStreamService.name);
  /** The last storage reading, and when it was taken (epoch ms). */
  private storageReading: { usage: VideoStorageUsage; at: number } | null = null;
  /** One look at Cloudflare at a time; whoever asks meanwhile waits on it. */
  private storageLook: Promise<VideoStorageUsage | null> | null = null;

  /**
   * Whether Stream is usable at all.
   *
   * Checked rather than assumed so the backend still boots, and every other
   * feature still works, on a machine with no Cloudflare credentials. Callers
   * turn a false here into a clear 503 instead of a stack trace about undefined.
   */
  get configured() {
    return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_STREAM_API_TOKEN);
  }

  get signingConfigured() {
    return Boolean(
      process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID && process.env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM,
    );
  }

  get customerCode() {
    return process.env.CLOUDFLARE_STREAM_CUSTOMER_CODE ?? null;
  }

  /**
   * Reserve a one-time tus upload URL the device can send bytes to.
   *
   * `maxDurationSeconds` is a hard cap Cloudflare enforces on its side, so a
   * client that lies about duration in the session request still cannot store an
   * unbounded video. `requireSignedURLs` makes the result unplayable without a
   * token minted by this backend.
   */
  async createDirectUpload(input: {
    uploadLengthBytes: number;
    maxDurationSeconds: number;
    metadata: Record<string, string>;
  }): Promise<StreamDirectUpload> {
    this.assertConfigured();
    const response = await this.fetchStream(
      `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream?direct_user=true`,
      {
        method: 'POST',
        headers: {
          'Tus-Resumable': '1.0.0',
          'Upload-Length': String(input.uploadLengthBytes),
          // Cloudflare reads its own settings out of this header, alongside our
          // correlation ids. Values are base64 per the tus spec.
          'Upload-Metadata': encodeUploadMetadata({
            requiresignedurls: '',
            maxdurationseconds: String(input.maxDurationSeconds),
            ...input.metadata,
          }),
        },
      },
      [...STORAGE_REFUSAL_STATUSES],
    );
    if (STORAGE_REFUSAL_STATUSES.has(response.status)) await this.refusedUpload(response, input);
    // Room again, so a reading that said full is not shown for a quarter of an
    // hour after storage was added.
    if (this.storageReading?.usage.state === 'FULL') this.storageReading = null;

    const uploadUrl = response.headers.get('location');
    // The documented identifier, taken from the header Cloudflare provides
    // rather than scraped out of the upload URL — that URL's shape is not a
    // contract and parsing it would break silently the day it changes.
    const streamUid = response.headers.get(STREAM_UID_HEADER);
    if (!uploadUrl || !streamUid)
      throw new ApplicationError(
        502,
        'STREAM_UPLOAD_SESSION_FAILED',
        'Cloudflare Stream did not return an upload location.',
      );

    return {
      streamUid,
      uploadUrl,
      // Cloudflare expires a direct upload URL after 60 minutes. Reported to the
      // client so the queue can ask for a replacement rather than discovering it
      // by failing a chunk.
      expiresAt: new Date(Date.now() + 55 * 60_000).toISOString(),
    };
  }

  /**
   * Permanently remove a video from Stream.
   *
   * Reached by inspection deletion, and for uploads that never got their video:
   * a lapsed link a phone asks again for (`renewSession`) and an empty
   * placeholder let go (`releaseNeverArrivedUploads`). Never for a room video
   * to make room. Cloudflare bills for stored minutes, so dropping the database
   * row without this leaves the footage paid for and unreachable — an orphan
   * nothing in the product can ever surface again.
   *
   * A 404 counts as success: the caller's goal is "this video is gone", and a
   * video Cloudflare has already lost satisfies that. Treating it as a failure
   * would make a retried delete fail forever.
   */
  async deleteVideo(streamUid: string): Promise<void> {
    this.assertConfigured();
    await this.fetchStream(
      `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream/${encodeURIComponent(streamUid)}`,
      { method: 'DELETE' },
      [404],
    );
  }

  /**
   * Let go of upload placeholders that never got their video, so the storage
   * Cloudflare holds for them is free again (`NEVER_ARRIVED_AFTER_MS`).
   *
   * One list request for the oldest-but-recent pending uploads, then one delete
   * per placeholder, at most `PLACEHOLDERS_RELEASED_PER_RUN`. Neither is billed
   * by Cloudflare, and it runs hourly. Only what `neverArrivedPlaceholder` names
   * is deleted, whatever the list returned. The recording's row is left as it
   * is: a phone that still holds the video asks again, Cloudflare no longer
   * has the old link, and the server makes a new one (`renewSession`).
   */
  async releaseNeverArrivedUploads(now = Date.now()) {
    if (!this.configured) return { listed: 0, released: [] as StreamPlaceholder[], failed: 0 };
    const query = new URLSearchParams({
      status: 'pendingupload',
      // Cloudflare's `end`: created before this.
      end: new Date(now - NEVER_ARRIVED_AFTER_MS).toISOString(),
      limit: String(PLACEHOLDERS_RELEASED_PER_RUN),
    });
    const response = await this.fetchStream(
      `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream?${query.toString()}`,
      { method: 'GET' },
    );
    const body = (await response.json()) as { result?: CloudflareListedVideo[] };
    const listed = Array.isArray(body.result) ? body.result : [];
    const placeholders = listed
      .map((video) => neverArrivedPlaceholder(video, now))
      .filter((placeholder): placeholder is StreamPlaceholder => placeholder !== null)
      .slice(0, PLACEHOLDERS_RELEASED_PER_RUN);

    const released: StreamPlaceholder[] = [];
    let failed = 0;
    for (const placeholder of placeholders) {
      try {
        await this.deleteVideo(placeholder.streamUid);
        released.push(placeholder);
        this.logger.log({ event: 'stream_placeholder_released', ...placeholder });
      } catch {
        // `fetchStream` has logged why; the next run tries it again.
        failed += 1;
      }
    }
    // Room again, so the console's reading is a new look rather than a quarter
    // of an hour of the old one.
    if (released.length) this.storageReading = null;
    return { listed: listed.length, released, failed };
  }

  /**
   * The provider's current view of a video.
   *
   * Used by the reconciliation path when a webhook never arrives, so a video is
   * never stuck "processing" forever because one HTTP callback was lost.
   */
  async getVideo(streamUid: string): Promise<StreamVideoState | null> {
    this.assertConfigured();
    const response = await this.fetchStream(
      `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream/${encodeURIComponent(streamUid)}`,
      { method: 'GET' },
      // A deleted or unknown video is a normal answer here, not a fault.
      [404],
    );
    if (response.status === 404) return null;
    const body = (await response.json()) as { result?: CloudflareVideo };
    return body.result ? normalizeVideo(body.result) : null;
  }

  /**
   * An MP4 URL for a Stream video, creating it if Cloudflare has not yet.
   *
   * Stream serves HLS for playback, which speech APIs do not reliably accept.
   * Cloudflare will render a downloadable MP4 on request, and that URL is what
   * gets handed to the transcription provider so it fetches the audio itself —
   * the alternative is pulling hundreds of megabytes of video through this
   * backend purely to forward it somewhere else.
   *
   * Returns null while the render is still in progress. The caller retries
   * rather than blocking: a first request on a long recording can take minutes,
   * and holding a request open for it would tie up a worker for no gain.
   */
  async ensureDownloadUrl(streamUid: string): Promise<string | null> {
    this.assertConfigured();

    /**
     * Cloudflare renders the downloadable MP4 asynchronously, so this waits.
     *
     * It used to POST once and return null unless the render happened to be
     * finished already — which, immediately after an encode, it never is. The
     * caller reads null as "still preparing" and fails the whole job, so
     * transcription failed on every recording with a message that sounded like
     * a temporary condition and was in fact permanent.
     *
     * POST is idempotent here: asking again for a download that already exists
     * returns it rather than starting a second render, so the poll re-POSTs
     * rather than needing a separate status endpoint.
     */
    const deadline = Date.now() + DOWNLOAD_READY_TIMEOUT_MS;
    for (let attempt = 0; ; attempt += 1) {
      const download = await this.requestDownload(streamUid);
      if (download?.url && download.status === 'ready') return this.signDownloadUrl(download.url, streamUid);
      if (download?.status === 'error') {
        this.logger.warn({ event: 'stream_download_render_failed', streamUid });
        return null;
      }
      if (Date.now() >= deadline) {
        this.logger.warn({
          event: 'stream_download_timeout',
          streamUid,
          percentComplete: download?.percentComplete ?? null,
        });
        return null;
      }
      // Backs off to 5s. A short walkthrough renders in seconds; a long one
      // should not be polled thirty times a second while it does.
      await new Promise((resolve) => setTimeout(resolve, Math.min(1_000 * 2 ** attempt, 5_000)));
    }
  }

  /**
   * A link that saves one recording as an MP4 file, for a reviewer who asked.
   *
   * Asks once and answers at once, unlike `ensureDownloadUrl`: a person is
   * waiting, so a render still in progress is reported with its percentage and
   * the console asks again, rather than holding a request open for minutes.
   * Most recordings already have their MP4, since transcription rendered it.
   *
   * `filename` is what makes this a saved file rather than a tab playing the
   * video. The console and Cloudflare are different origins, so the browser
   * ignores an `<a download>` attribute; with `filename` set, Cloudflare answers
   * `Content-Disposition: attachment` under that name (checked against the live
   * account on 2026-10-28, as was the 403 a token without `downloadable` gets).
   */
  async saveLink(streamUid: string, fileName: string): Promise<StreamSaveLink> {
    this.assertConfigured();
    const download = await this.requestDownload(streamUid);
    if (download?.status === 'error') {
      this.logger.warn({ event: 'stream_download_render_failed', streamUid });
      return { status: 'failed' };
    }
    if (!download?.url || download.status !== 'ready')
      return { status: 'preparing', percentComplete: download?.percentComplete ?? null };

    const url = new URL(this.signDownloadUrl(download.url, streamUid, SAVE_LINK_TTL_SECONDS));
    url.searchParams.set('filename', saveFileName(fileName));
    return {
      status: 'ready',
      url: url.toString(),
      expiresAt: new Date(Date.now() + SAVE_LINK_TTL_SECONDS * 1000).toISOString(),
    };
  }

  /** Cloudflare's view of a video's MP4, asking for one if there is none (POST is idempotent). */
  private async requestDownload(streamUid: string) {
    const response = await this.fetchStream(
      `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream/${encodeURIComponent(streamUid)}/downloads`,
      { method: 'POST' },
      [409],
    );
    const body = (await response.json().catch(() => null)) as {
      result?: { default?: { status?: string; url?: string; percentComplete?: number } };
    } | null;
    return body?.result?.default ?? null;
  }

  /**
   * Swap the uid in a download URL for a signed token.
   *
   * Videos are created with `requireSignedURLs`, so every URL under
   * `customer-<code>.cloudflarestream.com` needs a token in the path where the
   * uid would otherwise be — the download URL Cloudflare's API hands back is
   * the unsigned form, and fetching it verbatim returns 401. That was the last
   * thing standing between a recording and its transcript.
   *
   * Left untouched when signing is not configured: an account without signed
   * URLs serves the plain form, and rewriting it would break it.
   */
  private signDownloadUrl(url: string, streamUid: string, ttlSeconds = DOWNLOAD_TOKEN_TTL_SECONDS) {
    if (!this.signingConfigured) return url;
    const { token } = this.signPlaybackToken(streamUid, ttlSeconds, {
      downloadable: true,
    });
    return url.replace(`/${streamUid}/`, `/${token}/`);
  }

  /**
   * A short-lived signed playback token.
   *
   * Signed locally with the account's RSA key rather than by asking Cloudflare
   * for a token per request: it costs no round trip on a page that may show many
   * videos, and the key never leaves this process. The token is returned to the
   * client and never stored — a persisted one would outlive its own expiry and
   * become a permanent grant sitting in the database.
   */
  signPlaybackToken(
    streamUid: string,
    ttlSeconds: number,
    options: { downloadable?: boolean } = {},
  ): { token: string; expiresAt: string } {
    if (!this.signingConfigured)
      throw new ApplicationError(
        503,
        'STREAM_SIGNING_NOT_CONFIGURED',
        'Signed playback is not configured for this environment.',
      );
    const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
    const header = { alg: 'RS256', kid: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID };
    const payload = {
      sub: streamUid,
      kid: header.kid,
      exp: expiry,
      accessRules: [],
      /**
       * Only a token that says so may fetch `/downloads/default.mp4`.
       *
       * Cloudflare accepts a plain playback token on that path and then answers
       * 403 — valid signature, insufficient grant — which reads like a broken
       * key rather than a missing claim. Off by default so the tokens handed to
       * players stay playback-only: a viewer should not be able to pull the
       * original file out of a URL meant for streaming.
       */
      ...(options.downloadable ? { downloadable: true } : {}),
    };

    const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
    const signature = createSign('RSA-SHA256')
      .update(signingInput)
      .sign(decodeSigningKey(process.env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM!));

    return {
      token: `${signingInput}.${signature.toString('base64url')}`,
      expiresAt: new Date(expiry * 1000).toISOString(),
    };
  }

  /**
   * Stream storage as Cloudflare reports it, at most `maxAgeMs` old.
   *
   * Null where Stream is not configured, or Cloudflare did not answer: the
   * console then shows nothing rather than a guess. Not billed by Cloudflare,
   * and still asked at most once per `maxAgeMs`, one look at a time.
   */
  async storageUsage(maxAgeMs = STORAGE_USAGE_MAX_AGE_MS): Promise<VideoStorageUsage | null> {
    if (!this.configured) return null;
    if (this.storageReading && Date.now() - this.storageReading.at <= maxAgeMs)
      return this.storageReading.usage;
    this.storageLook ??= this.readStorageUsage().finally(() => {
      this.storageLook = null;
    });
    return this.storageLook;
  }

  private async readStorageUsage(): Promise<VideoStorageUsage | null> {
    try {
      const response = await this.fetchStream(
        `/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/stream/storage-usage`,
        { method: 'GET' },
      );
      const body = (await response.json()) as {
        result?: {
          totalStorageMinutes?: number;
          totalStorageMinutesLimit?: number | null;
          videoCount?: number;
        };
      };
      const minutesStored = Number(body.result?.totalStorageMinutes);
      if (!Number.isFinite(minutesStored)) return null;
      const limit = Number(body.result?.totalStorageMinutesLimit);
      const minutesLimit = Number.isFinite(limit) && limit > 0 ? limit : null;
      const usage: VideoStorageUsage = {
        minutesStored,
        minutesLimit,
        videoCount: Number(body.result?.videoCount) || 0,
        state: videoStorageState(minutesStored, minutesLimit),
        checkedAt: new Date().toISOString(),
      };
      this.storageReading = { usage, at: Date.now() };
      return usage;
    } catch (error) {
      this.logger.warn({
        event: 'stream_storage_usage_unread',
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * An upload link Cloudflare would not make, named for what it is.
   *
   * Over its plan, Cloudflare refuses the link (413 or 429) and every room
   * video with it. That reached the phone as "Cloudflare Stream rejected the
   * request." on 2026-12-04, for two hours before anyone knew the plan was
   * full. A refusal Cloudflare words as one about storage, or one made while
   * the plan has no room for another take, is STREAM_STORAGE_FULL: a 507,
   * which the phone asks again after, as it did the 502, now with words that
   * say what is wrong and that the video is safe. Anything else stays the
   * plain refusal it was.
   */
  private async refusedUpload(
    response: Response,
    input: { uploadLengthBytes: number; maxDurationSeconds: number },
  ): Promise<never> {
    const detail = (await response.text().catch(() => '')).slice(0, 500);
    const usage = await this.storageUsage(REFUSAL_USAGE_MAX_AGE_MS);
    const full = usage?.state === 'FULL' || STORAGE_REFUSAL_WORDS.test(detail);
    this.logger.error({
      event: full ? 'stream_storage_full' : 'stream_request_rejected',
      path: 'stream?direct_user=true',
      status: response.status,
      detail,
      maxDurationSeconds: input.maxDurationSeconds,
      minutesStored: usage?.minutesStored ?? null,
      minutesLimit: usage?.minutesLimit ?? null,
    });
    if (full) throw new ApplicationError(507, 'STREAM_STORAGE_FULL', STREAM_STORAGE_FULL_MESSAGE);
    throw new ApplicationError(502, 'STREAM_REQUEST_FAILED', 'Cloudflare Stream rejected the request.');
  }

  private assertConfigured() {
    if (!this.configured)
      throw new ApplicationError(
        503,
        'STREAM_NOT_CONFIGURED',
        'Video upload is not configured for this environment.',
      );
  }

  private async fetchStream(path: string, init: RequestInit, tolerate: number[] = []) {
    let response: Response;
    try {
      response = await fetch(`${API_ROOT}${path}`, {
        ...init,
        headers: {
          ...(init.headers ?? {}),
          Authorization: `Bearer ${process.env.CLOUDFLARE_STREAM_API_TOKEN}`,
        },
      });
    } catch {
      // Never include the request headers in this: they carry the API token.
      this.logger.error({ event: 'stream_request_failed', path });
      throw new ApplicationError(
        502,
        'STREAM_UNREACHABLE',
        'Cloudflare Stream could not be reached.',
      );
    }
    if (!response.ok && !tolerate.includes(response.status)) {
      const detail = await response.text().catch(() => '');
      this.logger.error({
        event: 'stream_request_rejected',
        path,
        status: response.status,
        // Cloudflare's error body names the failing field and never echoes the
        // credential, so it is safe to log and is the only clue on a 4xx.
        detail: detail.slice(0, 500),
      });
      throw new ApplicationError(
        502,
        'STREAM_REQUEST_FAILED',
        'Cloudflare Stream rejected the request.',
      );
    }
    return response;
  }
}

interface CloudflareVideo {
  uid: string;
  status?: { state?: string; errorReasonText?: string | null };
  duration?: number | null;
  input?: { width?: number | null; height?: number | null };
  thumbnail?: string | null;
}

function normalizeVideo(video: CloudflareVideo): StreamVideoState {
  return {
    streamUid: video.uid,
    state: video.status?.state ?? 'unknown',
    // Cloudflare reports -1 for a duration it has not determined yet.
    durationSeconds:
      typeof video.duration === 'number' && video.duration >= 0 ? Math.round(video.duration) : null,
    widthPx: video.input?.width ?? null,
    heightPx: video.input?.height ?? null,
    thumbnailUrl: video.thumbnail ?? null,
    errorReasonText: video.status?.errorReasonText ?? null,
  };
}

/** tus `Upload-Metadata`: comma-separated `key base64(value)` pairs. */
function encodeUploadMetadata(values: Record<string, string>) {
  return Object.entries(values)
    .map(([key, value]) =>
      // A valueless key is legal tus and is how Cloudflare expects boolean
      // flags such as requiresignedurls.
      value === '' ? key : `${key} ${Buffer.from(value).toString('base64')}`,
    )
    .join(',');
}

/**
 * A name Cloudflare will take for `?filename=`: letters, digits, `-` and `_`.
 *
 * Anything else becomes `_`, so "318 Notional Harbor Ln" stays readable as
 * `318_Notional_Harbor_Ln` rather than losing its spaces into one word.
 */
export function saveFileName(value: string) {
  const name = value
    // "Ñandú" as "Nandu" rather than "_and_": the accent goes, the letter stays.
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, MAX_SAVE_FILE_NAME_LENGTH)
    .replace(/^[_-]+|[_-]+$/g, '');
  return name || 'recording';
}

function base64Url(value: string) {
  return Buffer.from(value).toString('base64url');
}

/**
 * Accepts the key as PEM or as base64-wrapped PEM.
 *
 * Cloudflare hands the signing key over base64-encoded, and it is also the form
 * that survives an environment variable without newline mangling — a raw PEM
 * pasted into a `.env` loses its line breaks and fails to parse with an error
 * that says nothing useful.
 */
function decodeSigningKey(value: string) {
  if (value.includes('-----BEGIN')) return value;
  return Buffer.from(value, 'base64').toString('utf8');
}
