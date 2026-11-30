import { describe, expect, it } from 'vitest';

import { allocateReceived, formatTaxRate, orderSubmitProblem, orderTaxCents, orderTotals, purchaseOrderNumber, receiptsForShare } from '../src/contracts/purchase-orders';
import { REQUISITION_STAGE_LABEL, orderGroups, requisitionNumber, requisitionStage, requisitionSubmitProblem, requisitionTotalCents, zeroPriceEffect } from '../src/contracts/purchasing';
import { departmentRefusal } from '../src/contracts/purchasing-roles';
import { DEFAULT_PAGE_LAYOUT } from '../src/contracts/purchasing-page';
import { DEFAULT_FILE_RULES, stepsFromLimit } from '../src/contracts/purchasing-setup';

// Purchase requisitions, phase 2 (2026-11-19). Every figure invented.
// The office before Purchasing Setup: $500.00, and two quotes above it, read as two steps.
const SETTINGS = { steps: stepsFromLimit(50000, 2), files: DEFAULT_FILE_RULES, page: DEFAULT_PAGE_LAYOUT };
const quotesAbove = (quotes: number) => ({ ...SETTINGS, steps: stepsFromLimit(50000, quotes) });
const line = (quantity: number, estimatedUnitCostCents: number) => ({ quantity, estimatedUnitCostCents });
const quote = (chosen: boolean) => ({ chosen });

describe('a requisition\'s number', () => {
  // Five digits since 2026-11-20, as NAV writes them (PR-00000).
  it('is PR- and at least five digits', () => {
    expect(requisitionNumber(1)).toBe('PR-00001');
    expect(requisitionNumber(12)).toBe('PR-00012');
    expect(requisitionNumber(12345)).toBe('PR-12345');
    expect(requisitionNumber(123456)).toBe('PR-123456');
  });
});

describe('what it comes to', () => {
  it('is each quantity at its estimated cost, added up', () => {
    expect(requisitionTotalCents([line(36, 390), line(48, 360), line(24, 185)])).toBe(35760);
    expect(requisitionTotalCents([])).toBe(0);
  });
});

describe('whether it can be submitted', () => {
  const ready = { xeroTenantId: 'tenant-thmp', reason: 'Filters are out.', lines: [line(36, 390)], quotes: [] as { chosen: boolean }[] };

  // The reason is optional since 2026-11-20: it sits under "Show more fields" on the NAV-style page.
  it('needs something asked for, and no reason', () => {
    expect(requisitionSubmitProblem(ready, SETTINGS)).toBeNull();
    expect(requisitionSubmitProblem({ ...ready, reason: '  ' }, SETTINGS)).toBeNull();
    expect(requisitionSubmitProblem({ ...ready, lines: [] }, SETTINGS)).toBe('Add at least one item.');
  });

  it('needs one of its quotes chosen, when it has any', () => {
    expect(requisitionSubmitProblem({ ...ready, quotes: [quote(false)] }, SETTINGS)).toBe('Mark one quote as the chosen one.');
    expect(requisitionSubmitProblem({ ...ready, quotes: [quote(true), quote(true)] }, SETTINGS)).toBe('Mark one quote as the chosen one.');
    expect(requisitionSubmitProblem({ ...ready, quotes: [quote(true)] }, SETTINGS)).toBeNull();
  });

  it('needs the office\'s number of quotes only above the limit', () => {
    const large = { ...ready, lines: [line(40, 1530)] };
    expect(requisitionSubmitProblem({ ...ready, lines: [line(1, 50000)] }, SETTINGS)).toBeNull();
    expect(requisitionSubmitProblem(large, SETTINGS)).toBe('At this amount, 2 quotes are needed.');
    expect(requisitionSubmitProblem({ ...large, quotes: [quote(true)] }, quotesAbove(1))).toBeNull();
    expect(requisitionSubmitProblem(large, quotesAbove(1))).toBe('At this amount, 1 quote is needed.');
    expect(requisitionSubmitProblem({ ...large, quotes: [quote(true), quote(false)] }, SETTINGS)).toBeNull();
    expect(requisitionSubmitProblem(large, quotesAbove(0))).toBeNull();
  });

  // Purchasing Setup, 2026-11-20: each step says its own quotes; and above an amount, a file must be attached.
  it('needs the quotes of the step its amount falls in, and the quote attached above the amount the office set', () => {
    const steps = [
      { upToCents: 50000, approver: 'ANY_APPROVER' as const, quotesNeeded: 0, reminderDays: 1 },
      { upToCents: 500000, approver: 'ANY_APPROVER' as const, quotesNeeded: 1, reminderDays: 1 },
      { upToCents: null, approver: 'ANY_AMOUNT' as const, quotesNeeded: 2, reminderDays: 2 },
    ];
    const settings = { steps, files: { ...DEFAULT_FILE_RULES, quoteFileAboveCents: 50000 }, page: DEFAULT_PAGE_LAYOUT };
    const middle = { ...ready, lines: [line(10, 10000)] };
    expect(requisitionSubmitProblem(ready, settings)).toBeNull();
    expect(requisitionSubmitProblem(middle, settings)).toBe('At this amount, 1 quote is needed.');
    expect(requisitionSubmitProblem({ ...middle, quotes: [quote(true)] }, settings)).toBe('Above $500.00, attach the quote before sending it.');
    expect(requisitionSubmitProblem({ ...middle, quotes: [quote(true)], files: [{}] }, settings)).toBeNull();
    expect(requisitionSubmitProblem({ ...ready, lines: [line(1, 500001)], quotes: [quote(true)], files: [{}] }, settings)).toBe('At this amount, 2 quotes are needed.');
  });
});

