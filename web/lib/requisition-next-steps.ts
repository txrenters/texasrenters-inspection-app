import { formatMoney, type RequisitionDetail, type RequisitionOrder, type VendorBillStatus } from '@texasrenters/shared';

import { formatCount, formatDateTime, formatDay } from '@/lib/format';

/**
 * What happens next on a requisition (2026-11-30): what has been done, whose
 * turn it is now, and what is still to come, naming the one step that puts
 * goods into stock -- Receive goods on the purchase order. The office had
 * PR-00008 reach "Pending Order" and waited for its stock, not knowing a
 * requisition by itself moves none.
 */
export type NextStepState = 'done' | 'now' | 'todo';

export interface NextStep {
  key: string;
  state: NextStepState;
  title: string;
  /** Who does it, when it was done, or what it does. */
  detail?: string;
  /** The orders the step is done on, to open. */
  orders?: { id: string; label: string }[];
  /** The step that puts the goods into stock. */
  stocks?: boolean;
}

export interface NextSteps {
  /** One line on where it stands, in bold on the page. */
  lead: string;
  /** What that means for its stock, or why it ended. */
  more?: string;
  steps: NextStep[];
}

type Requisition = Pick<RequisitionDetail, 'stage' | 'requestedBy' | 'decidedBy' | 'decidedAt' | 'decisionNote' | 'orders' | 'lines' | 'intoStock'>;

const AFTER_APPROVAL = new Set(['PENDING_PROCESSING', 'PENDING_ORDER', 'ORDERED', 'RECEIVED', 'CLOSED']);
const IN_RECEIVING = new Set(['PARTLY_RECEIVED', 'RECEIVED', 'CLOSED']);

const name = (order: Pick<RequisitionOrder, 'number'>) => order.number ?? 'the draft order';
const vendorOf = (order: Pick<RequisitionOrder, 'vendor'>) => order.vendor?.name ?? 'its vendor';
const link = (order: Pick<RequisitionOrder, 'id' | 'number'>) => ({ id: order.id, label: `Open ${name(order)}` });
/** "PO-0031", "PO-0031 and PO-0034", "PO-0031, PO-0034 and PO-0035". */
function names(orders: readonly Pick<RequisitionOrder, 'number'>[]): string {
  const all = orders.map(name);
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? 'its purchase order');
}
const units = (count: number) => `${formatCount(count)} unit${count === 1 ? '' : 's'}`;

/** What the bill payer does next on an order whose goods have all come. */
function billStep(order: RequisitionOrder): string {
  const status: VendorBillStatus | null = order.billStatus ?? null;
  if (!status) return `Enter the vendor's bill on ${name(order)}`;
  if (status === 'HELD') return `The vendor's bill on ${name(order)} does not match: correct it, or approve it with a reason`;
  if (status === 'MATCHED') return `Approve the vendor's bill on ${name(order)}`;
  if (status === 'APPROVED') return `Pay the vendor's bill on ${name(order)}`;
  return `${name(order)} closes once its bill is paid`;
}

