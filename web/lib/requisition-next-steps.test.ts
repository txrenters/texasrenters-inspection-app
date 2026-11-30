import type { RequisitionDetail, RequisitionLine, RequisitionOrder, RequisitionReceipt } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import { nextSteps } from './requisition-next-steps';

/** What happens next on a requisition (2026-11-30). Every item, person, vendor and price invented. */

type Requisition = Parameters<typeof nextSteps>[0];

const line = (over: Partial<RequisitionLine> = {}): RequisitionLine => ({
  id: 'line-1',
  item: { id: 'item-filter', code: 'FLT-16251', name: 'Filter 16x25x1', unit: 'pcs' },
  description: 'Filter 16x25x1',
  quantity: 1_000,
  estimatedUnitCostCents: 0,
  lineType: null,
  place: { id: 'place-store', code: 'OFFICE-STOREROOM', name: 'Office Storeroom' },
  expectedOn: null,
  vendor: null,
  department: null,
  notes: null,
  onHand: 1_000,
  reorderLevel: 1_000,
  progress: null,
  ...over,
});
const order = (over: Partial<RequisitionOrder> = {}): RequisitionOrder => ({
  id: 'order-34',
  number: 'PO-0034',
  status: 'APPROVED',
  vendor: { id: 'vendor-hill', number: 'V-00003', name: 'Hill Country Supply' },
  sentAt: null,
  approvedBy: 'Pat Example',
  approvedAt: '2026-11-25T19:48:00.000Z',
  billStatus: null,
  shortClosed: false,
  ...over,
});
const receipt = (over: Partial<RequisitionReceipt> = {}): RequisitionReceipt => ({
  id: 'receipt-line-1',
  receipt: 'RCV-0012',
  order: { id: 'order-34', number: 'PO-0034' },
  receivedOn: '2026-11-27',
  item: { id: 'item-filter', code: 'FLT-16251', name: 'Filter 16x25x1' },
  place: { id: 'place-store', name: 'Office Storeroom' },
  quantity: 1_000,
  unitCostCents: 342,
  by: 'Sample Receiver',
  reversed: null,
  ...over,
});
const requisition = (over: Partial<Requisition> = {}): Requisition => ({
  stage: 'PENDING_ORDER',
  requestedBy: { id: 'user-asker', name: 'Sample Requester', code: 'SREQUESTER' },
  decidedBy: 'Sample Approver',
  decidedAt: '2026-11-25T19:47:00.000Z',
  decisionNote: null,
  orders: [order()],
  lines: [line({ progress: { order: { id: 'order-34', number: 'PO-0034' }, onOrder: 1_000, received: 0, stillToCome: 1_000 } })],
  intoStock: [],
  ...over,
});
const states = (steps: ReturnType<typeof nextSteps>['steps']) => steps.map((step) => [step.key, step.state]);

