import type { OtherMaterial } from '@texasrenters/shared';

/**
 * What was used on a job that was not on the truck (2026-12-29), in the
 * phone's words. Kept apart from the card so it can be tested without
 * rendering anything.
 */

/** How many, as typed: "2", "0.5", "1,5". Null for nothing usable -- blank, a word, zero, more than two decimals. */
export function quantityTyped(text: string): number | null {
  const tidy = text.trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(tidy)) return null;
  const value = Number(tidy);
  return value > 0 && value <= 9999 ? value : null;
}

/** Why what is typed cannot be added yet, or null when it can. */
export function otherMaterialProblem(name: string, quantity: string): string | null {
  if (!name.trim()) return 'Say what the item is.';
  if (quantityTyped(quantity) === null) return 'Say how many, as a number: 2, or 0.5.';
  return null;
}

/** For the job's Materials row: "2 written by hand", or nothing for none. */
export function otherMaterialsCount(items: readonly Pick<OtherMaterial, 'id'>[]): string | null {
  return items.length ? `${items.length} written by hand` : null;
}

/** How many of the truck's items the Complete visit sheet lists before it asks for a search. */
export const MOST_TRUCK_ROWS = 4;

/**
 * The truck's items the sheet shows: the ones being counted first -- so a
 * number chosen never scrolls out of sight -- then the rest, the first few
 * with no search, and every match with one.
 */
export function truckRows<T extends { itemId: string; code: string; name: string }>(
  offered: readonly T[],
  quantities: Readonly<Record<string, number>>,
  search: string,
): T[] {
  const words = search.trim().toLowerCase();
  const counted = offered.filter((item) => (quantities[item.itemId] ?? 0) > 0);
  const rest = offered.filter((item) => !(quantities[item.itemId] ?? 0) && (!words || `${item.code} ${item.name}`.toLowerCase().includes(words)));
  return [...counted, ...(words ? rest : rest.slice(0, Math.max(0, MOST_TRUCK_ROWS - counted.length)))];
}
