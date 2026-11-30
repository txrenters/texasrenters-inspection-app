import { requisitionArrivals, type RequisitionArrivalSource } from '../src/admin/requisition-arrivals';

/**
 * What a requisition's page reads of its orders (2026-11-30): where each line
 * stands, what came into stock for it receipt by receipt, and an order line
 * with no price still to come.
 */

const FILTER = 'item-filter';
const STORE = 'place-store';

type Receipt = { id: string; quantity: number; number: string; at: string; reversed?: string; costCents?: number };

function source(over: {
  id: string;
  lineId: string;
  quantity: number;
  shares: { id: string; quantity: number }[];
  ordered: number;
  received: number;
  receipts?: Receipt[];
  priceCents?: number;
  status?: string;
  shortClosed?: boolean;
}): RequisitionArrivalSource {
  return {
    id: over.id,
    requisitionLineId: over.lineId,
    itemId: FILTER,
    placeId: STORE,
    quantity: over.quantity,
    order: {
      id: 'order-31',
      number: 'PO-0031',
      status: (over.status ?? 'PARTLY_RECEIVED') as never,
      shortClosedAt: over.shortClosed ? new Date('2026-11-29T15:00:00Z') : null,
      sources: over.shares.map((share) => ({ ...share, itemId: FILTER, placeId: STORE })),
      lines: [
        {
          id: 'order-line-1',
          itemId: FILTER,
          placeId: STORE,
          quantity: over.ordered,
          unitPriceCents: over.priceCents ?? 342,
          receivedQuantity: over.received,
          item: { id: FILTER, code: 'FLT-16251', name: 'Filter 16x25x1', deletedAt: null },
          receiptLines: (over.receipts ?? []).map((receipt) => ({
            id: receipt.id,
            quantity: receipt.quantity,
            place: { id: STORE, name: 'Office Storeroom' },
            movement: { unitCostCents: receipt.costCents ?? 342 },
            receipt: {
              number: receipt.number,
              receivedOn: new Date(`${receipt.at.slice(0, 10)}T00:00:00Z`),
              createdAt: new Date(receipt.at),
              createdByName: 'Sample Receiver',
              reversedAt: receipt.reversed ? new Date('2026-11-29T16:00:00Z') : null,
              reverseReason: receipt.reversed ?? null,
            },
          })),
        },
      ],
    },
  };
}

const none = new Map<string, { onHand: number; valueCents: number }>();

describe('a requisition reading its orders', () => {
  it("gives it its share of each receipt, the oldest requisition first, as the order's arrivals go", () => {
    // PR-00012 asked 12 and this one 24 of one order line; 20 came, then 16.
    const { progress, intoStock } = requisitionArrivals(
      [
        source({
          id: 'mine',
          lineId: 'line-1',
          quantity: 24,
          shares: [
            { id: 'older', quantity: 12 },
            { id: 'mine', quantity: 24 },
          ],
          ordered: 36,
          received: 36,
          status: 'RECEIVED',
          receipts: [
            { id: 'receipt-line-1', quantity: 20, number: 'RCV-0012', at: '2026-11-27T15:00:00Z' },
            { id: 'receipt-line-2', quantity: 16, number: 'RCV-0014', at: '2026-11-28T15:00:00Z' },
          ],
        }),
      ],
      none,
    );
    expect(progress.get('line-1')).toEqual({ order: { id: 'order-31', number: 'PO-0031' }, onOrder: 24, received: 24, stillToCome: 0 });
    expect(intoStock.map((row) => [row.receipt, row.quantity, row.receivedOn, row.unitCostCents, row.reversed])).toEqual([
      ['RCV-0012', 8, '2026-11-27', 342, null],
      ['RCV-0014', 16, '2026-11-28', 342, null],
    ]);
  });

  it('keeps a reversed receipt, marked, with what it brought when posted, and counts only what is still in', () => {
    const { progress, intoStock } = requisitionArrivals(
      [
        source({
          id: 'mine',
          lineId: 'line-1',
          quantity: 12,
          shares: [{ id: 'mine', quantity: 12 }],
          ordered: 12,
          received: 10,
          receipts: [
            { id: 'receipt-line-1', quantity: 10, number: 'RCV-0012', at: '2026-11-27T15:00:00Z', reversed: 'Counted twice' },
            { id: 'receipt-line-2', quantity: 10, number: 'RCV-0014', at: '2026-11-28T15:00:00Z' },
          ],
        }),
      ],
      none,
    );
    expect(progress.get('line-1')).toMatchObject({ received: 10, stillToCome: 2 });
    expect(intoStock.map((row) => [row.receipt, row.quantity, row.reversed?.reason ?? null])).toEqual([
      ['RCV-0012', 10, 'Counted twice'],
      ['RCV-0014', 10, null],
    ]);
  });

  it('has nothing still to come once the order is finished short', () => {
    const { progress, unpriced } = requisitionArrivals(
      [source({ id: 'mine', lineId: 'line-1', quantity: 24, shares: [{ id: 'mine', quantity: 24 }], ordered: 24, received: 10, priceCents: 0, status: 'RECEIVED', shortClosed: true })],
      none,
    );
    expect(progress.get('line-1')).toMatchObject({ onOrder: 24, received: 10, stillToCome: 0 });
    expect(unpriced).toEqual([]);
  });

  it("warns once an order line, with no price and still to come, and says what it does to the item's average cost", () => {
    // Two lines of one requisition on the same order line: one warning, for all that is still to come of it.
    const shares = [
      { id: 'first', quantity: 600 },
      { id: 'second', quantity: 400 },
    ];
    const stock = new Map([[FILTER, { onHand: 1_000, valueCents: 342_000 }]]);
    const { progress, unpriced } = requisitionArrivals(
      [
        source({ id: 'first', lineId: 'line-1', quantity: 600, shares, ordered: 1_000, received: 0, priceCents: 0, status: 'APPROVED' }),
        source({ id: 'second', lineId: 'line-2', quantity: 400, shares, ordered: 1_000, received: 0, priceCents: 0, status: 'APPROVED' }),
      ],
      stock,
    );
    expect([progress.get('line-1')?.stillToCome, progress.get('line-2')?.stillToCome]).toEqual([600, 400]);
    expect(unpriced).toEqual([{ order: { id: 'order-31', number: 'PO-0031' }, item: { id: FILTER, code: 'FLT-16251', name: 'Filter 16x25x1' }, stillToCome: 1_000, averageCostCents: 342, averageCostAfterCents: 171 }]);
  });

  it('gives no warning for a line with a price, or one that has all come', () => {
    const priced = requisitionArrivals([source({ id: 'mine', lineId: 'line-1', quantity: 5, shares: [{ id: 'mine', quantity: 5 }], ordered: 5, received: 0, status: 'SENT' })], none);
    const came = requisitionArrivals([source({ id: 'mine', lineId: 'line-1', quantity: 5, shares: [{ id: 'mine', quantity: 5 }], ordered: 5, received: 5, priceCents: 0, status: 'RECEIVED' })], none);
    expect([priced.unpriced, came.unpriced]).toEqual([[], []]);
  });
});
