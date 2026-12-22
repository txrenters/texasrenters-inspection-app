import { z } from 'zod';

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22, with Jobber's Edit visit beside ours: "can we also add
 * checklists and line items? this one is for in app test only"). Kept here
 * and nowhere else: nothing of it is sent to Jobber, and no invoice reads it.
 *
 * A checklist is one of the office's own (`checklists.ts`), attached by its
 * id, as Jobber's "Add Checklist" attaches one of its own.
 */
export const MAX_VISIT_LINE_ITEMS = 50;
export const MAX_VISIT_CHECKLISTS = 20;

export const visitLineItemSchema = z.object({
  name: z.string().trim().min(1, 'Give each line item a name.').max(200),
  description: z.string().trim().max(2000),
  /** Up to two decimals, as Jobber takes them: 1.5 hours of labor. */
  quantity: z
    .number()
    .min(0)
    .max(100_000)
    .refine((value) => Math.abs(Math.round(value * 100) - value * 100) < 1e-6, 'A quantity has at most two decimals.'),
  /** One unit's price in cents: money is never a fraction here. */
  unitPriceCents: z.number().int().min(0).max(100_000_000),
});
export type VisitLineItem = z.infer<typeof visitLineItemSchema>;

/** What Edit visit saves: the checklists by id, and the lines whole. */
export const visitExtrasInputSchema = z.object({
  checklistIds: z
    .array(z.string().uuid())
    .max(MAX_VISIT_CHECKLISTS)
    .refine((ids) => new Set(ids).size === ids.length, 'A checklist is on a visit once.'),
  lineItems: z.array(visitLineItemSchema).max(MAX_VISIT_LINE_ITEMS, `A visit holds at most ${MAX_VISIT_LINE_ITEMS} line items.`),
});
export type VisitExtrasInput = z.infer<typeof visitExtrasInputSchema>;

/** A checklist on a visit: which, its name now, how many questions it asks, and how many are answered. */
export interface VisitChecklist {
  id: string;
  name: string;
  questions: number;
  /** Answers saved on this visit that still stand against the checklist as it is. Absent from a server that keeps none. */
  answered?: number;
}

export interface VisitExtras {
  checklists: VisitChecklist[];
  lineItems: VisitLineItem[];
}

export const NO_VISIT_EXTRAS: VisitExtras = { checklists: [], lineItems: [] };

/** A line's total in cents: its quantity times one unit's price, to the cent. */
export const visitLineTotalCents = (line: Pick<VisitLineItem, 'quantity' | 'unitPriceCents'>): number =>
  Math.round(line.quantity * line.unitPriceCents);

/** Every line's total, added. */
export const visitLinesTotalCents = (lines: readonly Pick<VisitLineItem, 'quantity' | 'unitPriceCents'>[]): number =>
  lines.reduce((sum, line) => sum + visitLineTotalCents(line), 0);