export function nextSteps(requisition: Requisition, whoApproves: string): NextSteps {
  const { stage } = requisition;
  if (stage === 'REJECTED') return { lead: 'Rejected: nothing is bought.', more: requisition.decisionNote ?? undefined, steps: [] };
  if (stage === 'CANCELLED') return { lead: 'Cancelled: nothing is bought.', steps: [] };

  const orders = requisition.orders;
  const kept = (requisition.intoStock ?? []).filter((row) => !row.reversed);
  const receivedUnits = kept.reduce((sum, row) => sum + row.quantity, 0);
  const receivedValue = kept.reduce((sum, row) => sum + row.quantity * row.unitCostCents, 0);
  const onOrder = requisition.lines.reduce((sum, line) => sum + (line.progress?.onOrder ?? 0), 0);
  const stillToCome = requisition.lines.reduce((sum, line) => sum + (line.progress?.stillToCome ?? 0), 0);
  // What receiving brings in: each line still to come, or all of it before it is ordered, and where.
  const coming = requisition.lines.flatMap((line) => {
    const count = line.progress ? line.progress.stillToCome : line.quantity;
    return line.item && count > 0 ? [{ text: `${formatCount(count)} × ${line.item.code}`, place: line.place?.name ?? null }] : [];
  });
  const places = [...new Set(coming.map((one) => one.place))];
  const comingText = coming.length ? `${coming.map((one) => one.text).join(', ')}${places.length === 1 && places[0] ? ` into ${places[0]}` : ''}` : null;
  const receiveDetail = `The receiver. This is the step that puts it into stock${comingText ? `: ${comingText}` : ''}.`;

  const steps: NextStep[] = [];

  // Sent for approval, and approved.
  if (stage === 'OPEN' || stage === 'SENT_BACK') {
    steps.push({ key: 'send', state: 'now', title: stage === 'SENT_BACK' ? 'Change it as asked and send it again' : 'Send it for approval', detail: `${requisition.requestedBy.name}, with Send Approval Request.` });
    steps.push({ key: 'approve', state: 'todo', title: 'Approved', detail: whoApproves });
  } else if (stage === 'PENDING_APPROVAL') {
    steps.push({ key: 'approve', state: 'now', title: 'Waiting for approval', detail: whoApproves });
  } else if (AFTER_APPROVAL.has(stage)) {
    steps.push({ key: 'approve', state: 'done', title: 'Approved', detail: [requisition.decidedBy, requisition.decidedAt ? formatDateTime(requisition.decidedAt) : null].filter(Boolean).join(' · ') || undefined });
  }

  // The purchase order, made and approved.
  const drafts = orders.filter((order) => order.status === 'DRAFT');
  const waiting = orders.filter((order) => order.status === 'AWAITING_APPROVAL');
  const approved = orders.filter((order) => order.status !== 'DRAFT' && order.status !== 'AWAITING_APPROVAL');
  if (stage === 'PENDING_PROCESSING' && !drafts.length && !waiting.length) {
    steps.push({ key: 'order', state: 'now', title: 'Make the purchase order', detail: 'A purchaser, with Make Purchase Order here, or on Purchase Orders under Pending Processing.' });
  } else if (drafts.length) {
    steps.push({ key: 'order', state: 'now', title: `Finish ${names(drafts)} and submit it`, detail: 'The purchaser.', orders: drafts.map(link) });
  } else if (waiting.length) {
    steps.push({ key: 'order', state: 'now', title: `${names(waiting)} waits for the purchasing manager's approval`, detail: 'The purchasing manager.', orders: waiting.map(link) });
  } else if (approved.length) {
    const detail = approved.map((order) => [name(order), vendorOf(order), order.approvedBy ? `approved by ${order.approvedBy}${order.approvedAt ? `, ${formatDateTime(order.approvedAt)}` : ''}` : null].filter(Boolean).join(' · ')).join('; ');
    steps.push({ key: 'order', state: 'done', title: 'Purchase order made and approved', detail });
  } else {
    steps.push({ key: 'order', state: 'todo', title: 'Purchase order made', detail: 'A purchaser makes it once it is approved.' });
  }

  // Sent to the vendor: shown once there is an approved order.
  const unsent = approved.filter((order) => order.status === 'APPROVED');
  const ordered = approved.filter((order) => order.status !== 'APPROVED');
  if (unsent.length) {
    steps.push({
      key: 'sent',
      state: 'now',
      title: unsent.length === 1 ? `Send ${name(unsent[0]!)} to ${vendorOf(unsent[0]!)}` : `Send ${names(unsent)} to their vendors`,
      detail: 'The purchaser. Ordered another way, by phone or at the counter? Skip this and receive it when it comes.',
      orders: unsent.map(link),
    });
  } else if (ordered.length && !waiting.length && !drafts.length) {
    const detail = ordered.map((order) => (order.sentAt ? `${name(order)} sent to ${vendorOf(order)} · ${formatDateTime(order.sentAt)}` : `${name(order)} · ${vendorOf(order)}, ordered another way`)).join('; ');
    steps.push({ key: 'sent', state: 'done', title: 'Ordered', detail });
  }

  // Received into stock: the step that moves stock.
  const toReceive = approved.filter((order) => !IN_RECEIVING.has(order.status) || order.status === 'PARTLY_RECEIVED');
  if (stage === 'RECEIVED' || stage === 'CLOSED') {
    const receipts = [...new Map(kept.map((row) => [row.receipt, row.receivedOn])).entries()].map(([receipt, day]) => `${receipt} ${formatDay(day)}`);
    const detail = [receipts.length ? receipts.join(' and ') : null, kept.length ? `${units(receivedUnits)}, ${formatMoney(receivedValue)}` : null, 'listed under Into Stock'].filter(Boolean).join(' · ');
    steps.push({ key: 'receive', state: 'done', title: 'Received into stock', detail, stocks: true });
  } else if (stage === 'ORDERED') {
    const target = toReceive.length ? toReceive : approved;
    steps.push({
      key: 'receive',
      state: 'now',
      title: `Receive goods on ${names(target)} when it arrives`,
      // What is in so far is said above the steps.
      detail: receiveDetail,
      orders: target.map(link),
      stocks: true,
    });
  } else {
    steps.push({ key: 'receive', state: 'todo', title: orders.length ? `Receive goods on ${names(orders)} when it arrives` : 'Receive goods on its purchase order when it arrives', detail: receiveDetail, stocks: true });
  }

  // The bill, then closed.
  if (stage === 'RECEIVED') {
    const open = orders.filter((order) => order.status !== 'CLOSED');
    const first = open[0];
    steps.push({ key: 'bill', state: 'now', title: open.map(billStep).join('; ') || "Enter and pay the vendor's bill", detail: 'The bill payer. The bill is matched against the order and its receipts first.', orders: open.map(link) });
    steps.push({ key: 'closed', state: 'todo', title: 'Closed', detail: first ? 'By itself, once the bill is paid.' : undefined });
  } else if (stage === 'CLOSED') {
    steps.push({ key: 'closed', state: 'done', title: 'Closed', detail: 'Everything arrived and the bill is paid.' });
  } else {
    steps.push({ key: 'closed', state: 'todo', title: 'Closed', detail: orders.length ? `Once the vendor's bill on ${names(orders)} is entered and paid.` : "Once the vendor's bill is entered and paid." });
  }

  return { ...leadOf(requisition, { orders, unsent, waiting, receivedUnits, onOrder, stillToCome, whoApproves, comingText }), steps };
}

