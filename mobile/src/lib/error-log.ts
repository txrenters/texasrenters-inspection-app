import { demoStorage, demoStorageNow } from '../storage/demo-storage';

/**
 * A small, persistent record of recent crashes and unhandled errors.
 *
 * The remote beta runs in Expo Go with testers on their own phones, so there is
 * no console to read and no crash reporter wired up. Without this, a render
 * throw is a white screen and the only report anyone gets is "it broke". The
 * log is surfaced on the Diagnostics screen and included in Copy diagnostics.
 *
 * `reportError` is deliberately vendor-neutral: when a crash reporter is added
 * (task: Sentry needs a development build, it cannot report natively in Expo
 * Go), forward from here rather than sprinkling SDK calls through the app.
 */
/**
 * Which job and area an error belongs to (2026-12-02).
 *
 * A technician's whole move-in walk on 2026-11-30 never reached the server,
 * and the error log could not say so: its rows carried a message, a stack and a
 * source, and nothing that tied one to a job. A refused Start job or a photo
 * that gave up is only worth reporting if the office can find the visit it
 * belongs to.
 */
export type ErrorContext = {
  inspectionId?: string;
  roomId?: string;
};

export type LoggedError = {
  id: string;
  at: string;
  /** Where it came from — 'render', 'uncaught', 'promise', or a screen name. */
  source: string;
  message: string;
  /** First few frames only; a full native stack is noise in a chat message. */
  stack?: string;
  fatal: boolean;
  /** Absent on entries from before 2026-12-02, and on errors with no job. */
  context?: ErrorContext;
};

const STORAGE_KEY = 'texasrenters-inspection-error-log-v1';
/** Bounded so a crash loop cannot fill the device. Oldest entries drop first. */
const MAX_ENTRIES = 20;
const MAX_STACK_LINES = 6;
/** The server keeps 120 characters of an entry's `context`. */
const WIRE_CONTEXT_MAX = 120;

/** An id as an id: nothing that could carry text, and never longer than a uuid needs. */
function cleanId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const id = value.replace(/[^\w-]/g, '').slice(0, 64);
  return id || undefined;
}

function cleanContext(context?: ErrorContext): ErrorContext | undefined {
  if (!context) return undefined;
  const inspectionId = cleanId(context.inspectionId);
  const roomId = cleanId(context.roomId);
  if (!inspectionId && !roomId) return undefined;
  return { ...(inspectionId ? { inspectionId } : {}), ...(roomId ? { roomId } : {}) };
}

/**
 * The entry's source and ids as one line, for the server's `context` column.
 *
 * The server takes 120 characters there and refuses any field it does not
 * name, so the ids ride in the field it already has rather than a new one an
 * older server would reject -- along with every other report in the request.
 * Searching the office's Error log for a job's id finds the row. An id that
 * would not fit whole is left out rather than cut, since half an id finds
 * nothing.
 */
export function contextLabel(entry: Pick<LoggedError, 'source' | 'context'>): string {
  let label = entry.source.slice(0, WIRE_CONTEXT_MAX);
  const parts = [
    entry.context?.inspectionId ? `inspection=${entry.context.inspectionId}` : null,
    entry.context?.roomId ? `room=${entry.context.roomId}` : null,
  ];
  for (const part of parts)
    if (part && label.length + 1 + part.length <= WIRE_CONTEXT_MAX) label = `${label} ${part}`;
  return label;
}

let cache: LoggedError[] | null = null;
const listeners = new Set<(entries: LoggedError[]) => void>();

/**
 * Strip anything credential-shaped before it is persisted.
 *
 * Testers are instructed to paste diagnostics into a chat message, so this text
 * leaves the device by design. An access token in an error message would be a
 * real leak, and tokens do appear verbatim in thrown API errors.
 */
export function redact(text: string): string {
  return (
    text
      .replace(/\beyJ[\w-]*\.[\w-]*\.[\w-]*/g, '[redacted-jwt]')
      // Scheme-prefixed values first. Without this pass, "Authorization: Bearer
      // <token>" redacts only the word "Bearer" and leaves the token in place —
      // the single most likely secret to appear in an API error.
      .replace(/\b(bearer|basic)\s+\S+/gi, '$1 [redacted]')
      .replace(
        /\b(authorization|token|apikey|api_key|password|secret)\b\s*[:=]?\s*(?:bearer\s+|basic\s+)?\S+/gi,
        '$1 [redacted]',
      )
      .replace(/([?&](?:access_token|refresh_token|apikey|key)=)[^&\s]+/gi, '$1[redacted]')
  );
}

function truncateStack(stack?: string) {
  if (!stack) return undefined;
  return redact(stack.split('\n').slice(0, MAX_STACK_LINES).join('\n'));
}

async function load(): Promise<LoggedError[]> {
  if (cache) return cache;
  try {
    const raw = await demoStorage.getItem(STORAGE_KEY);
    cache = raw ? (JSON.parse(raw) as LoggedError[]) : [];
  } catch {
    // A corrupt log must never be the reason the app cannot start.
    cache = [];
  }
  return cache;
}