describe('a purchase order', () => {
  it('is numbered PO- and at least four digits', () => {
    expect(purchaseOrderNumber(9)).toBe('PO-0009');
    expect(purchaseOrderNumber(12345)).toBe('PO-12345');
  });

  it('adds its lines up and puts the sales tax on top, to the cent', () => {
    const lines = [{ quantity: 36, unitPriceCents: 390 }, { quantity: 24, unitPriceCents: 185 }];
    expect(orderTotals(lines, 825)).toEqual({ subtotalCents: 18480, taxCents: 1525, totalCents: 20005 });
    expect(orderTotals(lines, 0)).toEqual({ subtotalCents: 18480, taxCents: 0, totalCents: 18480 });
    expect(orderTaxCents(49920, 825)).toBe(4118);
  });

  it('says its tax rate as the office writes one', () => {
    expect(formatTaxRate(825)).toBe('8.25%');
    expect(formatTaxRate(800)).toBe('8%');
    expect(formatTaxRate(850)).toBe('8.5%');
    expect(formatTaxRate(0)).toBe('0%');
  });

  it('needs its vendor and a line before it is submitted', () => {
    expect(orderSubmitProblem({ vendorId: null, lines: [{}] })).toBe('Choose the vendor.');
    expect(orderSubmitProblem({ vendorId: 'v', lines: [] })).toBe('An order needs at least one line.');
    expect(orderSubmitProblem({ vendorId: 'v', lines: [{}] })).toBeNull();
  });
});

describe('how a requisition becomes purchase orders (2026-11-20)', () => {
  const at = (itemId: string | null, vendorId: string | null) => ({ itemId, vendorId });

  it('makes one order a vendor, in the order of each vendor first line', () => {
    const groups = orderGroups([at('filter', 'alamo'), at('battery', 'hill'), at('glue', 'alamo')], null);
    expect(groups.map((group) => [group.vendorId, group.lines.map((one) => one.itemId)])).toEqual([
      ['alamo', ['filter', 'glue']],
      ['hill', ['battery']],
    ]);
  });

  it('sends a line naming no vendor to the chosen quote, else to one order waiting for a vendor, and orders no line without an item', () => {
    expect(orderGroups([at('filter', null), at('battery', 'alamo')], 'hill').map((group) => group.vendorId)).toEqual(['hill', 'alamo']);
    expect(orderGroups([at('filter', null), at('battery', null)], null)).toEqual([{ vendorId: null, lines: [at('filter', null), at('battery', null)] }]);
    expect(orderGroups([at(null, 'hill')], null)).toEqual([]);
  });
});

// 2026-11-21, the office: a requisition reads as NAV's, from its own status and its orders'.

