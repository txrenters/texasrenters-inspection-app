import { z } from 'zod';

/**
 * What a technician used on a job that was not on the truck (the office,
 * 2026-12-29: "if the item is not ont truck at least they can record it").
 *
 * The phone's Materials screen takes items off a truck's stock, so it offers
 * only what a truck holds. This is the rest: an item's name as typed, how many,
 * and a note. It is a record for the office, not stock -- no truck's count is
 * touched, and nothing is sent to Jobber.
 */
export const OTHER_MATERIAL_NAME_MAX = 120;
export const OTHER_MATERIAL_NOTE_MAX = 300;
/** The most a job holds. */
export const MOST_OTHER_MATERIALS = 50;

export const otherMaterialInputSchema = z.object({
  name: z.string().trim().min(1, 'Say what the item is.').max(OTHER_MATERIAL_NAME_MAX, `An item's name is at most ${OTHER_MATERIAL_NAME_MAX} characters.`),
  quantity: z
    .number({ message: 'Say how many.' })
    .gt(0, 'Say how many.')
    .max(9999, 'That is more than a job uses.')
    .refine((value) => Number.isInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'To two decimal places at most.'),
  note: z.string().trim().max(OTHER_MATERIAL_NOTE_MAX, `A note is at most ${OTHER_MATERIAL_NOTE_MAX} characters.`).default(''),
});
export type OtherMaterialInput = z.infer<typeof otherMaterialInputSchema>;

export interface OtherMaterial {
  /** Made on the phone: the same item sent again is one item. */
  id: string;
  name: string;
  quantity: number;
  note: string;
  /** ISO 8601. */
  addedAt: string;
  /** Who added it; null when that account is gone. */
  by: string | null;
}

export interface OtherMaterials {
  /** Oldest first, as they were added. */
  items: OtherMaterial[];
}

/** "2 × Door hinge", "0.5 × Tube of caulk". */
export function otherMaterialLine(item: Pick<OtherMaterial, 'name' | 'quantity'>): string {
  return `${Number(item.quantity.toFixed(2))} × ${item.name}`;
}