async function persist(entries: LoggedError[]) {
  cache = entries;
  listeners.forEach((listener) => listener(entries));
  try {
    await demoStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Persistence is best-effort; the in-memory copy still serves this session.
  }
}

export function buildEntry(input: {
  error: unknown;
  source: string;
  fatal?: boolean;
  at: string;
  id: string;
  context?: ErrorContext;
}): LoggedError {
  const { error, source, fatal = false, at, id } = input;
  const context = cleanContext(input.context);
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : (() => {
            try {
              return JSON.stringify(error);
            } catch {
              return String(error);
            }
          })();
  return {
    id,
    at,
    source,
    message: redact(message || 'Unknown error').slice(0, 500),
    stack: error instanceof Error ? truncateStack(error.stack) : undefined,
    fatal,
    ...(context ? { context } : {}),
  };
}

let sequence = 0;

export async function reportError(
  error: unknown,
  options: { source: string; fatal?: boolean; context?: ErrorContext } = { source: 'unknown' },
): Promise<void> {
  const entry = buildEntry({
    error,
    source: options.source,
    fatal: options.fatal,
    context: options.context,
    at: new Date().toISOString(),
    id: `${Date.now().toString(36)}-${(sequence += 1)}`,
  });
  if (__DEV__) console.error(`[${entry.source}]`, entry.message);
  const entries = await load();
  await persist([entry, ...entries].slice(0, MAX_ENTRIES));
}

/**
 * Records a fatal error before the call returns.
 *
 * `reportError` awaits its write, and a fatal error is followed at once by the
 * default handler, which ends the process in a release build -- so the write
 * never finished and the one entry worth having was the one always lost. The
 * Error log has no fatal from a technician's phone for exactly this reason,
 * not because there were none. Sent to the server on the next launch, by the
 * reporter's startup flush.
 */
export function reportFatalNow(error: unknown, source = 'uncaught'): void {
  try {
    const entry = buildEntry({
      error,
      source,
      fatal: true,
      at: new Date().toISOString(),
      id: `${Date.now().toString(36)}-${(sequence += 1)}`,
    });
    const entries = (cache ?? readNow()).filter((logged) => logged.id !== entry.id);
    cache = [entry, ...entries].slice(0, MAX_ENTRIES);
    demoStorageNow.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Dying already; a failed note about it must not be what is reported.
  }
}

/** The server keeps 8,000 characters of a report's detail; a little under, so redaction cannot push it over. */
const OS_REPORT_DETAIL_MAX = 7_900;

/**
 * Records what the operating system said about how the app last ended -- see
 * `os-exit-reports`. Its detail is the report itself rather than a JavaScript
 * stack, so it keeps far more than the six lines a stack is cut to. A report
 * already in the log is not added twice.
 */
export async function recordOsReports(
  reports: { id: string; at: string; message: string; detail: string; fatal: boolean }[],
): Promise<void> {
  if (!reports.length) return;
  const entries = await load();
  const known = new Set(entries.map((entry) => entry.id));
  const fresh: LoggedError[] = reports
    .filter((report) => !known.has(report.id))
    .map((report) => ({
      id: report.id,
      at: report.at,
      source: 'os-exit',
      message: redact(report.message).slice(0, 500),
      stack: redact(report.detail).slice(0, OS_REPORT_DETAIL_MAX),
      fatal: report.fatal,
    }));
  if (!fresh.length) return;
  await persist([...fresh, ...entries].slice(0, MAX_ENTRIES));
}

function readNow(): LoggedError[] {
  try {
    const raw = demoStorageNow.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as LoggedError[]) : [];
  } catch {
    return [];
  }
}

export async function readErrorLog(): Promise<LoggedError[]> {
  return [...(await load())];
}

export async function clearErrorLog(): Promise<void> {
  await persist([]);
}

/** Subscribe to log changes so Diagnostics updates without a manual refresh. */
export function subscribeToErrorLog(listener: (entries: LoggedError[]) => void): () => void {
  listeners.add(listener);
  void load().then(listener);
  return () => listeners.delete(listener);
}

/**
 * Installs handlers for errors React never sees: uncaught exceptions outside
 * the render tree and rejected promises with no catch. Safe to call twice.
 */
let handlersInstalled = false;

export function installGlobalErrorHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;

  const errorUtils = (
    globalThis as unknown as {
      ErrorUtils?: {
        getGlobalHandler?: () => (error: unknown, isFatal?: boolean) => void;
        setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
      };
    }
  ).ErrorUtils;

  if (errorUtils?.setGlobalHandler) {
    const previous = errorUtils.getGlobalHandler?.();
    errorUtils.setGlobalHandler((error, isFatal) => {
      if (isFatal) reportFatalNow(error);
      else void reportError(error, { source: 'uncaught' });
      // Chain to the default handler so the red box still appears in dev and
      // the platform still records the crash.
      previous?.(error, isFatal);
    });
  }

  const rejectionTracking = globalThis as unknown as {
    process?: { on?: (event: string, handler: (reason: unknown) => void) => void };
  };
  rejectionTracking.process?.on?.('unhandledRejection', (reason) => {
    void reportError(reason, { source: 'promise' });
  });
}
