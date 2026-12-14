import { normalizeStockCode, pieceCode, readLabel, type JobStockItem, type PhoneCatalogItem, type PhoneSlipKind } from '@texasrenters/shared';

/**
 * What a scanned label does on the phone (2026-11-19). Pure, so the rules are
 * tested without a camera.
 */

/** When each code was last read by the camera, counted or not. One per scanner, kept while it is open. */
export type SeenLabels = Map<string, number>;

/** How long a label must be out of the camera's view before it counts again. */
export const SAME_LABEL_PAUSE_MS = 1_500;

/** More codes than a truck holds: the oldest are forgotten past this. */
const MOST_REMEMBERED = 200;

/**
 * Whether a read is a new scan: a code the camera has not seen for the pause.
 *
 * The camera reads a label in view many times a second, for as long as it is
 * in view. Each read of a code moves its "last seen" on, counted or not, so a
 * label held in front of the camera counts once however long it is held, and
 * counts again only after it has been out of view for the pause -- "scan it
 * again for one more". Remembered per code, because two labels in view at once
 * are read in turn: compared only with the read before, each read was "another
 * label" and both counted on every read (2026-11-24, found in review: held
 * five seconds on one filter label recorded four filters).
 */
export function acceptScan(seen: SeenLabels, code: string, now: number, pause: number = SAME_LABEL_PAUSE_MS): boolean {
  if (!code.trim()) return false;
  const key = normalizeStockCode(code);
  const before = seen.get(key);
  seen.delete(key);
  seen.set(key, now);
  if (seen.size > MOST_REMEMBERED) seen.delete(seen.keys().next().value as string);
  return before === undefined || now - before >= pause;
}

/**
 * One more of the scanned item on the slip being made, and what to say. An
 * item that is not offered (not in this truck, or never taken for this job)
 * is said and not added; so is one already at all there is.
 */
export function scanOntoSlip(
  offered: readonly JobStockItem[],
  quantities: Readonly<Record<string, number>>,
  scanned: string,
  mode: PhoneSlipKind,
  /**
   * Every item in use, and the truck's name (2026-11-24): a code that is no
   * item is said apart from an item that is not in this truck. Without them,
   * every code not offered is "not in this truck", as before.
   */
  known?: { catalog: readonly PhoneCatalogItem[]; placeName: string },
): { quantities: Record<string, number>; said: { words: string; bad: boolean } } {
  const code = normalizeStockCode(scanned);
  const item = offered.find((one) => one.code === code);
  const kept = { ...quantities };
  // A label is an item code: anything else the camera finds (a web address on a box) is not shown back in full.
  const shown = code.slice(0, 24);
  if (!item) {
    if (known?.catalog.length && !known.catalog.some((one) => one.code === code)) return { quantities: kept, said: { words: `${shown} is not an item code. Check the label, or type it.`, bad: true } };
    if (mode === 'RETURN') return { quantities: kept, said: { words: known ? `${shown} was not taken from ${known.placeName} for this job.` : `${shown} was not taken for this job.`, bad: true } };
    return { quantities: kept, said: { words: known ? `${shown} is not in ${known.placeName}.` : `${shown} is not in this truck.`, bad: true } };
  }
  const now = kept[item.itemId] ?? 0;
  if (now >= item.quantity) return { quantities: kept, said: { words: mode === 'RETURN' ? `That is all ${item.quantity} of ${item.name} taken.` : `That is all ${item.quantity} of ${item.name} in the truck.`, bad: true } };
  kept[item.itemId] = now + 1;
  const left = item.quantity - now - 1;
  return {
    quantities: kept,
    said: { words: mode === 'RETURN' ? `${item.code} · ${item.name}: ${now + 1} going back.` : `${item.code} · ${item.name}: ${now + 1} taken. ${left} left. Move the label away and back for one more.`, bad: false },
  };
}

/**
 * What one scanned sticker does (the office, 2026-12-15: "we scan to take
 * out, it will show how many are remaining cause each that we take out will be
 * scanned and automatically deducted"). Each piece carries its own numbered
 * sticker, "FLT-TEST1.0042", and a scan of it is recorded at once: taking out,
 * that piece leaves the truck; putting back, it goes back into it.
 *
 * Refused here, before anything is sent: an item's own label with no number
 * (scanned again, it would count again), an item not in this truck, a sticker
 * already out, and one brought back that was not taken for this job from this
 * truck. The office's records have the last word; this is the phone saying so
 * at once.
 *
 * `out` is the stickers already out for this job from this truck, the phone's
 * unsent ones and this scanner's included.
 */
export function scanPiece(
  scanned: string,
  mode: PhoneSlipKind,
  offered: readonly JobStockItem[],
  out: ReadonlySet<number>,
  known: { catalog: readonly PhoneCatalogItem[]; placeName: string },
): { take: { item: JobStockItem; piece: number; code: string } | null; said: { words: string; bad: boolean } } {
  const label = readLabel(scanned);
  const shown = label.code.slice(0, 24);
  const named = known.catalog.find((one) => one.code === label.code);
  if (label.piece === null) {
    if (!named) return { take: null, said: { words: `${shown} is not an item code. Check the label.`, bad: true } };
    return {
      take: null,
      said: { words: `This is ${named.code}'s own label, with no piece number. Ask the office to print numbered labels for it, or use + below.`, bad: true },
    };
  }
  const code = pieceCode(label.code, label.piece);
  const item = offered.find((one) => one.code === label.code);
  if (!item) {
    if (!named) return { take: null, said: { words: `${code} is not a label of an item in use. Check the label.`, bad: true } };
    return { take: null, said: { words: mode === 'RETURN' ? `${code} was not taken from ${known.placeName} for this job.` : `${named.code} is not in ${known.placeName}.`, bad: true } };
  }
  if (mode === 'RETURN') {
    if (!out.has(label.piece)) return { take: null, said: { words: `${code} was not taken from ${known.placeName} for this job.`, bad: true } };
    return { take: { item, piece: label.piece, code }, said: { words: `${code} · ${item.name}: going back into ${known.placeName}.`, bad: false } };
  }
  if (out.has(label.piece)) return { take: null, said: { words: `${code} has already been taken out. Each label goes out once.`, bad: true } };
  if (item.quantity < 1) return { take: null, said: { words: `None of ${item.name} is left in ${known.placeName}.`, bad: true } };
  const left = item.quantity - 1;
  return { take: { item, piece: label.piece, code }, said: { words: `${code} · ${item.name}: taken. ${left} left in ${known.placeName}.`, bad: false } };
}
