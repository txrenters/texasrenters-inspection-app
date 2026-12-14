import { jobStockTaken, piecesOut, type JobStock, type JobStockItem, type PhoneSlipKind, type RecordJobStockInput } from '@texasrenters/shared';

import type { Inspection } from '../domain/models';
import { jobDayOf } from './job-day';

/**
 * A job's materials on the phone (2026-11-19, phase 7): what the screen makes
 * of what the server sent and what this phone is still holding.
 *
 * Pure, so the rules are tested without a renderer. A slip the phone has
 * recorded but the server has not yet confirmed (no signal, or the app closed
 * mid-send) already counts on this phone: it comes off what the truck shows
 * and is listed as waiting. Nobody takes the same filter twice because the
 * first tap has not landed.
 */

/** A slip kept on the phone until the server answers. */
export interface PendingSlip extends RecordJobStockInput {
  inspectionId: string;
  /** What each line is, as the screen showed it when it was recorded: the server's list may have moved on. */
  named: JobStockItem[];
  queuedAt: string;
}

/** A slip the server refused after the phone had kept it: said to the technician, never dropped quietly. */
export interface RefusedSlip {
  clientRequestId: string;
  inspectionId: string;
  kind: PhoneSlipKind;
  named: JobStockItem[];
  reason: string;
  at: string;
}

/**
 * The phone's own key for one slip. Letters, digits and dashes, long enough
 * that two taps never share one; not a UUID, which this runtime cannot be
 * relied on to make.
 */
