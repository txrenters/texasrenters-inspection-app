import { Inject, Injectable } from '@nestjs/common';
import type { WorkOrderSuggestionAssigned } from '@texasrenters/shared';

import { AdminService } from '../admin/admin.service';
import type { AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { WorkOrderSuggestionsService } from './work-order-suggestions.service';

/**
 * Acting on one of the matcher's suggestions from the Schedule's Unscheduled
 * panel (the office, 2026-12-10: "what if we put the automated assign
 * technician here ... do it, but do not send the assigned to the jobber
 * first").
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
 * Nothing is sent to Jobber (`AdminService.assignSuggestedWorkOrder`).
 */
@Injectable()
export class WorkOrderSuggestionAssignService {
  constructor(
    @Inject(WorkOrderSuggestionsService) private readonly suggestions: WorkOrderSuggestionsService,
    @Inject(AdminService) private readonly admin: AdminService,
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

    await this.admin.assignSuggestedWorkOrder(user, inspectionId, item.technician.id, item.suggestedDate, {
      workOrderNumber: item.workOrderNumber,
      confidence: item.confidence,
      dayRule: item.dayRule,
      emergency: item.emergency,
    });
    return { inspectionId, technician: item.technician, date: item.suggestedDate, sentToJobber: false };
  }
}
