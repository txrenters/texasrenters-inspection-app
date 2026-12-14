import { normalizeStockCode } from './inventory.js';

/**
 * A sticker for every piece (the office, 2026-12-15): "each of those filter
 * has it's unique identification ... if we scan the bar code or qr code from
 * the sticker sticked on that filter we identify that that's filter 4015".
 *
 * The office prints a label for each piece on hand, and printing gives each
 * one a number of its own: "FLT-TEST1.0042" is piece 42, a filter of
 * FLT-TEST1. A technician's scan takes out exactly that piece, once. The
 * number runs across every item, so a deleted item's code given to a new one
 * never makes its old stickers the new item's. The dot cannot be in an item
 * code (`STOCK_CODE`), so the two never mix up.
 *
 * An item's own label -- the item code alone -- still finds the item; it no
 * longer takes one out from a scan, because every scan of it counted again.
 */

/** The most stickers one print asks for: one print's worth, twenty sheets. */
export const MOST_PIECES_AT_ONCE = 600;

/** The sticker's code: the item code, a dot, and the piece number, four digits at least. */
export const pieceCode = (itemCode: string, piece: number) => `${itemCode}.${String(piece).padStart(4, '0')}`;

/** What a scanned label names: an item, and which piece of it when the sticker is numbered. */
export function readLabel(scanned: string): { code: string; piece: number | null } {
  const code = normalizeStockCode(scanned);
  const numbered = /^([A-Z0-9][A-Z0-9-]{1,23})\.(\d{1,9})$/u.exec(code);
  if (!numbered) return { code, piece: null };
  const piece = Number(numbered[2]);
  return piece > 0 ? { code: numbered[1]!, piece } : { code, piece: null };
}

/**
 * The pieces still out, from a technician's slips for a job: each sticker
 * taken on a withdrawal that stands and not brought back on a return that
 * stands. With `placeId`, those taken from that truck.
 */
export function piecesOut(
  slips: readonly { kind: 'WITHDRAWAL' | 'RETURN'; reversed: boolean; placeId?: string | null; lines: readonly { pieces?: readonly number[] }[] }[],
  placeId?: string,
): Set<number> {
  const out = new Map<number, number>();
  for (const slip of slips) {
    if (slip.reversed) continue;
    if (placeId !== undefined && slip.placeId && slip.placeId !== placeId) continue;
    for (const line of slip.lines) for (const piece of line.pieces ?? []) out.set(piece, (out.get(piece) ?? 0) + (slip.kind === 'RETURN' ? -1 : 1));
  }
  return new Set([...out].filter(([, count]) => count > 0).map(([piece]) => piece));
}

/** The office asks for this many numbered stickers of each item, by its code (a receipt's lines name only the code), to print. */
export interface MintStockPiecesInput {
  lines: { code: string; count: number }[];
}

/** The stickers made, in the order asked: each item's in a run. `code` is the item's; `label` the sticker's. */
export interface MintedStockPieces {
  pieces: { code: string; number: number; label: string }[];
}
