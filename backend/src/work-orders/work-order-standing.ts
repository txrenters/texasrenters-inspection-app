import type { JobberDayWorkOrder } from '@texasrenters/shared';

import { isFinishedServiceStatus } from './work-order-finished';
import { maintenanceStatusOf } from './work-order-maintenance-status';

/** The maintenance app's rule for a work order it sent before anyone approved it (tx-maintenance #20). */
export const SENT_UNAPPROVED = 'sent_unapproved';

/**
 * Where a work order stands, from the hand-off the maintenance app last sent
 * (2026-11-26).
 *
 * **Not approved** only when the maintenance app sent it unapproved -- its
 * rule `sent_unapproved` -- and it still has no `approved_date`. Every other
 * hand-off went through the maintenance app's own approval rules (an
 * emergency, under the threshold, an approval on record or in the owner's
 * messages), so it is approved: ready for the calendar and for auto-assign
 * (the office: "the calendar, that is where we pass the work orders that ...
 * ready to get automated"). The estimate is the work order's `cost_estimate`.
 */
/** The description the maintenance app sent with a work order, from its stored hand-off; null when it sent none. */
export function workOrderDescription(payload: unknown): string | null {
  const said = (payload as { work_order?: { description?: unknown } } | null)?.work_order?.description;
  return typeof said === 'string' && said.trim() ? said.trim() : null;
}

export function workOrderStanding(payload: unknown): JobberDayWorkOrder {
  const handoff = payload as {
    work_order?: {
      approved_date?: unknown;
      cost_estimate?: unknown;
      is_emergency?: unknown;
      status?: unknown;
      service_status?: unknown;
      completed_date?: unknown;
      date_to_enter?: unknown;
      scheduled_end_date?: unknown;
    };
    approval?: { rule?: unknown } | null;
  } | null;
  const order = handoff?.work_order;
  const approvedOnRecord = typeof order?.approved_date === 'string' && order.approved_date.length > 0;
  const sentUnapproved = handoff?.approval?.rule === SENT_UNAPPROVED;
  const estimate = order?.cost_estimate;
  const serviceStatus =
    typeof order?.service_status === 'string' && order.service_status.trim() ? order.service_status.trim() : null;
  return {
    approved: approvedOnRecord || !sentUnapproved,
    estimate: typeof estimate === 'number' && Number.isFinite(estimate) ? estimate : null,
    // The maintenance app's own mark, and nothing else: nothing here decides what an emergency is.
    emergency: order?.is_emergency === true,
    // The maintenance app's own words for where the work is, and whether they mean it is finished (2026-12-08).
    // "Closed" once it has closed the work order, whatever its service status was left at (2026-12-18).
    serviceStatus: maintenanceStatusOf(order),
    finished: isFinishedServiceStatus(serviceStatus) || (typeof order?.completed_date === 'string' && order.completed_date.length > 0),
    requestedDay: requestedDayOf(order?.date_to_enter) ?? requestedDayOf(order?.scheduled_end_date),
  };
}

/** The calendar day of a date the maintenance app sent, as it wrote it; null for none or one that is not a date. */
function requestedDayOf(sent: unknown): string | null {
  if (typeof sent !== 'string' || !sent.trim()) return null;
  const parsed = new Date(sent);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}
