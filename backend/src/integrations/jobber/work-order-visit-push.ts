import { InspectionSource, InspectionStatus, JobberOutboundKind, JobberOutboundStatus, type Prisma } from '@prisma/client';

import { DONE_INSPECTION_STATUSES } from '../../common/inspection-done';
import type { PrismaService } from '../../common/prisma.service';

import { getJobberConfig } from './jobber.config';

/**
 * A work order given a technician and a day here is given them in Jobber too
 * (the office, 2026-12-18, shown one on Moses's day that read "Not booked in
 * Jobber": "just sync to jobber, like we everything we do in inspection app it
 * should also go to jobber ... not booked in jobber should be not like that
 * because we are syncingn unless there is an sync error").
 *
 * It reverses 2026-12-10's "do not send the assigned to the jobber first",
 * which is why an assignment from the Schedule's suggestions stayed here and
 * Jobber's job kept no day.
 *
 * The maintenance app made the work order's Jobber job. What is owed is that
 * job's visit on the work order's day, with its technician: the visit Jobber
 * already has still to do is moved and given the person; a job with none gets
 * one. Queued in the transaction that made the change (`JobberOutboundTask`),
 * so "assigned here" and "Jobber will be told" are one fact, and sent by the
 * outbound worker, which retries and keeps Jobber's refusal for the card.
 *
 * Coming back is the sync's, unchanged: it stores the visit, and
 * `followWorkOrders` names the work order on it.
 */

type Client = Prisma.TransactionClient | PrismaService;

/** The same switches a job sent from the Schedule obeys: its own `live`, the sync, and booking. */
export const workOrderSendOff = (config = getJobberConfig()): string | null =>
  config.scheduleEdits === 'live' && config.syncEnabled && config.bookingEnabled
    ? null
    : 'Sending to Jobber from the Schedule is switched off on this server.';

export const WORK_ORDER_GUARDED =
  'For now work is sent to Jobber from here only for the person the live test is for. Book this one in Jobber, or lift the test.';

/**
 * The job's visits, read from Jobber at the moment of sending: the sync keeps
 * only visits on a day inside its window, and the one that matters here is
 * most often the visit with no day at all. `job(id:)`, `Job.title`,
 * `Job.visits`, `Visit.isComplete` and `Visit.startAt` are all read elsewhere.
 */
export const WORK_ORDER_JOB_VISITS_QUERY = `
  query WorkOrderJobVisits($id: EncodedId!) {
    job(id: $id) {
      title
      visits(first: 50) {
        nodes {
          id
          isComplete
          startAt
        }
      }
    }
  }
`;

export interface JobVisitNode {
  id: string;
  isComplete?: boolean | null;
  startAt?: string | null;
}

/**
 * The visit of its Jobber job a work order's day and technician go on, or
 * null when one has to be made.
 *
 * The one an earlier send used, while it is still to do. Else the visit with
 * no day -- what a job made "to schedule later" holds, and what Jobber's
 * Unscheduled list shows -- else the earliest still to do. A finished visit is
 * never moved: a job whose visits are all done gets a new one, a return trip.
 */
export function visitForWorkOrder(nodes: readonly JobVisitNode[], used: string | null): JobVisitNode | null {
  const toDo = nodes.filter((node) => node && typeof node.id === 'string' && !node.isComplete);
  const again = used ? toDo.find((node) => node.id === used) : undefined;
  if (again) return again;
  const byId = (left: JobVisitNode, right: JobVisitNode) => left.id.localeCompare(right.id);
  const noDay = toDo.filter((node) => !node.startAt).sort(byId);
  if (noDay.length) return noDay[0]!;
  return (
    [...toDo].sort((left, right) => Date.parse(left.startAt!) - Date.parse(right.startAt!) || byId(left, right))[0] ?? null
  );
}

/**
 * The title of a Jobber job made here for a work order, as the maintenance app
 * names the ones it makes: "21586 Jordan Pond Rdg - Zone 4 - General
 * Maintenance - #45050". Ending in the work order's number is what lets the
 * job finder, and a person, tell whose job it is. Null without a number: a
 * job nobody could trace back is not made.
 */
export function workOrderJobTitle(order: {
  number: number | null;
  building: string | null;
  zone: string | null;
  category: string | null;
}): string | null {
  if (order.number === null) return null;
  const zone = order.zone?.match(/[1-5]/)?.[0];
  return [order.building?.trim(), zone ? `Zone ${zone}` : null, order.category?.trim(), `#${order.number}`].filter(Boolean).join(' - ');
}

/**
 * Records that Jobber is owed this work order's day and technician.
 *
 * In the caller's transaction. One task a work order, re-armed when it changes
 * again -- the worker reads the work order when it sends, so the latest day
 * and person are the ones Jobber gets, and the visit an earlier send used is
 * kept on the task.
 *
 * Null, and nothing queued, for anything but an open work order with no
 * Jobber visit of its own, and while sending is switched off: a task queued
 * then would be sent months later, when the switch is thrown.
 *
 * A work order with no Jobber job is queued too (the office, 2026-12-21, of
 * work order 45050 on a technician's day and "Not booked in Jobber": "why
 * this one not on jobber? when user try to create a job here, or edit and
 * reassign"). The maintenance app makes the job, once, and when that fails
 * nothing there tries again; the worker makes the job then (`workOrderJobTitle`).
 */
export async function requestWorkOrderVisit(
  tx: Client,
  input: { organizationId: string; inspectionId: string; requestedById: string | null },
) {
  if (workOrderSendOff()) return null;
  const order = await tx.inspection.findFirst({
    where: { id: input.inspectionId, organizationId: input.organizationId },
    select: { source: true, status: true, jobberJobId: true, jobberVisitId: true },
  });
  if (
    !order ||
    order.source !== InspectionSource.WORK_ORDER ||
    order.jobberVisitId ||
    order.status === InspectionStatus.CANCELLED ||
    DONE_INSPECTION_STATUSES.includes(order.status)
  )
    return null;
  return tx.jobberOutboundTask.upsert({
    where: {
      organizationId_inspectionId_kind: {
        organizationId: input.organizationId,
        inspectionId: input.inspectionId,
        kind: JobberOutboundKind.WORK_ORDER_VISIT,
      },
    },
    create: {
      organizationId: input.organizationId,
      inspectionId: input.inspectionId,
      kind: JobberOutboundKind.WORK_ORDER_VISIT,
      jobberJobId: order.jobberJobId,
      createdById: input.requestedById,
    },
    update: {
      status: JobberOutboundStatus.PENDING,
      attempts: 0,
      nextAttemptAt: new Date(),
      lastError: null,
      sentAt: null,
      jobberJobId: order.jobberJobId,
      createdById: input.requestedById,
    },
  });
}