export function newSlipKey(now: number = Date.now(), random: () => number = Math.random): string {
  const tail = Array.from({ length: 3 }, () => Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0')).join('');
  return `slip-${now.toString(36)}-${tail}`;
}

/**
 * The slips this phone holds that the server does not have yet (2026-12-14).
 * One the server recorded but whose answer never reached the phone is still
 * held until the queue sends it again; the server's own copy names the phone's
 * key, so it is counted once there and not taken off the truck a second time.
 */
export function unrecorded<Slip extends Pick<PendingSlip, 'clientRequestId'>>(pending: readonly Slip[], recorded: readonly Pick<JobStock['slips'][number], 'clientRequestId'>[]): Slip[] {
  const onServer = new Set(recorded.flatMap((slip) => (slip.clientRequestId ? [slip.clientRequestId] : [])));
  return pending.filter((slip) => !onServer.has(slip.clientRequestId));
}

/** What is in a truck, by item, less what this phone has taken and not yet sent, plus what it is putting back. */
export function truckStock(stock: JobStock['stock'], placeId: string, pending: readonly PendingSlip[], recorded: JobStock['slips'] = []): JobStockItem[] {
  const items = new Map<string, JobStockItem>();
  for (const row of stock) if (row.placeId === placeId) items.set(row.itemId, { itemId: row.itemId, code: row.code, name: row.name, unit: row.unit, quantity: row.quantity });
  for (const slip of unrecorded(pending, recorded)) {
    if (slip.placeId !== placeId) continue;
    for (const line of slip.named) {
      const kept = items.get(line.itemId) ?? { ...line, quantity: 0 };
      kept.quantity += slip.kind === 'RETURN' ? line.quantity : -line.quantity;
      items.set(line.itemId, kept);
    }
  }
  return [...items.values()].filter((item) => item.quantity > 0).sort((left, right) => left.code.localeCompare(right.code));
}

/** What was taken for the job and can still go back, counting what this phone is holding. */
export function takenForJob(taken: readonly JobStockItem[], pending: readonly PendingSlip[], recorded: JobStock['slips'] = []): JobStockItem[] {
  const items = new Map(taken.map((item) => [item.itemId, { ...item }]));
  for (const slip of unrecorded(pending, recorded))
    for (const line of slip.named) {
      const kept = items.get(line.itemId) ?? { ...line, quantity: 0 };
      kept.quantity += slip.kind === 'RETURN' ? -line.quantity : line.quantity;
      items.set(line.itemId, kept);
    }
  return [...items.values()].filter((item) => item.quantity > 0).sort((left, right) => left.code.localeCompare(right.code));
}

/**
 * What can go back into one truck (2026-11-24): what was taken from that truck
 * for the job, with what this phone is holding for it. Only into the truck it
 * came from -- the server refuses anything else, because putting back into
 * another truck would move stock between trucks, which stays with the office.
 */
export function takenFromTruck(slips: JobStock['slips'], pending: readonly PendingSlip[], placeId: string): JobStockItem[] {
  return takenForJob(
    jobStockTaken(slips, placeId),
    pending.filter((slip) => slip.placeId === placeId),
    slips,
  );
}

/**
 * What is on a truck on My truck, less what this phone has taken and not yet
 * sent, plus what it is putting back (2026-12-14). My truck's slips do not
 * carry the phone's key, so a slip the server has and the phone still holds is
 * taken off here until the queue sends it again and lets it go.
 */
export function onTruckLess<Item extends { itemId: string; onHand: number }>(items: readonly Item[], truckId: string, pending: readonly PendingSlip[]): Item[] {
  const by = new Map<string, number>();
  for (const slip of pending) {
    if (slip.placeId !== truckId) continue;
    for (const line of slip.named) by.set(line.itemId, (by.get(line.itemId) ?? 0) + (slip.kind === 'RETURN' ? line.quantity : -line.quantity));
  }
  return by.size ? items.map((item) => (by.has(item.itemId) ? { ...item, onHand: Math.max(0, item.onHand + by.get(item.itemId)!) } : item)) : [...items];
}

/** The lines of a slip from what the steppers hold: only what was asked for, in the list's order. */
export function slipLines(offered: readonly JobStockItem[], quantities: Readonly<Record<string, number>>): { lines: RecordJobStockInput['lines']; named: JobStockItem[] } {
  const named = offered.flatMap((item) => ((quantities[item.itemId] ?? 0) > 0 ? [{ ...item, quantity: quantities[item.itemId]! }] : []));
  return { lines: named.map((item) => ({ itemId: item.itemId, quantity: item.quantity })), named };
}

/**
 * What is wrong with a number typed for an item, in a few words, or null
 * (2026-12-14). The field kept the last good number, or what there is, and
 * said nothing: "1.5" read as 1 and 12 as the truck's 4 without a word.
 * Quantities are whole numbers: the office's are.
 */
export function typedProblem(typed: string, most: number, kind: PhoneSlipKind): string | null {
  const text = typed.trim();
  if (!text) return 'Type a whole number.';
  if (!/^\d{1,6}$/.test(text)) return 'Whole numbers only.';
  if (Number(text) > most) return kind === 'RETURN' ? `You took ${most}.` : `Only ${most} in the truck.`;
  return null;
}

/** One more or one fewer, never below nothing or above what there is. */
export function stepped(quantities: Readonly<Record<string, number>>, itemId: string, by: number, most: number): Record<string, number> {
  const next = Math.max(0, Math.min(most, (quantities[itemId] ?? 0) + by));
  return { ...quantities, [itemId]: next };
}

/** "2 × Filter 20x25x1, 1 × Battery, 9 V". */
export const slipSummary = (lines: readonly JobStockItem[]) => lines.map((line) => `${line.quantity} × ${line.name}`).join(', ');

/** Whether the job screen shows its Materials card at all: only where the office keeps a truck for this technician, or something was recorded. */
export const showsMaterials = (stock: Pick<JobStock, 'places' | 'slips'> | undefined, pending: readonly PendingSlip[], refused: readonly RefusedSlip[]) =>
  Boolean(stock?.places.length || stock?.slips.length || pending.length || refused.length);

/** The card's one line: what the job has used so far. */
export function materialsLine(taken: readonly JobStockItem[], waiting: number): string {
  const units = taken.reduce((sum, item) => sum + item.quantity, 0);
  const used = units ? `${units} ${units === 1 ? 'item' : 'items'} taken for this job` : 'Nothing taken for this job yet';
  return waiting ? `${used} · ${waiting} waiting to send` : used;
}

/**
 * The numbered stickers out for this job from this truck (2026-12-15): the
 * office's slips that stand, and the ones this phone holds unsent. A sticker
 * out cannot be taken again; only one out can go back.
 */
export function piecesOutOfTruck(recorded: JobStock['slips'], waiting: readonly PendingSlip[], placeId: string): Set<number> {
  return piecesOut([...recorded, ...waiting.map((slip) => ({ kind: slip.kind, reversed: false, placeId: slip.placeId, lines: slip.lines }))], placeId);
}

/** A job "Scan to take" on My truck can record against: today's, or one started and not yet submitted. */
export interface ScanJob {
  id: string;
  address: string;
  /** Started: the one they are at, offered first. */
  started: boolean;
  /** "10:30 AM", when the office booked a time. */
  at: string | null;
}

/**
 * The jobs to choose from when scanning on My truck (2026-12-15: taking out is
 * recorded against a job, so its cost lands on the property's visit): today's
 * that are not finished, and any started one; the started first, then by time.
 */
export function jobsToScanFor(
  inspections: readonly Pick<Inspection, 'id' | 'status' | 'scheduledAt' | 'scheduledStartAt' | 'property'>[],
  today: string,
  time: (iso: string) => string = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
): ScanJob[] {
  return inspections
    .filter((job) => job.status === 'IN_PROGRESS' || (job.status === 'SCHEDULED' && jobDayOf(job.scheduledAt) === today))
    .sort((left, right) => Number(right.status === 'IN_PROGRESS') - Number(left.status === 'IN_PROGRESS') || (left.scheduledStartAt ?? left.scheduledAt).localeCompare(right.scheduledStartAt ?? right.scheduledAt))
    .map((job) => ({ id: job.id, address: job.property.address, started: job.status === 'IN_PROGRESS', at: job.scheduledStartAt ? time(job.scheduledStartAt) : null }));
}