describe("a requisition's stage", () => {
  it('goes Open, Pending Approval, Pending Processing, Pending Order, Ordered, Received, Closed', () => {
    const said = (status: Parameters<typeof requisitionStage>[0], orders: Parameters<typeof requisitionStage>[1] = []) => REQUISITION_STAGE_LABEL[requisitionStage(status, orders)];
    expect(said('DRAFT')).toBe('Open');
    expect(said('SUBMITTED')).toBe('Pending Approval');
    expect(said('APPROVED')).toBe('Pending Processing');
    // An order still a draft is the purchaser's still; one waiting for the purchasing manager, or released and not sent, is Pending Order.
    expect(said('ORDERED', ['DRAFT', 'SENT'])).toBe('Pending Processing');
    expect(said('ORDERED', ['AWAITING_APPROVAL', 'SENT'])).toBe('Pending Order');
    expect(said('ORDERED', ['APPROVED'])).toBe('Pending Order');
    expect(said('ORDERED', ['SENT', 'PARTLY_RECEIVED', 'CANCELLED'])).toBe('Ordered');
    expect(said('ORDERED', ['RECEIVED', 'CLOSED'])).toBe('Received');
    expect(said('CLOSED', ['CLOSED'])).toBe('Closed');
    expect(said('SENT_BACK')).toBe('Sent Back');
    expect(said('REJECTED')).toBe('Rejected');
  });
});

describe("an approver's departments", () => {
  it('approve only their own, choosing one first; an approver of every department approves any', () => {
    expect(departmentRefusal({ departments: null }, null)).toBeNull();
    expect(departmentRefusal({ departments: ['maint'] }, 'maint')).toBeNull();
    expect(departmentRefusal({ departments: ['maint'] }, 'hvac')).toBe("You approve only for your own departments, and this is another department's.");
    expect(departmentRefusal({ departments: ['maint'] }, null)).toBe('You approve only for your own departments: its department is to be chosen first.');
  });
});

describe('one order from several requisitions (2026-11-23)', () => {
  it('gives what arrives of a line to its requisitions, the oldest first', () => {
    const shares = [{ quantity: 12 }, { quantity: 24 }, { quantity: 6 }];
    expect(allocateReceived(0, shares)).toEqual([0, 0, 0]);
    expect(allocateReceived(20, shares)).toEqual([12, 8, 0]);
    expect(allocateReceived(42, shares)).toEqual([12, 24, 6]);
    // Never more than each asked, and never less than none.
    expect(allocateReceived(50, shares)).toEqual([12, 24, 6]);
    expect(allocateReceived(-3, shares)).toEqual([0, 0, 0]);
  });

  // 2026-11-30: a requisition's Into Stock is its share of each receipt.
  it('tells which receipts brought each share, as the arrivals were given out', () => {
    const shares = [{ quantity: 12 }, { quantity: 24 }, { quantity: 6 }];
    // 20, then 16, then 6 came.
    expect(receiptsForShare([20, 16, 6], shares, 0)).toEqual([12, 0, 0]);
    expect(receiptsForShare([20, 16, 6], shares, 1)).toEqual([8, 16, 0]);
    expect(receiptsForShare([20, 16, 6], shares, 2)).toEqual([0, 0, 6]);
    // Each share's receipts add up to what allocateReceived gives it.
    const given = allocateReceived(30, shares);
    shares.forEach((_, index) => expect(receiptsForShare([20, 10], shares, index).reduce((sum, quantity) => sum + quantity, 0)).toBe(given[index]));
    // More than was asked for goes to nobody; a share not on the line gets nothing.
    expect(receiptsForShare([50], shares, 2)).toEqual([6]);
    expect(receiptsForShare([20], shares, 5)).toEqual([0]);
  });

  it('says what goods with no price do to the average cost', () => {
    expect(zeroPriceEffect('FLT-0001', 1_000, 500, 333)).toBe("Received like this, 1,000 come into stock at $0.00, and FLT-0001's average cost falls from $5.00 to $3.33.");
    // Nothing on hand to pull down, or nothing to fall from.
    expect(zeroPriceEffect('FLT-0001', 12, null, 0)).toBe('Received like this, 12 come into stock at $0.00.');
    expect(zeroPriceEffect('FLT-0001', 12, 0, 0)).toBe('Received like this, 12 come into stock at $0.00.');
  });

  it('calls a requisition Received once all of its share has arrived, though its order waits for others', () => {
    expect(requisitionStage('ORDERED', ['PARTLY_RECEIVED'])).toBe('ORDERED');
    expect(requisitionStage('ORDERED', ['PARTLY_RECEIVED'], true)).toBe('RECEIVED');
    // Not before its order is out, and not while some of it is still to order.
    expect(requisitionStage('ORDERED', ['DRAFT'], true)).toBe('PENDING_PROCESSING');
    expect(requisitionStage('APPROVED', ['SENT'], true)).toBe('PENDING_PROCESSING');
  });
});
