import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, WorkOrderImportStatus, WorkOrderTriageOutcome } from '@prisma/client';
import type { WorkOrderSuggestion, WorkOrderSuggestionKind, WorkOrderSuggestionList } from '@texasrenters/shared';

import { PrismaService } from '../common/prisma.service';
import { workOrderStanding } from './work-order-standing';
import { autoAssignMode } from './work-order-triage.service';

/** How many the card lists; the Work orders page has the rest. */
export const SUGGESTIONS_LISTED = 50;

const LISTED_OUTCOMES = [
  WorkOrderTriageOutcome.SUGGESTED,
  WorkOrderTriageOutcome.NO_FIT,
  WorkOrderTriageOutcome.LOW_CONFIDENCE,
] as const;

/**
 * The matcher's stored suggestions for work orders still waiting, for the
 * Schedule's "AI suggestions" card (2026-12-01).
 *
 * Reads only. Each reading was made, and paid for, once, when its work order
 * arrived (WorkOrderTriageService); listing them asks no AI anything however
 * often the card is opened. Nothing here assigns anybody: a suggestion is for
 * a person to act on, on the work order, as before.
 *
 * Only work nobody is on and that is still to happen: a work order somebody
 * has since taken, cancelled or finished is no longer a suggestion.
 */
@Injectable()
export class WorkOrderSuggestionsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(organizationId: string): Promise<WorkOrderSuggestionList> {
    const rows = await this.prisma.workOrderTriage.findMany({
      where: {
        organizationId,
        outcome: { in: [...LISTED_OUTCOMES] },
        inspection: {
          organizationId,
          status: InspectionStatus.SCHEDULED,
          assignments: { none: { isCurrent: true } },
        },
      },
      orderBy: [{ inspection: { scheduledAt: 'asc' } }, { createdAt: 'asc' }],
      // One more than is listed, to say whether there are more.
      take: SUGGESTIONS_LISTED + 1,
      select: {
        inspectionId: true,
        outcome: true,
        reason: true,
        summary: true,
        confidence: true,
        scope: true,
        technician: { select: { id: true, displayName: true, isActive: true } },
        inspection: {
          select: {
            scheduledAt: true,
            propertywareBuildingId: true,
            propertywareBuilding: { select: { name: true, addressLine1: true } },
            workOrderImports: {
              where: { status: WorkOrderImportStatus.PROCESSED },
              orderBy: { lastReceivedAt: 'desc' },
              take: 1,
              select: { workOrderNumber: true, payload: true },
            },
          },
        },
      },
    });

    const items = rows.slice(0, SUGGESTIONS_LISTED).map((row): WorkOrderSuggestion => {
      const handoff = row.inspection.workOrderImports[0];
      const standing = workOrderStanding(handoff?.payload);
      // Somebody who has left since the reading is nobody to send.
      const technician = row.technician?.isActive ? row.technician : null;
      const picked = row.outcome === WorkOrderTriageOutcome.SUGGESTED && technician;
      return {
        inspectionId: row.inspectionId,
        workOrderNumber: handoff?.workOrderNumber ?? null,
        property:
          row.inspection.propertywareBuilding?.addressLine1 ?? row.inspection.propertywareBuilding?.name ?? 'Property snapshot',
        buildingId: row.inspection.propertywareBuildingId,
        date: row.inspection.scheduledAt.toISOString().slice(0, 10),
        kind: (row.outcome === WorkOrderTriageOutcome.SUGGESTED && !picked ? 'NO_FIT' : row.outcome) as WorkOrderSuggestionKind,
        technician: picked ? { id: technician.id, name: technician.displayName } : null,
        reason:
          row.outcome === WorkOrderTriageOutcome.SUGGESTED && !picked
            ? 'The technician the matcher picked is no longer active. Check it again from Work orders.'
            : row.reason,
        summary: row.summary,
        confidence: row.confidence,
        scope: row.scope === 'MINOR' || row.scope === 'MAJOR' ? row.scope : null,
        approved: standing.approved,
        estimate: standing.estimate,
      };
    });
    return { mode: autoAssignMode(), items, more: rows.length > SUGGESTIONS_LISTED };
  }
}
