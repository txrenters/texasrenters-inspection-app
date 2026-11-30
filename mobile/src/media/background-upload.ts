import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

/**
 * Uploads the phone's operating system carries on with after the app has left
 * the screen, or been closed (2026-11-30).
 *
 * Until now the queue that sends recordings and photographs ran in
 * JavaScript. It handed iOS one or two files at a time, and only while the app
 * was on screen, so a technician who locked the phone after the fifth room
 * left three rooms behind on it; on Android every upload was a request inside
 * the app's process and ended with it. A move-in or move-out cannot be
 * finished until each room's video arrives, so a video that waits on the phone
 * is a job the office cannot close.
 *
 * `modules/background-upload` hands each file to the platform instead:
 * - iOS: one background `URLSession` under a fixed name, so a transfer keeps
 *   going while the app is suspended or closed by the system, and its answer
 *   is there on the next launch;
 * - Android: WorkManager, in a foreground service with a notification, so it
 *   keeps going after the app is swiped away, waits for a signal, and resumes
 *   from Cloudflare's offset after a dropped connection.
 *
 * What neither can do: on iOS, swiping the app away in the app switcher
 * cancels its transfers, and Apple does not let an app undo that. The queue
 * carries on from Cloudflare's offset the next time the app is opened.
 *
 * Optional, like `exit-reasons`: a binary built before the module answers
 * null, and the queue keeps the uploader it had.
 */

export interface BackgroundUploadRequest {
  /** Stable for the same transfer, so a restarted app attaches to it rather than sending it twice. */
  id: string;
  url: string;
  method: 'PATCH' | 'POST' | 'PUT';
  fileUri: string;
  headers: Record<string, string>;
  /** A form upload, the file as one field among these; absent for a raw body. */
  multipart?: {
    fieldName: string;
    mimeType: string;
    fileName: string;
    parameters: Record<string, string>;
  };
  /** Android: ask Cloudflare how much it has before each attempt, and send only the rest. */
  tusResume?: boolean;
  /** Android: the notification's title while it is sent. */
  notificationTitle?: string;
}

/** One upload, as the platform reports it. */
export interface BackgroundUploadRecord {
  id: string;
  state: 'running' | 'finished';
  bytesSent: number;
  bytesTotal: number;
  /** The server's HTTP status; absent when there was no answer. */
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** Why there was no answer. */
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

interface Subscription {
  remove(): void;
}

export interface BackgroundUploadNative {
  start(request: BackgroundUploadRequest): Promise<BackgroundUploadRecord>;
  get(id: string): Promise<BackgroundUploadRecord | null>;
  list(): Promise<BackgroundUploadRecord[]>;
  forget(id: string): Promise<void>;
  addListener(
    event: 'onUploadProgress',
    listener: (event: { id: string; bytesSent: number; bytesTotal: number }) => void,
  ): Subscription;
  addListener(event: 'onUploadFinished', listener: (event: BackgroundUploadRecord) => void): Subscription;
}

export interface BackgroundUploader {
  /**
   * Sends a file, or attaches to the transfer already made under its id, and
   * resolves once it is over -- however long the app was away in between.
   */
  send(
    request: BackgroundUploadRequest,
    onProgress?: (bytesSent: number, bytesTotal: number) => void,
  ): Promise<BackgroundUploadRecord>;
  /** Waits out a transfer already made under this id; null when there is none. */
  settle(
    id: string,
    onProgress?: (bytesSent: number, bytesTotal: number) => void,
  ): Promise<BackgroundUploadRecord | null>;
}

/**
 * How often a waiting upload asks the platform how it is going.
 *
 * Events are the fast path; this is the safety net for the ones that never
 * arrive -- JavaScript reloaded by an update, or asleep while iOS delivered
 * them. It reads a record on the device and costs no request.
 */
export const BACKGROUND_UPLOAD_CHECK_MS = 5_000;

/** The id of a recording sent whole to one Cloudflare upload link. */
export function wholeFileUploadId(uploadUrl: string) {
  return `tus:${uploadUrl}`;
}

/** The id of a photograph, by the idempotency key the server deduplicates on. */
export function photoUploadId(idempotencyKey: string) {
  return `photo:${idempotencyKey}`;
}

export function createBackgroundUploader(
  native: BackgroundUploadNative,
  checkEveryMs = BACKGROUND_UPLOAD_CHECK_MS,
): BackgroundUploader {
  const waitFor = (id: string, onProgress?: (bytesSent: number, bytesTotal: number) => void) =>
    new Promise<BackgroundUploadRecord>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const progress = native.addListener('onUploadProgress', (event) => {
        if (event.id === id) onProgress?.(event.bytesSent, event.bytesTotal);
      });
      const finished = native.addListener('onUploadFinished', (event) => {
        if (event.id === id && event.state === 'finished') finish(event);
      });
      function finish(record: BackgroundUploadRecord) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        progress.remove();
        finished.remove();
        resolve(record);
      }
      const check = async () => {
        try {
          const record = await native.get(id);
          // Forgotten by someone else: over, with nothing to show for it.
          if (!record) finish({ id, state: 'finished', bytesSent: 0, bytesTotal: 0, error: 'The upload was cancelled.' });
          else if (record.state === 'finished') finish(record);
          else if (record.bytesTotal > 0) onProgress?.(record.bytesSent, record.bytesTotal);
        } catch {
          // Asked again on the next check.
        }
        if (!done) timer = setTimeout(() => void check(), checkEveryMs);
      };
      // At once too: it may have finished before the listeners were attached.
      void check();
    });

  /** The answer is in hand; the record is not needed any more. */
  const collect = async (record: BackgroundUploadRecord) => {
    await native.forget(record.id).catch(() => undefined);
    return record;
  };

  return {
    async send(request, onProgress) {
      const started = await native.start(request);
      return collect(started.state === 'finished' ? started : await waitFor(request.id, onProgress));
    },
    async settle(id, onProgress) {
      const existing = await native.get(id).catch(() => null);
      if (!existing) return null;
      return collect(existing.state === 'finished' ? existing : await waitFor(id, onProgress));
    },
  };
}

let cached: BackgroundUploader | null | undefined;

/** The platform's background uploader, when this binary has one: never on the web build. */
export function backgroundUploader(): BackgroundUploader | undefined {
  if (cached === undefined) {
    const native =
      Platform.OS === 'ios' || Platform.OS === 'android'
        ? requireOptionalNativeModule<BackgroundUploadNative>('BackgroundUpload')
        : null;
    cached = native ? createBackgroundUploader(native) : null;
  }
  return cached ?? undefined;
}

/** Tests only: forget the uploader found, or put one in its place. */
export function setBackgroundUploaderForTests(uploader: BackgroundUploader | null | undefined) {
  cached = uploader;
}
