import type { Prisma } from '@prisma/client';
import {
  allocateReceived,
  averageCostAfter,
  averageCostCents,
  receiptsForShare,
  type PurchaseOrderStatus,
  type RequisitionLineProgress,
  type RequisitionReceipt,
  type UnpricedArrival,
} from '@texasrenters/shared';

import { shownItem } from './deleted-items';

/**
 * A requisition's lines on live orders, with what has arrived of them
 * (2026-11-30): where each line stands, and what came into stock for it. The
 * office had a requisition reach "Pending Order" and waited for its stock,
 * not knowing it goes up only when goods are received on the order.
 */
export const REQUISITION_ARRIVALS = {
  id: true,
  requisitionLineId: true,
  itemId: true,
  placeId: true,
  quantity: true,
  order: {
    select: {
      id: true,
      number: true,
      status: true,
      shortClosedAt: true,
      // Its shares in the order arrivals go to them: the oldest requisition first, as everywhere else.
      sources: { where: { releasedAt: null }, orderBy: [{ requisition: { createdAt: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true, itemId: true, placeId: true, quantity: true } },
      lines: {
        select: {
          id: true,
          itemId: true,
          placeId: true,
          quantity: true,
          unitPriceCents: true,
          receivedQuantity: true,
          item: { select: { id: true, code: true, name: true, deletedAt: true } },
          // Each receipt of the line, in the order it was posted.
          receiptLines: {
            orderBy: [{ receipt: { createdAt: 'asc' } }, { id: 'asc' }],
            select: {
              id: true,
              quantity: true,
              place: { select: { id: true, name: true } },
              movement: { select: { unitCostCents: true } },
              receipt: { select: { number: true, receivedOn: true, createdAt: true, createdByName: true, reversedAt: true, reverseReason: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.PurchaseOrderSourceSelect;
export type RequisitionArrivalSource = Prisma.PurchaseOrderSourceGetPayload<{ select: typeof REQUISITION_ARRIVALS }>;

/** An order that may still get goods: what a line with no price would bring in at $0.00. */
const STILL_COMING: readonly PurchaseOrderStatus[] = ['DRAFT', 'AWAITING_APPROVAL', 'APPROVED', 'SENT', 'PARTLY_RECEIVED'];

const dayOf = (day: Date) => day.toISOString().slice(0, 10);

/**
 * Where each line stands, what came into stock, and which order lines would
 * bring goods in at $0.00 (2026-11-30). An order line's arrivals go to its
 * requisitions oldest first, receipt by receipt as they were posted; so a
 * row of Into Stock is this requisition's share of one receipt line. A
 * reversed receipt stays, marked, with what it brought this requisition when
 * it was posted; it counts for nothing.
 *
 * `stock` is each item's on hand and value now, everywhere.
 */
export function requisitionArrivals(
  sources: readonly RequisitionArrivalSource[],
  stock: ReadonlyMap<string, { onHand: number; valueCents: number }>,
): { progress: Map<string, RequisitionLineProgress>; intoStock: RequisitionReceipt[]; unpriced: UnpricedArrival[] } {
  const progress = new Map<string, RequisitionLineProgress>();
  const rows: { at: Date; row: RequisitionReceipt }[] = [];
  const unpriced = new Map<string, UnpricedArrival>();
  for (const source of sources) {
    const order = { id: source.order.id, number: source.order.number };
    const same = (one: { itemId: string; placeId: string | null }) => one.itemId === source.itemId && one.placeId === source.placeId;
    const line = source.order.lines.find(same);
    const shares = source.order.sources.filter(same);
    const index = shares.findIndex((share) => share.id === source.id);
    const received = line && index >= 0 ? (allocateReceived(line.receivedQuantity, shares)[index] ?? 0) : 0;
    const finished = Boolean(source.order.shortClosedAt);
    progress.set(source.requisitionLineId, { order, onOrder: source.quantity, received, stillToCome: finished ? 0 : Math.max(0, source.quantity - received) });
    if (!line || index < 0) continue;

    const kept = line.receiptLines.filter((receiptLine) => !receiptLine.receipt.reversedAt);
    const keptShare = receiptsForShare(
      kept.map((receiptLine) => receiptLine.quantity),
      shares,
      index,
    );
    const postedShare = receiptsForShare(
      line.receiptLines.map((receiptLine) => receiptLine.quantity),
      shares,
      index,
    );
    const item = shownItem(line.item);
    line.receiptLines.forEach((receiptLine, at) => {
      const { receipt } = receiptLine;
      const quantity = receipt.reversedAt ? postedShare[at]! : keptShare[kept.indexOf(receiptLine)]!;
      if (!quantity) return;
      rows.push({
        at: receipt.createdAt,
        row: {
          id: receiptLine.id,
          receipt: receipt.number,
          order,
          receivedOn: dayOf(receipt.receivedOn),
          item,
          place: receiptLine.place,
          quantity,
          unitCostCents: receiptLine.movement.unitCostCents,
          by: receipt.createdByName,
          reversed: receipt.reversedAt ? { reason: receipt.reverseReason ?? '', at: receipt.reversedAt.toISOString() } : null,
        },
      });
    });

    const stillToCome = line.quantity - line.receivedQuantity;
    if (line.unitPriceCents === 0 && stillToCome > 0 && !finished && STILL_COMING.includes(source.order.status) && !unpriced.has(line.id)) {
      const now = stock.get(line.itemId) ?? { onHand: 0, valueCents: 0 };
      unpriced.set(line.id, {
        order,
        item: { id: item.id, code: item.code, name: item.name },
        stillToCome,
        averageCostCents: averageCostCents(now.valueCents, now.onHand),
        averageCostAfterCents: averageCostAfter(now, stillToCome, 0),
      });
    }
  }
  const intoStock = rows.sort((one, other) => one.at.getTime() - other.at.getTime() || one.row.receipt.localeCompare(other.row.receipt)).map(({ row }) => row);
  return { progress, intoStock, unpriced: [...unpriced.values()] };
}
