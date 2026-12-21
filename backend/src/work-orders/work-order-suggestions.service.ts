import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, WorkOrderDoneOutcome, WorkOrderImportStatus, WorkOrderTriageOutcome } from '@prisma/client';
import type { WorkOrderSuggestion, WorkOrderSuggestionKind, WorkOrderSuggestionList } from '@texasrenters/shared';

import { propertyPosition } from '../admin/property-position';
import { businessDate } from '../common/business-day';
import { PrismaService } from '../common/prisma.service';
import { jobberVisitSchema } from '../integrations/jobber/jobber.schemas';
import {
  addBusinessDays,
  alreadyDone,
  SERVICE_BUSINESS_DAYS,
  shiftDay,
  suggestDay,
  type DayStop,
} from './work-order-day-suggestion';
import { jobberScheduleOf } from './work-order-jobber-schedule';
import { workOrderStanding } from './work-order-standing';
import { autoAssignMode } from './work-order-triage.service';

/** How many the card lists; the Work orders page has the rest. */
export const SUGGESTIONS_LISTED = 50;
/** How many waiting readings are looked at to find those fifty: some turn out to be done already. */
const SUGGESTIONS_READ = 200;

const LISTED_OUTCOMES = [
  WorkOrderTriageOutcome.SUGGESTED,
  WorkOrderTriageOutcome.NO_FIT,
  WorkOrderTriageOutcome.LOW_CONFIDENCE,
] as const;

const POSITION = { latitude: true, longitude: true, geofence: { select: { latitude: true, longitude: true } } } as const;

/**
 * The matcher's stored suggestions for work orders still waiting, for the
 * Schedule's "AI suggestions" card (2026-12-01): who would be sent, and on
 * which day by the office's rules (`suggestDay`).
 *
 * Reads only. Each reading was made, and paid for, once, when its work order
 * arrived (WorkOrderTriageService); listing them asks no AI anything however
 * often the card is opened, and the day is arithmetic on days and distances
 * already stored -- no map provider is called. Nothing here assigns anybody: a
 * suggestion is for a person to act on, on the work order, as before.
 *
 * Only work nobody is on and that is still to happen. A work order somebody
 * has since taken, cancelled or finished is no longer a suggestion -- and
 * neither is one already done in Jobber or marked completed by the
 * maintenance app (the office, 2026-12-01: "all done should not get ai
 * suggestion"), or one whose notes or messages say the work was done
 * (`WorkOrderDoneReaderService`, 2026-12-10), or one whose Jobber visit is on
 * a coming day with somebody on it (2026-12-21). With no suggestion listed,
 * "Assign as suggested" refuses it too.
 *
 * A fixed handful of queries however many are listed: the readings, the
 * Jobber visits of their jobs, and the suggested technicians' stops over the
 * days in question.
 */
