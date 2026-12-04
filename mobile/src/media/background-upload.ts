import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';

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

/**
 * How long one question to the native module may go unanswered.
 *
 * Each is a read of a record on the device, or handing it one file, and
 * answers in milliseconds. One that does not answer at all must not stop the
 * queue behind it, as an upload that never ends did (2026-12-03, below).
 */
export const NATIVE_CALL_TIMEOUT_MS = 30_000;

/**
 * How long a transfer may send nothing, with the app on screen, before it is
 * stopped and handed back to the queue (2026-12-04).
 *
 * The queue waited on every transfer for as long as it took, and nothing ever
 * ended that wait but the platform's answer. On 2026-12-03 a move-in's first
 * five rooms went up within a minute of each take; then nothing more left the
 * phone, neither video nor photograph, for the last forty minutes of the walk.
 * End job opened ten upload links at once for videos the queue had never
 * reached, and the phone was put away with every one of them still on it. The
 * office's Error log had nothing.
 *
 * Five minutes, because a slow signal still moves bytes: what is stopped
 * here is a transfer that moves none. Stopping it costs nothing -- Cloudflare
 * keeps what it has of a video and the queue carries on from there, and a
 * photograph is sent again under the same key -- and the queue starts the
 * next one in front of the technician, where the platform sends it at once.
 *
 * Only while the app is on screen. Behind the lock screen the platform sends
 * when it can -- through a tunnel, or with the phone in a pocket for an
 * hour -- and that is the whole point of handing it over.
 */
export const STALLED_AFTER_MS = 5 * 60_000;

/** What a transfer stopped for moving nothing says, in the queue and the Error log. */
export const STALLED_MESSAGE = 'The upload sent nothing for five minutes, so it was stopped and will be sent again.';

/** The phone's uploader did not answer at all. */
export const NOT_ANSWERING_MESSAGE = "The phone's uploader did not answer.";

/** Rejects once `ms` pass without an answer. */
function answerWithin<T>(question: Promise<T>, ms = NATIVE_CALL_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(NOT_ANSWERING_MESSAGE)), ms);
    question.then(
      (answer) => {
        clearTimeout(timer);
        resolve(answer);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface BackgroundUploaderOptions {
  /** See `STALLED_AFTER_MS`. */
  stalledAfterMs?: number;
  /** Whether the app is on screen; a transfer is given up only then. */
  watching?: () => boolean;
  now?: () => number;
}

export function createBackgroundUploader(
  native: BackgroundUploadNative,
  checkEveryMs = BACKGROUND_UPLOAD_CHECK_MS,
  {
    stalledAfterMs = STALLED_AFTER_MS,
    watching = () => AppState.currentState === 'active',
    now = Date.now,
  }: BackgroundUploaderOptions = {},
): BackgroundUploader {
  const waitFor = (id: string, onProgress?: (bytesSent: number, bytesTotal: number) => void) =>
    new Promise<BackgroundUploadRecord>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      /** The bytes last seen sent, and since when the app has watched it send nothing more. */
      let bytesSeen = -1;
      let stillSince = now();
      /** When the next check was asked for; a timer firing far later means JavaScript was asleep. */
      let dueAt = now();
      const moved = (bytesSent: number) => {
        if (bytesSent === bytesSeen) return;
        bytesSeen = bytesSent;
        stillSince = now();
      };
      const progress = native.addListener('onUploadProgress', (event) => {
        if (event.id !== id) return;
        moved(event.bytesSent);
        onProgress?.(event.bytesSent, event.bytesTotal);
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
        /**
         * The time since the last check counts only if somebody was watching
         * it. JavaScript asleep behind the lock screen checks nothing, and the
         * app off screen leaves the transfer to the platform: either way the
         * clock starts again from here.
         */
        const at = now();
        if (!watching() || at - dueAt > checkEveryMs * 2) stillSince = at;
        let bytesSent: number | undefined;
        try {
          const record = await answerWithin(native.get(id));
          // Forgotten by someone else: over, with nothing to show for it.
          if (!record) finish({ id, state: 'finished', bytesSent: 0, bytesTotal: 0, error: 'The upload was cancelled.' });
          else if (record.state === 'finished') finish(record);
          else {
            bytesSent = record.bytesSent;
            moved(record.bytesSent);
            if (record.bytesTotal > 0) onProgress?.(record.bytesSent, record.bytesTotal);
          }
        } catch {
          // Asked again on the next check; nothing answered is nothing sent.
        }
        // Handed back: `collect` forgets it, which stops it on the platform.
        if (!done && watching() && now() - stillSince >= stalledAfterMs)
          finish({ id, state: 'finished', bytesSent: bytesSent ?? Math.max(0, bytesSeen), bytesTotal: 0, error: STALLED_MESSAGE });
        if (done) return;
        dueAt = now() + checkEveryMs;
        timer = setTimeout(() => void check(), checkEveryMs);
      };
      // At once too: it may have finished before the listeners were attached.
      void check();
    });

  /** The answer is in hand; the record is not needed any more. A transfer still going is stopped. */
  const collect = async (record: BackgroundUploadRecord) => {
    await answerWithin(native.forget(record.id)).catch(() => undefined);
    return record;
  };

  return {
    async send(request, onProgress) {
      const started = await answerWithin(native.start(request));
      return collect(started.state === 'finished' ? started : await waitFor(request.id, onProgress));
    },
    async settle(id, onProgress) {
      const existing = await answerWithin(native.get(id)).catch(() => null);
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
