import { z } from 'zod';

import { phoneCatalogSchema } from './phone-catalog-schema';

/**
 * What the server answers for a job's materials (2026-11-19, phase 7).
 *
 * Every field the screen reads is named here: a schema drops what it does not
 * name, and what is dropped here is gone from the screen and from the copy
 * kept for when there is no signal. The value survives parse, JSON and parse
 * again (tests/job-stock.test.ts), because that is how the kept copy is read.
 */
const itemSchema = z.object({ itemId: z.string(), code: z.string(), name: z.string(), unit: z.string(), quantity: z.number() });

export const jobStockSchema = z.object({
  places: z.array(z.object({ id: z.string(), name: z.string() })),
  stock: z.array(itemSchema.extend({ placeId: z.string() })),
  slips: z.array(
    z.object({
      id: z.string(),
      number: z.string(),
      kind: z.enum(['WITHDRAWAL', 'RETURN']),
      at: z.string(),
      place: z.string(),
      // 2026-11-24: the truck, so what was taken from one goes back only into it. A server older than this sends none.
      placeId: z.string().nullable().default(null),
      reversed: z.boolean(),
      // 2026-12-15: the numbered stickers scanned for each line. None from an older server, or for a line typed.
      lines: z.array(itemSchema.extend({ pieces: z.array(z.number()).default([]) })),
      // 2026-12-14: the phone's own key for a slip it recorded, so one the phone still holds is not counted twice. Null for the office's, and from an older server.
      clientRequestId: z.string().nullable().default(null),
    }),
  ),
  taken: z.array(itemSchema),
  // 2026-11-24: a search finds an item with none in the truck, and a scan tells a code that is no item from one not in the truck.
  catalog: phoneCatalogSchema,
});