@Injectable()
export class WorkOrderSuggestionsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(organizationId: string, now: Date = new Date()): Promise<WorkOrderSuggestionList> {
    const today = businessDate(now);
    const rows = await this.prisma.workOrderTriage.findMany({
      where: {
        organizationId,
        outcome: { in: [...LISTED_OUTCOMES] },
        inspection: {
          organizationId,
          status: InspectionStatus.SCHEDULED,
          assignments: { none: { isCurrent: true } },
          // Its notes or messages say the work was done, and nobody has said "Not done" (2026-12-10).
          NOT: { workOrderDoneReading: { is: { outcome: WorkOrderDoneOutcome.DONE, dismissedAt: null } } },
        },
      },
      orderBy: [{ inspection: { scheduledAt: 'asc' } }, { createdAt: 'asc' }],
      take: SUGGESTIONS_READ,
      select: {
        inspectionId: true,
        outcome: true,
        reason: true,
        summary: true,
        confidence: true,
        scope: true,
        technician: { select: { id: true, displayName: true, isActive: true, email: true } },
        inspection: {
          select: {
            scheduledAt: true,
            createdAt: true,
            jobberJobId: true,
            propertywareBuildingId: true,
            propertywareBuilding: { select: { name: true, addressLine1: true, ...POSITION } },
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

    // Done in Jobber: the job's visits, as the sync stored them. One query for every job.
    const jobIds = [...new Set(rows.map((row) => row.inspection.jobberJobId).filter((id): id is string => Boolean(id)))];
    const jobVisits = jobIds.length
      ? await this.prisma.jobberVisitImport.findMany({
          where: { organizationId, jobberJobId: { in: jobIds } },
          select: { jobberJobId: true, payload: true },
        })
      : [];
    const inJobber = new Map(
      jobIds.map((jobId) => [
        jobId,
        jobberScheduleOf(
          jobVisits.filter((visit) => visit.jobberJobId === jobId).map((visit) => visit.payload),
          today,
        ),
      ]),
    );
    const doneInJobber = new Set(jobIds.filter((jobId) => inJobber.get(jobId)!.completed));
    // On somebody's day in Jobber already (the office, 2026-12-21, shown #45018 on Kevin's day and
    // still listed: "already scheduled yet it still shows in ai suggestions"). The sync puts that
    // person on it here too, but a pass later; and one it cannot match to an account never does.
    const bookedInJobber = new Set(
      jobIds.filter((jobId) => {
        const booked = inJobber.get(jobId)!;
        return booked.scheduled && !booked.completed && booked.team.length > 0 && booked.date !== null && booked.date >= today;
      }),
    );

    const waiting = rows.filter(
      (row) =>
        !(row.inspection.jobberJobId && bookedInJobber.has(row.inspection.jobberJobId)) &&
        !alreadyDone(
          row.inspection.workOrderImports[0]?.payload,
          Boolean(row.inspection.jobberJobId && doneInJobber.has(row.inspection.jobberJobId)),
        ),
    );
    const listed = waiting.slice(0, SUGGESTIONS_LISTED);

    const facts = listed.map((row) => {
      const handoff = row.inspection.workOrderImports[0];
      const order = (handoff?.payload as { work_order?: { created_date?: unknown; is_emergency?: unknown } } | null)?.work_order;
      const createdOn = typeof order?.created_date === 'string' ? new Date(order.created_date) : null;
      // Somebody who has left since the reading is nobody to send.
      const technician = row.technician?.isActive ? row.technician : null;
      return {
        row,
        handoff,
        emergency: order?.is_emergency === true,
        created: businessDate(createdOn && !Number.isNaN(createdOn.getTime()) ? createdOn : row.inspection.createdAt),
        technician: row.outcome === WorkOrderTriageOutcome.SUGGESTED ? technician : null,
        place: propertyPosition(row.inspection.propertywareBuilding),
      };
    });

    const technicians = new Map(facts.flatMap((fact) => (fact.technician ? [[fact.technician.id, fact.technician] as const] : [])));
    // The furthest day any rule can reach from today, so every candidate day is covered.
    const until = facts.reduce((latest, fact) => {
      const due = addBusinessDays(fact.created, SERVICE_BUSINESS_DAYS);
      return due > latest ? due : latest;
    }, shiftDay(today, 1));
    const stops = await this.stopsOf(organizationId, technicians, today, until);

    const items = facts.map(({ row, handoff, emergency, created, technician, place }): WorkOrderSuggestion => {
      const standing = workOrderStanding(handoff?.payload);
      const lostPick = row.outcome === WorkOrderTriageOutcome.SUGGESTED && !technician;
      const day = suggestDay({
        today,
        created,
        emergency,
        place,
        stopsByDay: technician ? (stops.get(technician.id) ?? new Map()) : new Map(),
      });
      return {
        inspectionId: row.inspectionId,
        workOrderNumber: handoff?.workOrderNumber ?? null,
        property:
          row.inspection.propertywareBuilding?.addressLine1 ?? row.inspection.propertywareBuilding?.name ?? 'Property snapshot',
        buildingId: row.inspection.propertywareBuildingId,
        date: row.inspection.scheduledAt.toISOString().slice(0, 10),
        kind: (lostPick ? 'NO_FIT' : row.outcome) as WorkOrderSuggestionKind,
        technician: technician ? { id: technician.id, name: technician.displayName } : null,
        reason: lostPick
          ? 'The technician the matcher picked is no longer active. Check it again from Work orders.'
          : row.reason,
        summary: row.summary,
        confidence: row.confidence,
        scope: row.scope === 'MINOR' || row.scope === 'MAJOR' ? row.scope : null,
        approved: standing.approved,
        estimate: standing.estimate,
        emergency,
        created,
        suggestedDate: day.date,
        dueBy: day.dueBy,
        overdue: day.overdue,
        dayRule: day.rule,
        near: day.near,
      };
    });
    // Emergencies first, then what is late, then by the day suggested.
    items.sort(
      (a, b) =>
        Number(b.emergency) - Number(a.emergency) ||
        Number(b.overdue) - Number(a.overdue) ||
        a.suggestedDate.localeCompare(b.suggestedDate),
    );
    return { mode: autoAssignMode(), items, more: waiting.length > SUGGESTIONS_LISTED };
  }

  /**
   * Where each suggested technician already is, by day, from today to `until`:
   * the inspections they are on here, and the Jobber visits they are on that
   * are not inspections here. Two queries, whatever the number of technicians.
   */
  private async stopsOf(
    organizationId: string,
    technicians: ReadonlyMap<string, { id: string; email: string }>,
    from: string,
    until: string,
  ): Promise<Map<string, Map<string, DayStop[]>>> {
    const stops = new Map<string, Map<string, DayStop[]>>();
    if (!technicians.size) return stops;
    const add = (technicianId: string, date: string, stop: DayStop) => {
      const days = stops.get(technicianId) ?? new Map<string, DayStop[]>();
      days.set(date, [...(days.get(date) ?? []), stop]);
      stops.set(technicianId, days);
    };

    const assigned = await this.prisma.inspectionAssignment.findMany({
      where: {
        isCurrent: true,
        technicianId: { in: [...technicians.keys()] },
        inspection: {
          organizationId,
          status: { not: InspectionStatus.CANCELLED },
          scheduledAt: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${until}T00:00:00.000Z`) },
          propertywareBuildingId: { not: null },
        },
      },
      select: {
        technicianId: true,
        inspection: {
          select: {
            scheduledAt: true,
            propertywareBuildingId: true,
            propertywareBuilding: { select: { name: true, addressLine1: true, ...POSITION } },
          },
        },
      },
    });
    for (const { technicianId, inspection } of assigned) {
      const place = propertyPosition(inspection.propertywareBuilding);
      if (!place || !inspection.propertywareBuildingId) continue;
      add(technicianId, inspection.scheduledAt.toISOString().slice(0, 10), {
        buildingId: inspection.propertywareBuildingId,
        property: inspection.propertywareBuilding?.addressLine1 ?? inspection.propertywareBuilding?.name ?? 'Property',
        ...place,
      });
    }

    // Jobber work that is not an inspection here: by the assignee's email, at the building its Jobber property is linked to.
    const byEmail = new Map([...technicians.values()].map((person) => [person.email.trim().toLowerCase(), person.id]));
    const visits = await this.prisma.$queryRaw<Array<{ payload: unknown }>>`
      SELECT payload
        FROM "JobberVisitImport"
       WHERE "organizationId" = ${organizationId}::uuid
         AND "inspectionId" IS NULL
         AND payload->>'startAt' IS NOT NULL
         AND (payload->>'startAt')::timestamptz >= ${new Date(`${from}T00:00:00.000Z`)}
         AND (payload->>'startAt')::timestamptz < ${new Date(`${shiftDay(until, 2)}T00:00:00.000Z`)}
    `;
    const parsed = visits.flatMap((visit) => {
      const result = jobberVisitSchema.safeParse(visit.payload);
      return result.success && result.data.startAt && !result.data.completedAt && result.data.property?.id ? [result.data] : [];
    });
    const mine = parsed.filter((visit) =>
      (visit.assignedUsers?.nodes ?? []).some((user) => byEmail.has(user.email?.raw?.trim().toLowerCase() ?? '')),
    );
    const propertyIds = [...new Set(mine.map((visit) => visit.property!.id))];
    const links = propertyIds.length
      ? await this.prisma.jobberPropertyLink.findMany({
          where: { organizationId, jobberPropertyId: { in: propertyIds }, propertywareBuildingId: { not: null } },
          select: {
            jobberPropertyId: true,
            propertywareBuildingId: true,
            propertywareBuilding: { select: { name: true, addressLine1: true, ...POSITION } },
          },
        })
      : [];
    const linkOf = new Map(links.map((link) => [link.jobberPropertyId, link]));
    for (const visit of mine) {
      const link = linkOf.get(visit.property!.id);
      const place = propertyPosition(link?.propertywareBuilding);
      if (!link?.propertywareBuildingId || !place) continue;
      const date = businessDate(new Date(visit.startAt!));
      if (date < from || date > until) continue;
      for (const user of visit.assignedUsers?.nodes ?? []) {
        const technicianId = byEmail.get(user.email?.raw?.trim().toLowerCase() ?? '');
        if (!technicianId) continue;
        add(technicianId, date, {
          buildingId: link.propertywareBuildingId,
          property: link.propertywareBuilding?.addressLine1 ?? link.propertywareBuilding?.name ?? 'Property',
          ...place,
        });
      }
    }
    return stops;
  }
}