function leadOf(
  requisition: Requisition,
  facts: { orders: readonly RequisitionOrder[]; unsent: readonly RequisitionOrder[]; waiting: readonly RequisitionOrder[]; receivedUnits: number; onOrder: number; stillToCome: number; whoApproves: string; comingText: string | null },
): Pick<NextSteps, 'lead' | 'more'> {
  const { orders, unsent, waiting, receivedUnits, onOrder, stillToCome } = facts;
  const nothingYet = 'Nothing from this requisition is in stock yet: stock goes up only when the goods are received on its purchase order.';
  const soFar = receivedUnits ? `${units(receivedUnits)} of ${formatCount(onOrder)} are in stock so far.` : null;
  switch (requisition.stage) {
    case 'OPEN':
      return { lead: 'Not sent for approval yet.', more: nothingYet };
    case 'SENT_BACK':
      return { lead: `Sent back to ${requisition.requestedBy.name} to change.`, more: requisition.decisionNote ?? undefined };
    case 'PENDING_APPROVAL':
      return { lead: 'Waiting for approval.', more: `${facts.whoApproves} decides it.` };
    case 'PENDING_PROCESSING':
      return { lead: 'Approved, waiting for its purchase order.', more: nothingYet };
    case 'PENDING_ORDER': {
      const stock = soFar ?? `Nothing from this requisition is in stock yet: stock goes up only when the goods are received on ${names(orders)}.`;
      if (unsent.length) return { lead: 'Waiting to be sent to the vendor.', more: `${unsent.map((order) => `${name(order)} to ${vendorOf(order)}`).join(' and ')} ${unsent.length === 1 ? 'is' : 'are'} approved (Released) but not sent yet. ${stock}` };
      return { lead: "Waiting for the purchasing manager's approval.", more: `${names(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} to be approved before it is sent. ${stock}` };
    }
    case 'ORDERED':
      return { lead: 'Ordered, waiting for the goods.', more: `${soFar ? `${soFar} ` : ''}${formatCount(stillToCome)} still to come on ${names(orders)}. Stock goes up as they are received there.` };
    case 'RECEIVED': {
      const short = orders.some((order) => order.shortClosed) && receivedUnits < onOrder;
      return {
        lead: short ? 'What will come has arrived and is in stock.' : 'Everything has arrived and is in stock.',
        more: `${short ? `${units(receivedUnits)} of ${formatCount(onOrder)} came; the rest will not arrive. ` : ''}The requisition closes once the vendor's bill on ${names(orders.filter((order) => order.status !== 'CLOSED'))} is paid.`,
      };
    }
    case 'CLOSED':
      return { lead: 'Closed: what was ordered arrived and the bill is paid.', more: receivedUnits ? `${units(receivedUnits)} went into stock, listed under Into Stock.` : undefined };
    default:
      return { lead: '' };
  }
}
