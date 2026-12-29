'use client';

import { otherMaterialLine } from '@texasrenters/shared';

import { formatDateTime } from '@/lib/format';
import { useOtherMaterials } from '@/lib/visit-notes';

/**
 * What the technician used on the job that was not on the truck (the office,
 * 2026-12-29: "if the item is not ont truck at least they can record it"):
 * each item as they typed it on the phone, with how many, who and when. Read
 * only, and no stock: what came off a truck is counted in Inventory.
 *
 * Nothing is drawn for a job with none.
 */
export function OtherMaterialsList({ inspectionId }: { inspectionId: string }) {
  const read = useOtherMaterials(inspectionId);
  const items = read.data?.items;
  if (read.isError)
    return (
      <section aria-label="Items used, not on the truck" className="grid gap-2">
        <h3 className="text-muted-foreground text-xs">Items used, not on the truck</h3>
        <p className="text-muted-foreground text-sm">The items the technician wrote could not be read. Reload the page to try again.</p>
      </section>
    );
  if (!Array.isArray(items) || !items.length) return null;
  return (
    <section aria-label="Items used, not on the truck" className="grid min-w-0 content-start gap-2">
      <h3 className="text-muted-foreground text-xs">Items used, not on the truck</h3>
      <ul className="grid gap-2 text-sm">
        {items.map((item) => (
          <li className="grid gap-0.5" key={item.id}>
            <span className="wrap-anywhere font-medium">{otherMaterialLine(item)}</span>
            {item.note ? <span className="wrap-anywhere">{item.note}</span> : null}
            <span className="text-muted-foreground text-xs">
              {formatDateTime(item.addedAt)}
              {item.by ? ` · ${item.by}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
