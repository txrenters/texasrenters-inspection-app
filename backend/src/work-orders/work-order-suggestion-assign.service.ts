import { Inject, Injectable } from '@nestjs/common';
import { WorkOrderImportStatus } from '@prisma/client';
import type { WorkOrderSuggestionAssigned } from '@texasrenters/shared';

import { AdminService } from '../admin/admin.service';
import type { AuthenticatedUser } from '../common/auth';
import { businessDate } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { workOrderStanding } from './work-order-standing';
import { WorkOrderSuggestionsService } from './work-order-suggestions.service';

/**
 * Acting on one of the matcher's suggestions from the Schedule's Unscheduled
 * panel (the office, 2026-12-10: "what if we put the automated assign
 * technician here ... do it, but do not send the assigned to the jobber
 * first"; sent to Jobber since 2026-12-18, "just sync to jobber").
 *
 * The caller says only which work order. Who and which day are read again
 * here, from the same stored readings the card showed -- no AI is asked, and
 * a technician or a day cannot be put in from outside. A person presses it:
 * the AI suggests and nothing assigns itself.
 *
 * Refused: a work order with no suggestion still waiting (taken, done or
 * cancelled since), one the matcher picked nobody for, and one the
 * maintenance app has not approved -- approving the cost is not this
 * button's to do.
 *
 * The work order's Jobber job gets the day and the person too, queued with
 * the assignment (`AdminService.assignSuggestedWorkOrder`).
 */
@Injectable()
export class WorkOrderSuggestionAssignService {
  constructor(
    @Inject(WorkOrderSuggestionsService) private readonly suggestions: WorkOrderSuggestionsService,
    @Inject(AdminService) private readonly admin: AdminService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async accept(user: AuthenticatedUser, inspectionId: string): Promise<WorkOrderSuggestionAssigned> {
    const { items } = await this.suggestions.list(user.organizationId);
    const item = items.find((entry) => entry.inspectionId === inspectionId);
    if (!item)
      throw new ApplicationError(
        409,
        'WORK_ORDER_SUGGESTION_GONE',
        'There is no suggestion waiting for this work order: it may already have somebody on it, or be done.',
      );
    if (item.kind !== 'SUGGESTED' || !item.technician)
      throw new ApplicationError(409, 'WORK_ORDER_SUGGESTION_HAS_NOBODY', 'Nobody was suggested for this work order. Assign it by hand.');
    if (!item.approved)
      throw new ApplicationError(409, 'WORK_ORDER_NOT_APPROVED', 'This work order is not approved yet, so it is not assigned from a suggestion.');

    const assignment = await this.admin.assignSuggestedWorkOrder(user, inspectionId, item.technician.id, item.suggestedDate, {
      workOrderNumber: item.workOrderNumber,
      confidence: item.confidence,
      dayRule: item.dayRule,
      emergency: item.emergency,
    });
    return { inspectionId, technician: item.technician, date: item.suggestedDate, sentToJobber: Boolean(assignment.sentToJobber) };
  }

  /**
   * A waiting work order's card dragged from the Schedule's AI suggestions or
   * Unscheduled panel onto a technician's day (the office, 2026-12-16: "can we
   * make it like able to drag? in ai suggestion and unscheduled section?").
   *
   * Here the person says who and which day -- that is what a drag is -- so
   * both are checked: the technician must be an active one of this
   * organization (`AdminService.assignSuggestedWorkOrder`), and the day one
   * not already past. The rest is as pressing Assign: only a work order still
   * waiting with nobody on it, the technician is told, the audit row names who
   * dragged it, and Jobber is sent the day and the person.
   *
   * Approved or not (the office, 2026-12-16: "doesnt matter if approve or
   * not"): a person may put somebody on a work order the maintenance app has
   * not approved yet. That approves nothing -- the work order stays tagged
   * "Not approved" -- and the audit row says it was not approved when it was
   * placed. The button and the automation still wait for the approval: only a
   * person's own drag does this.
   *
   * One small read of this app's own hand-off for the number and the
   * approval; no AI and no provider is asked anything.
   */
  async place(
    user: AuthenticatedUser,
    inspectionId: string,
    technicianId: string,
    date: string,
    now: Date = new Date(),
  ): Promise<WorkOrderSuggestionAssigned> {
    if (date < businessDate(now))
      throw new ApplicationError(422, 'SCHEDULED_DAY_PAST', 'That day is already past. Put it on today or a later day.');
    const handoff = await this.prisma.workOrderImport.findFirst({
      where: { organizationId: user.organizationId, inspectionId, status: WorkOrderImportStatus.PROCESSED },
      orderBy: { lastReceivedAt: 'desc' },
      select: { workOrderNumber: true, payload: true },
    });
    const assignment = await this.admin.assignSuggestedWorkOrder(
      user,
      inspectionId,
      technicianId,
      date,
      {
        workOrderNumber: handoff?.workOrderNumber ?? null,
        placedBy: 'DRAG',
        approvedWhenPlaced: workOrderStanding(handoff?.payload).approved,
      },
      { action: 'WORK_ORDER_PLACED_ON_SCHEDULE', reason: 'Dragged onto the Schedule' },
    );
    return {
      inspectionId,
      technician: { id: assignment.technician.id, name: assignment.technician.displayName },
      date,
      sentToJobber: Boolean(assignment.sentToJobber),
    };
  }

  /** "Send to Jobber" on a work order with a technician and a day here and no visit in Jobber. */
  sendToJobber(user: AuthenticatedUser, inspectionId: string) {
    return this.admin.sendWorkOrderToJobber(user, inspectionId);
  }
}
