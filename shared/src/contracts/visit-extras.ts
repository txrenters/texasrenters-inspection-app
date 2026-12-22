import { z } from 'zod';

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22, with Jobber's Edit visit beside ours: "can we also add
 * checklists and line items? this one is for in app test only"). Kept here
 * and nowhere else: nothing of it is sent to Jobber, and no invoice reads it.
 *
 * A checklist is attached by name, as Jobber's "Add Checklist" attaches one
 * of its own. The names are the two Jobber's account has (its Settings >
 * Checklists); what each one asks is not copied here yet, so one attached to
 * a visit says that it is wanted and has nothing to fill in.
 */
export const VISIT_CHECKLISTS = ['Maintenance', 'HVAC Inspection'] as const;
export type VisitChecklistName = (typeof VISIT_CHECKLISTS)[number];

export const MAX_VISIT_LINE_ITEMS = 50;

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

export const visitExtrasSchema = z.object({
  checklists: z
    .array(z.enum(VISIT_CHECKLISTS))
    .refine((names) => new Set(names).size === names.length, 'A checklist is on a visit once.'),
  lineItems: z.array(visitLineItemSchema).max(MAX_VISIT_LINE_ITEMS, `A visit holds at most ${MAX_VISIT_LINE_ITEMS} line items.`),
});
export type VisitExtras = z.infer<typeof visitExtrasSchema>;

export const NO_VISIT_EXTRAS: VisitExtras = { checklists: [], lineItems: [] };

/** A line's total in cents: its quantity times one unit's price, to the cent. */
export const visitLineTotalCents = (line: Pick<VisitLineItem, 'quantity' | 'unitPriceCents'>): number =>
  Math.round(line.quantity * line.unitPriceCents);

/** Every line's total, added. */
export const visitLinesTotalCents = (lines: readonly Pick<VisitLineItem, 'quantity' | 'unitPriceCents'>[]): number =>
  lines.reduce((sum, line) => sum + visitLineTotalCents(line), 0);
