import { demoStorage } from './demo-storage';

/**
 * A task's Start that the phone has taken and the server has not confirmed
 * (2026-12-08).
 *
 * Written before the Start is sent, so the clock begins on the tap wherever
 * the technician is standing, and at the time the work began. It is removed
 * when the server has the Start, or has refused it for good.
 */
const KEY = 'texasrenters-task-starts-v1';
/** More than this and the oldest go: a phone is not a ledger. */
const MOST = 20;

type Held = { taskId: string; startedAt: string };

const isHeld = (value: unknown): value is Held => {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<Held>;
  return typeof row.taskId === 'string' && typeof row.startedAt === 'string' && !Number.isNaN(Date.parse(row.startedAt));
};

async function readAll(): Promise<Held[]> {
  const stored = await demoStorage.getItem(KEY);
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isHeld) : [];
  } catch {
    await demoStorage.removeItem(KEY);
    return [];
  }
}

/** The Start this phone holds for a task; null when it holds none. */
export async function readHeldTaskStart(taskId: string): Promise<string | null> {
  return (await readAll()).find((row) => row.taskId === taskId)?.startedAt ?? null;
}

/**
 * Keeps a Start. The first one for a task stays: a second tap, or a retry,
 * must not move the time the work began.
 */
export async function holdTaskStart(taskId: string, startedAt: string): Promise<string> {
  const all = await readAll();
  const kept = all.find((row) => row.taskId === taskId);
  if (kept) return kept.startedAt;
  await demoStorage.setItem(KEY, JSON.stringify([...all, { taskId, startedAt }].slice(-MOST)));
  return startedAt;
}

export async function dropHeldTaskStart(taskId: string): Promise<void> {
  const kept = (await readAll()).filter((row) => row.taskId !== taskId);
  if (kept.length) await demoStorage.setItem(KEY, JSON.stringify(kept));
  else await demoStorage.removeItem(KEY);
}