describe('what happens next on a requisition', () => {
  // PR-00008 on 2026-11-30: approved, its order Released, nothing received, nothing in stock.
  it('waits to be sent to the vendor, and says nothing is in stock until it is received on the order', () => {
    const next = nextSteps(requisition(), 'An approver of MAINT');

    expect(next.lead).toBe('Waiting to be sent to the vendor.');
    expect(next.more).toBe('PO-0034 to Hill Country Supply is approved (Released) but not sent yet. Nothing from this requisition is in stock yet: stock goes up only when the goods are received on PO-0034.');
    expect(states(next.steps)).toEqual([
      ['approve', 'done'],
      ['order', 'done'],
      ['sent', 'now'],
      ['receive', 'todo'],
      ['closed', 'todo'],
    ]);
    const sent = next.steps.find((step) => step.key === 'sent')!;
    expect(sent).toMatchObject({ title: 'Send PO-0034 to Hill Country Supply', orders: [{ id: 'order-34', label: 'Open PO-0034' }] });
    expect(sent.detail).toMatch(/Ordered another way, by phone or at the counter\? Skip this and receive it when it comes\./);
    expect(next.steps.find((step) => step.key === 'receive')).toMatchObject({
      title: 'Receive goods on PO-0034 when it arrives',
      detail: 'The receiver. This is the step that puts it into stock: 1,000 × FLT-16251 into Office Storeroom.',
      stocks: true,
    });
    expect(next.steps.find((step) => step.key === 'order')!.detail).toMatch(/^PO-0034 · Hill Country Supply · approved by Pat Example, /);
  });

  it("waits for the purchasing manager while the order is waiting for approval", () => {
    const next = nextSteps(requisition({ orders: [order({ status: 'AWAITING_APPROVAL', approvedBy: null, approvedAt: null })] }), 'An approver');
    expect(next.lead).toBe("Waiting for the purchasing manager's approval.");
    expect(next.steps.find((step) => step.key === 'order')).toMatchObject({ state: 'now', title: "PO-0034 waits for the purchasing manager's approval" });
    expect(next.steps.some((step) => step.key === 'sent')).toBe(false);
  });

  it('is received once sent, saying what is in stock so far', () => {
    const next = nextSteps(
      requisition({
        stage: 'ORDERED',
        orders: [order({ status: 'PARTLY_RECEIVED', sentAt: '2026-11-25T20:00:00.000Z' })],
        lines: [line({ progress: { order: { id: 'order-34', number: 'PO-0034' }, onOrder: 1_000, received: 400, stillToCome: 600 } })],
        intoStock: [receipt({ quantity: 400 })],
      }),
      'An approver',
    );
    expect(next.lead).toBe('Ordered, waiting for the goods.');
    expect(next.more).toBe('400 units of 1,000 are in stock so far. 600 still to come on PO-0034. Stock goes up as they are received there.');
    expect(states(next.steps)).toEqual([
      ['approve', 'done'],
      ['order', 'done'],
      ['sent', 'done'],
      ['receive', 'now'],
      ['closed', 'todo'],
    ]);
    expect(next.steps.find((step) => step.key === 'receive')!.detail).toBe('The receiver. This is the step that puts it into stock: 600 × FLT-16251 into Office Storeroom.');
  });

  it("names an order received without being sent from the console as ordered another way", () => {
    const next = nextSteps(
      requisition({ stage: 'RECEIVED', orders: [order({ status: 'RECEIVED', sentAt: null })], intoStock: [receipt()], lines: [line({ progress: { order: { id: 'order-34', number: 'PO-0034' }, onOrder: 1_000, received: 1_000, stillToCome: 0 } })] }),
      'An approver',
    );
    expect(next.steps.find((step) => step.key === 'sent')).toMatchObject({ state: 'done', title: 'Ordered', detail: 'PO-0034 · Hill Country Supply, ordered another way' });
  });

  it("once everything is in, is the bill payer's: enter, approve or pay the bill, then it closes by itself", () => {
    const received = (billStatus: RequisitionOrder['billStatus']) =>
      nextSteps(
        requisition({
          stage: 'RECEIVED',
          orders: [order({ status: 'RECEIVED', sentAt: '2026-11-24T15:00:00.000Z', billStatus })],
          lines: [line({ progress: { order: { id: 'order-34', number: 'PO-0034' }, onOrder: 1_000, received: 1_000, stillToCome: 0 } })],
          intoStock: [receipt({ quantity: 600 }), receipt({ id: 'receipt-line-2', receipt: 'RCV-0014', receivedOn: '2026-11-28', quantity: 400 }), receipt({ id: 'receipt-line-3', receipt: 'RCV-0013', quantity: 50, reversed: { reason: 'Counted twice', at: '2026-11-27T20:00:00.000Z' } })],
        }),
        'An approver',
      );
    const next = received(null);
    expect(next.lead).toBe('Everything has arrived and is in stock.');
    expect(next.more).toBe("The requisition closes once the vendor's bill on PO-0034 is paid.");
    expect(states(next.steps)).toEqual([
      ['approve', 'done'],
      ['order', 'done'],
      ['sent', 'done'],
      ['receive', 'done'],
      ['bill', 'now'],
      ['closed', 'todo'],
    ]);
    // A reversed receipt counts for nothing.
    expect(next.steps.find((step) => step.key === 'receive')!.detail).toMatch(/^RCV-0012 .+ and RCV-0014 .+ · 1,000 units, \$3,420\.00 · listed under Into Stock$/);
    expect(next.steps.find((step) => step.key === 'bill')!.title).toBe("Enter the vendor's bill on PO-0034");
    expect(received('HELD').steps.find((step) => step.key === 'bill')!.title).toBe("The vendor's bill on PO-0034 does not match: correct it, or approve it with a reason");
    expect(received('MATCHED').steps.find((step) => step.key === 'bill')!.title).toBe("Approve the vendor's bill on PO-0034");
    expect(received('APPROVED').steps.find((step) => step.key === 'bill')!.title).toBe("Pay the vendor's bill on PO-0034");
  });

  it('says what came when the rest will not arrive', () => {
    const next = nextSteps(
      requisition({
        stage: 'RECEIVED',
        orders: [order({ status: 'RECEIVED', sentAt: '2026-11-24T15:00:00.000Z', shortClosed: true })],
        lines: [line({ progress: { order: { id: 'order-34', number: 'PO-0034' }, onOrder: 1_000, received: 700, stillToCome: 0 } })],
        intoStock: [receipt({ quantity: 700 })],
      }),
      'An approver',
    );
    expect(next.lead).toBe('What will come has arrived and is in stock.');
    expect(next.more).toBe("700 units of 1,000 came; the rest will not arrive. The requisition closes once the vendor's bill on PO-0034 is paid.");
  });

  it('is done once closed', () => {
    const next = nextSteps(requisition({ stage: 'CLOSED', orders: [order({ status: 'CLOSED', sentAt: '2026-11-24T15:00:00.000Z', billStatus: 'PAID' })], intoStock: [receipt()] }), 'An approver');
    expect(next.lead).toBe('Closed: what was ordered arrived and the bill is paid.');
    expect(next.steps.every((step) => step.state === 'done')).toBe(true);
  });

  it("before an order: whose turn it is, from sending it to making the order", () => {
    const before = (stage: RequisitionDetail['stage']) => nextSteps(requisition({ stage, orders: [], lines: [line({ quantity: 36 })], decidedBy: stage === 'PENDING_PROCESSING' ? 'Sample Approver' : null }), 'An approver of MAINT');

    const open = before('OPEN');
    expect(open.lead).toBe('Not sent for approval yet.');
    expect(open.steps[0]).toMatchObject({ key: 'send', state: 'now', title: 'Send it for approval', detail: 'Sample Requester, with Send Approval Request.' });
    expect(open.steps.find((step) => step.key === 'receive')).toMatchObject({ state: 'todo', detail: 'The receiver. This is the step that puts it into stock: 36 × FLT-16251 into Office Storeroom.' });

    const waiting = before('PENDING_APPROVAL');
    expect(waiting).toMatchObject({ lead: 'Waiting for approval.', more: 'An approver of MAINT decides it.' });
    expect(waiting.steps[0]).toMatchObject({ key: 'approve', state: 'now', detail: 'An approver of MAINT' });

    const processing = before('PENDING_PROCESSING');
    expect(processing.lead).toBe('Approved, waiting for its purchase order.');
    expect(processing.steps.find((step) => step.key === 'order')).toMatchObject({ state: 'now', title: 'Make the purchase order' });
  });

  it('says why nothing is bought once rejected or cancelled, and has no steps', () => {
    expect(nextSteps(requisition({ stage: 'REJECTED', decisionNote: 'We have enough.' }), 'An approver')).toEqual({ lead: 'Rejected: nothing is bought.', more: 'We have enough.', steps: [] });
    expect(nextSteps(requisition({ stage: 'CANCELLED' }), 'An approver')).toEqual({ lead: 'Cancelled: nothing is bought.', steps: [] });
  });
});
