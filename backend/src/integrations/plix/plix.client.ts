import { isIP } from 'node:net';

import { Injectable, Logger } from '@nestjs/common';
import type { CameraCommand, CameraPlaybackInput, CameraTranscriptLine } from '@texasrenters/shared';
import { z } from 'zod';

import { ApplicationError } from '../../common/errors';
import { PLIX_API, type PlixConfig } from './plix.config';

const TIMEOUT_MS = 15_000;
/** A day's speech is a few hundred kilobytes. */
const TRANSCRIPT_MAX_BYTES = 2_000_000;
const TRANSCRIPT_MAX_LINES = 5_000;

/** A time Plix wrote, or null for one it left out or that is not a time. */
const instant = z
  .string()
  .nullish()
  .transform((value) => {
    const at = value ? new Date(value) : null;
    return at && !Number.isNaN(at.getTime()) ? at : null;
  });
/** Plix writes some names with underscores for spaces. */
const name = z
  .string()
  .nullish()
  .transform((value) => value?.replace(/_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || null);
const flag = z
  .boolean()
  .nullish()
  .transform((value) => value ?? false);
const secureUrl = z.string().url().startsWith('https://').max(4_000);

const deviceSchema = z.object({
  deviceId: z.string().min(1).max(200),
  name,
  assignedPersonnel: z
    .array(z.object({ personnelId: z.string().min(1).max(200), name }))
    .nullish()
    .transform((people) => people ?? []),
  online: z
    .boolean()
    .nullish()
    .transform((value) => value ?? null),
  shiftActive: flag,
  isRecording: flag,
  isCharging: flag,
  batteryLevel: z
    .number()
    .nullish()
    .transform((level) => (level == null ? null : Math.max(0, Math.min(100, Math.round(level))))),
  lastSeenAt: instant,
});
export type PlixDevice = z.infer<typeof deviceSchema>;

const recordingSchema = z.object({
  id: z.string().min(1).max(300),
  deviceId: z.string().min(1).max(200),
  recordingType: z
    .string()
    .nullish()
    .transform((type) => type ?? 'unknown'),
  title: name,
  timeRecorded: instant,
  timeEnded: instant,
  durationMs: z
    .number()
    .nonnegative()
    .nullish()
    .transform((length) => length ?? null),
  assignedUserName: name,
  viewUrl: z
    .string()
    .max(2_000)
    .nullish()
    .transform((url) => plixPage(url)),
});
export type PlixRecording = z.infer<typeof recordingSchema>;

const listSchema = z.object({
  items: z.array(z.unknown()),
  nextToken: z
    .string()
    .max(4_000)
    .nullish()
    .transform((token) => token || null),
});

const linksSchema = z.object({
  videoUrl: secureUrl,
  transcriptUrl: secureUrl.nullish().transform((url) => url ?? null),
});

const liveSchema = z.object({
  sessionId: z.string().min(1).max(500),
  streamUrl: secureUrl.nullish().transform((url) => url ?? null),
  keepaliveIntervalSeconds: z
    .number()
    .nullish()
    .transform((seconds) => Math.max(10, Math.min(30, Math.round(seconds ?? 30)))),
});
export type PlixLiveSession = z.infer<typeof liveSchema>;

/** A link to a recording's page, only when it is one of Plix's own. */
function plixPage(url: string | null | undefined): string | null {
  try {
    const page = new URL(url ?? '');
    return page.protocol === 'https:' && (page.hostname === 'plix.ai' || page.hostname.endsWith('.plix.ai')) ? page.href : null;
  } catch {
    return null;
  }
}

/**
 * A refusal from Plix in the console's words. Never Plix's own text, which can
 * carry what was sent; its short code is kept for the log.
 */
export class PlixError extends ApplicationError {
  constructor(
    status: number,
    code: string,
    message: string,
    readonly plixCode: string | null = null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(status, code, message);
  }
}

/** What each of Plix's codes means here. Never 401: to the console that is its own sign-in ending. */
const REFUSALS: Record<string, [status: number, code: string, message: string]> = {
  invalid_token: [502, 'PLIX_KEY_REFUSED', 'Plix refused the key on the server. A new key has to be made in Plix.'],
  insufficient_scope: [502, 'PLIX_NOT_ALLOWED', 'The Plix key is not allowed to do this. Permissions are given to the key in Plix.'],
  access_denied: [502, 'PLIX_NOT_ALLOWED', 'The Plix key is not allowed to do this. Permissions are given to the key in Plix.'],
  not_found: [404, 'PLIX_NOT_FOUND', 'Plix no longer has this.'],
  ambiguous_device: [409, 'PLIX_AMBIGUOUS_CAMERA', 'Plix has two cameras under this one’s id. Plix has to sort that out.'],
  livestream_disabled: [409, 'PLIX_LIVE_OFF', 'Live view is not turned on for this Plix account. Plix turns it on.'],
  quota_exceeded: [409, 'PLIX_LIVE_USED_UP', 'The month’s live view in Plix is used up.'],
  session_expired: [410, 'LIVE_VIEW_OVER', 'The live view has stopped.'],
  device_command_failed: [409, 'CAMERA_DID_NOT_ANSWER', 'The camera did not answer. It may be off, or out of signal.'],
  device_unreachable: [409, 'CAMERA_DID_NOT_ANSWER', 'The camera did not answer. It may be off, or out of signal.'],
  device_rejected: [409, 'CAMERA_REFUSED', 'The camera did not take the command. It may already be doing it.'],
  remote_shift_disabled: [409, 'PLIX_SHIFTS_OFF', 'Plix has not turned on starting and ending shifts from outside for this account. Plix turns it on.'],
};
const BUSY = 'Plix is taking no more requests for now.';
/** Plix counts live view by what was really shown. After a view that showed nothing it opens no other for some minutes, on any camera. */
const NOTHING_SHOWN = ['playback_progress_required', 'playback_reporting_required'];

/**
 * Every call to Plix (2026-12-30). The key goes in a header, to Plix's own
 * address and nowhere else, and is never logged. Each answer is checked before
 * anything is made of it, and one odd camera or recording in a list is left
 * out rather than losing the rest.
 *
 * Plix allows an hour 120 reads of the cameras, 120 of the recordings and 1,000
 * live view calls. Nothing here asks again by itself: a refusal is reported,
 * with how long Plix said to wait.
 */
@Injectable()
export class PlixClient {
  private readonly logger = new Logger(PlixClient.name);

  async devices(config: PlixConfig): Promise<PlixDevice[]> {
    const list = await this.ask(config, 'GET', '/devices', listSchema);
    return this.each(list.items, deviceSchema, 'device');
  }

  async recordings(config: PlixConfig, query: { from: Date; to: Date; nextToken?: string | null }) {
    const search = new URLSearchParams({ from: query.from.toISOString(), to: query.to.toISOString(), limit: '100' });
    if (query.nextToken) search.set('nextToken', query.nextToken);
    const list = await this.ask(config, 'GET', `/recordings?${search.toString()}`, listSchema);
    return { recordings: this.each(list.items, recordingSchema, 'recording'), nextToken: list.nextToken };
  }

  /** Links to the video and what was said in it. They stop working in a quarter of an hour and are never stored. */
  recordingLinks(config: PlixConfig, recordingId: string) {
    return this.ask(config, 'POST', `/recordings/${encodeURIComponent(recordingId)}/download`, linksSchema);
  }

  startLive(config: PlixConfig, deviceId: string) {
    return this.ask(config, 'POST', '/livestream/start', liveSchema, { deviceId });
  }

  keepLive(config: PlixConfig, sessionId: string, playback: CameraPlaybackInput) {
    return this.ask(config, 'POST', '/livestream/keepalive', liveSchema, { sessionId, playback });
  }

  async stopLive(config: PlixConfig, sessionId: string, playback?: CameraPlaybackInput): Promise<void> {
    await this.ask(config, 'POST', '/livestream/stop', z.unknown(), { sessionId, ...(playback ? { playback } : {}) });
  }

  /** Plix answers once it has passed the command on; the camera has still to do it. */
  async command(config: PlixConfig, command: CameraCommand, deviceId: string): Promise<void> {
    const path = { START_SHIFT: '/shift/start', END_SHIFT: '/shift/stop', START_RECORDING: '/recording/start', STOP_RECORDING: '/recording/stop' }[command];
    await this.ask(config, 'POST', path, z.unknown(), { deviceId });
  }

  /**
   * What was said, from the file the recording's own link names. Not a call to
   * Plix's API: it carries no key, follows nowhere else, and reads no more than
   * a recording's worth.
   */
  async transcript(url: string): Promise<CameraTranscriptLine[]> {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' || isIP(hostname.replace(/^\[|\]$/g, '')) || !hostname.includes('.'))
      throw new PlixError(502, 'PLIX_UNEXPECTED_ANSWER', 'Plix’s link to what was said is not one this server opens.');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok || !response.body) throw new PlixError(502, 'PLIX_UNEXPECTED_ANSWER', 'What was said could not be read from Plix.');
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += part.byteLength;
      if (bytes > TRANSCRIPT_MAX_BYTES) throw new PlixError(502, 'PLIX_UNEXPECTED_ANSWER', 'What was said is too long to read here.');
      parts.push(part);
    }
    return transcriptLines(Buffer.concat(parts).toString('utf8'));
  }

  private each<T>(items: unknown[], schema: z.ZodType<T>, what: string): T[] {
    const read: T[] = [];
    for (const item of items) {
      const parsed = schema.safeParse(item);
      if (parsed.success) read.push(parsed.data);
      else this.logger.warn({ event: 'plix_item_left_out', what, fields: parsed.error.issues.map((issue) => issue.path.join('.')).slice(0, 5) });
    }
    return read;
  }

  private async ask<T>(config: PlixConfig, method: 'GET' | 'POST', path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${PLIX_API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        // Never carried to another address, the key with it.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      // Plix waits for the camera before it answers this one: out of time is the camera's silence, not Plix's.
      if (path === '/livestream/start' && (error as { name?: unknown } | null)?.name === 'TimeoutError') throw new PlixError(...REFUSALS.device_unreachable!);
      throw new PlixError(502, 'PLIX_UNREACHABLE', 'Plix did not answer.');
    }
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const refused = this.refusal(response, path, answer);
      // Somebody pressed a button and it did not happen: the page says it in words, this keeps what Plix called it.
      if (method === 'POST')
        this.logger.warn({
          event: 'plix_refused',
          path: path.replace(/^\/recordings\/[^/]+/, '/recordings/:id'),
          status: response.status,
          plixCode: refused.plixCode,
          retryAfterSeconds: refused.retryAfterSeconds,
        });
      throw refused;
    }
    const parsed = schema.safeParse(answer);
    if (!parsed.success) {
      this.logger.warn({ event: 'plix_unexpected_answer', path: path.split('?')[0], fields: parsed.error.issues.map((issue) => issue.path.join('.')).slice(0, 5) });
      throw new PlixError(502, 'PLIX_UNEXPECTED_ANSWER', 'Plix answered something this app does not understand.');
    }
    return parsed.data;
  }

  private refusal(response: Response, path: string, answer: unknown): PlixError {
    const said = answer && typeof answer === 'object' ? (answer as { error?: unknown; retryAfterSeconds?: unknown }) : {};
    const plixCode = typeof said.error === 'string' ? said.error.replace(/[^\w.-]/g, '').slice(0, 60) || null : null;
    const wait = Number(response.headers.get('retry-after') ?? said.retryAfterSeconds);
    const retryAfter = Number.isFinite(wait) && wait > 0 ? Math.min(Math.ceil(wait), 3_600) : null;
    if (response.status === 429)
      return new PlixError(503, 'PLIX_BUSY', `${BUSY} Try again in ${waitWords(retryAfter ?? 60)}.`, plixCode, retryAfter ?? 60);
    if (plixCode && NOTHING_SHOWN.includes(plixCode))
      return path === '/livestream/start'
        ? new PlixError(
            409,
            'PLIX_LIVE_WAIT',
            `Plix is not opening another live view yet, because an earlier one showed no picture. Try again in ${retryAfter ? waitWords(retryAfter) : 'a few minutes'}.`,
            plixCode,
            retryAfter,
          )
        : new PlixError(410, 'LIVE_VIEW_OVER', 'No picture was reaching this page, so Plix stopped the live view.', plixCode, retryAfter);
    const known = plixCode ? REFUSALS[plixCode] : undefined;
    if (known) return new PlixError(...known, plixCode, retryAfter);
    if (response.status === 401) return new PlixError(...REFUSALS.invalid_token!, plixCode);
    // Plix answers a plain 500 to a live view of a camera that is off.
    if (response.status === 500 && path === '/livestream/start') return new PlixError(...REFUSALS.device_command_failed!, plixCode);
    if (response.status === 503) return new PlixError(503, 'PLIX_BUSY', `${BUSY} Try again in ${waitWords(retryAfter ?? 60)}.`, plixCode, retryAfter);
    return new PlixError(502, 'PLIX_FAILED', 'Plix could not do this just now.', plixCode);
  }
}

const waitWords = (seconds: number) => (seconds < 90 ? 'a minute' : `${Math.ceil(seconds / 60)} minutes`);

const CUE = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,]\d{1,3}\s+-->/;

/** The lines of a WebVTT file: when each was said, and the words with its markup taken out. */
export function transcriptLines(vtt: string): CameraTranscriptLine[] {
  const lines: CameraTranscriptLine[] = [];
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const rows = block.split('\n');
    const cue = rows.findIndex((row) => CUE.test(row));
    if (cue < 0) continue;
    const [, hours, minutes, seconds] = CUE.exec(rows[cue]!)!;
    const text = rows
      .slice(cue + 1)
      .join(' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) lines.push({ at: Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds), text });
    if (lines.length >= TRANSCRIPT_MAX_LINES) break;
  }
  return lines;
}
