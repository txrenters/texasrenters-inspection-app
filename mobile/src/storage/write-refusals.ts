import { demoStorage } from './demo-storage';

/**
 * A job's held writes the queue let go of (2026-12-02).
 *
 * A Start job, an area's Submit Evidence or a job's checklist pressed with no
 * signal is sent later, with nobody watching. If the server then refuses it --
 * the job was completed in Jobber meanwhile, or given to someone else -- the
 * queue drops it, as it must, and until now said nothing at all: on
 * 2026-11-30 a whole move-in walk never reached the server and there was no
 * trace of it on the phone or off it. So each one is written here first, with
 * the server's reason, and the job says it was not recorded until the
 * technician has read it -- as stock slips already do (`stock-refusals`).
 *
 * Stock slips, truck counts and truck asks keep their own records and screens,
 * so they are not repeated here.
 */
export type RefusedWrite = {
  /** The queue entry's id: one per target, so a second refusal of it replaces the first. */
  id: string;
  /** The queued kind, e.g. `job-start` or `room-complete`. */
  kind: string;
  inspectionId: string | null;
  roomId: string | null;
  /** The area's name when the phone still had it, for the sentence on screen. */
  roomName: string | null;
  /** True when the phone ran out of attempts, rather than the server refusing it. */
  gaveUp: boolean;
  reason: string;
  at: string;
};

const KEY = 'texasrenters-write-refusals-v1';
/** More than this and the oldest go: a phone is not a ledger. */
const MOST = 40;

const listeners = new Set<() => void>();

const optionalString = (value: unknown) => value === null || typeof value === 'string';

const isRefusal = (value: unknown): value is RefusedWrite => {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<RefusedWrite>;
  return (
    typeof row.id === 'string' &&
    typeof row.kind === 'string' &&
    optionalString(row.inspectionId) &&
    optionalString(row.roomId) &&
    optionalString(row.roomName) &&
    typeof row.gaveUp === 'boolean' &&
    typeof row.reason === 'string' &&
    typeof row.at === 'string'
  );
};

export async function readWriteRefusals(): Promise<RefusedWrite[]> {
  const stored = await demoStorage.getItem(KEY);
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isRefusal) : [];
  } catch {
    await demoStorage.removeItem(KEY);
    return [];
  }
}

async function write(rows: RefusedWrite[]) {
  if (rows.length) await demoStorage.setItem(KEY, JSON.stringify(rows));
  else await demoStorage.removeItem(KEY);
  listeners.forEach((listener) => listener());
}

export async function noteWriteRefusal(refusal: RefusedWrite): Promise<void> {
  const kept = (await readWriteRefusals()).filter((row) => row.id !== refusal.id);
  await write([...kept, refusal].slice(-MOST));
}

/** A job's refusals are read together, so they are put away together. */
export async function dismissWriteRefusals(ids: readonly string[]): Promise<void> {
  const doomed = new Set(ids);
  await write((await readWriteRefusals()).filter((row) => !doomed.has(row.id)));
}

/**
 * Told whenever one is noted or dismissed, so a job screen already open shows
 * a refusal the moment the queue lets the write go -- not on its next visit.
 */
export function subscribeToWriteRefusals(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
