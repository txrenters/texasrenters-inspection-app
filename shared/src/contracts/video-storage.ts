/**
 * Room videos and the Cloudflare Stream storage they are kept in.
 *
 * On 2026-12-04 Stream's 1,000-minute plan filled (1,003 / 1,000 at 14:18Z) and
 * Cloudflare refused every new room video, for every technician. The server
 * passed the refusal on as "Cloudflare Stream rejected the request.", which
 * named nobody's problem, and the office learned it from a technician's phone.
 * These are the numbers the phone, the server and the console share so that
 * cannot happen quietly again.
 */

/**
 * How long one room video may run: ten minutes a take.
 *
 * The phone's camera stops itself here (`MAX_RECORDING_SECONDS` on the phone
 * is this), and the server reserves Stream storage from it for every upload
 * (`streamReservationSeconds`). Raising it raises both, which is why it lives
 * here and not on the phone alone.
 */
export const MAX_TAKE_SECONDS = 10 * 60;

/** The longest video the server takes at all: a declared duration above this is refused. */
export const MAX_VIDEO_SECONDS = 30 * 60;

/** Headroom over a take's length, for a camera that stops a moment past its limit. */
export const STREAM_RESERVATION_MARGIN_SECONDS = 60;

/**
 * The storage Cloudflare is asked to hold for one upload, in seconds.
 *
 * Cloudflare counts an upload's `maxDurationSeconds` against the plan from the
 * moment the upload link is made until the video arrives, and refuses a video
 * that runs past it. Every upload asked for thirty minutes until 2026-12-04, so
 * the ten room videos one phone never finished sending on 2026-12-03 held five
 * hours of the plan between them, for videos of a few minutes each.
 *
 * A full take plus a minute, and never less: the duration a phone declares for
 * a take rescued after a crash is estimated from the file's size, so it can
 * come in short, and a reservation shorter than the video loses the video.
 * Above a take only for a phone that declares more -- an app from before the
 * take limit -- and never past what the server accepts.
 */
export function streamReservationSeconds(declaredSeconds: number): number {
  const declared = Number.isFinite(declaredSeconds) && declaredSeconds > 0 ? Math.ceil(declaredSeconds) : 0;
  return Math.min(
    MAX_VIDEO_SECONDS,
    Math.max(MAX_TAKE_SECONDS, declared) + STREAM_RESERVATION_MARGIN_SECONDS,
  );
}

/** From this share of the plan the console says video storage is nearly full. */
export const VIDEO_STORAGE_NEARLY_FULL_SHARE = 0.9;

export const VIDEO_STORAGE_STATES = ['OK', 'NEARLY_FULL', 'FULL'] as const;
export type VideoStorageState = (typeof VIDEO_STORAGE_STATES)[number];

/** Stream storage as Cloudflare last reported it. */
export interface VideoStorageUsage {
  minutesStored: number;
  /** The plan's minutes; null when Cloudflare reports no limit. */
  minutesLimit: number | null;
  videoCount: number;
  state: VideoStorageState;
  /** When Cloudflare was asked. */
  checkedAt: string;
}

/** `GET /admin/video-storage`. `usage` is null where Stream is not configured or did not answer. */
export interface VideoStorageResponse {
  usage: VideoStorageUsage | null;
}

/**
 * Whether there is room for room videos.
 *
 * FULL once what is left would not hold one more take's reservation -- the
 * point where Cloudflare starts refusing uploads, which comes before the
 * minutes stored reach the plan.
 */
export function videoStorageState(minutesStored: number, minutesLimit: number | null): VideoStorageState {
  if (minutesLimit === null || !(minutesLimit > 0)) return 'OK';
  const oneTakeMinutes = streamReservationSeconds(0) / 60;
  if (minutesLimit - minutesStored < oneTakeMinutes) return 'FULL';
  if (minutesStored >= minutesLimit * VIDEO_STORAGE_NEARLY_FULL_SHARE) return 'NEARLY_FULL';
  return 'OK';
}
