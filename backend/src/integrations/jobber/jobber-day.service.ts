import { Inject, Injectable } from '@nestjs/common';
import {
  InspectionSource,
  InspectionStatus,
  JobberConnectionStatus,
  JobberOutboundKind,
  JobberOutboundStatus,
  JobberVisitImportStatus,
  UserRole,
  WorkOrderImportStatus,
} from '@prisma/client';
import { jobKindsInOrder, type JobberDayComparison } from '@texasrenters/shared';

import { businessDate, businessDayBounds, businessDayFromQuery } from '../../common/business-day';
import { PrismaService } from '../../common/prisma.service';
import { placesByAddress, postalCodesOf, type UnlinkedJobberProperty } from './jobber-place-by-address';
import { workOrderDescription, workOrderStanding } from '../../work-orders/work-order-standing';
import { compareJobberDay, type StoredJobberVisit } from './jobber-day';
import {
  jobberPlacesByTechnician,
  jobberWorkByTechnician,
  type JobberDayPlace,
  type JobberWorkByTechnician,
} from './jobber-map-work';
import { layChanges, pendingOf, type StoredVisitChange } from './jobber-visit-change';
import { JobberVisitChangeService } from './jobber-visit-change.service';
import { getJobberConfig } from './jobber.config';
import { JobberTaskService } from './jobber-task.service';
import { jobberVisitSchema } from './jobber.schemas';
import { ScheduleItemService } from './schedule-item.service';

/**
 * Loads one Texas day for `compareJobberDay`. Reads only: the inspections of
 * the day, the Jobber visits the sync stored for it, and the people. Nothing
 * here calls Jobber.
 */
/** "5941 South Loop E, Houston, TX 77033": a building's address on one line, or null with no street. */
export function wholeAddress(
  building: { addressLine1: string | null; city: string | null; state: string | null; postalCode: string | null } | null,
): string | null {
  if (!building?.addressLine1?.trim()) return null;
  const region = [building.state, building.postalCode].filter(Boolean).join(' ');
  return [building.addressLine1.trim(), building.city, region].filter(Boolean).join(', ');
}

/** Owed to Jobber and not gone yet. */
const WAITING = new Set<JobberOutboundStatus>([JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED]);

@Injectable()
export class JobberDayService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberVisitChangeService) private readonly visitChanges: JobberVisitChangeService,
    @Inject(ScheduleItemService) private readonly scheduleItems: ScheduleItemService,
    @Inject(JobberTaskService) private readonly jobberTasks: JobberTaskService,
  ) {}

  async day(organizationId: string, query?: string): Promise<JobberDayComparison> {
    const instant = businessDayFromQuery(query);
    const date = businessDate(instant);
    const { start, end } = businessDayBounds(instant);

    const [onTheDay, connection, technicians] = await Promise.all([
      this.prisma.inspection.findMany({
        // `scheduledAt` is the day itself, held as its UTC midnight. Not a
        // visit's second job (`jobberCompanionOfId`): it has no visit of its
        // own and follows the first, so the visit is compared -- and counted --
        // once, against the inspection that holds it.
        where: { organizationId, scheduledAt: new Date(`${date}T00:00:00.000Z`), jobberCompanionOfId: null },
        select: {
          id: true,
          status: true,
          inspectionType: true,
          scheduledStartAt: true,
          scheduledEndAt: true,
          jobberVisitId: true,
          source: true,
          // A walk whose visit went to its reservice (`bookReservice` in the
          // sync): a reservice itself, or the first walk of one.
          parentInspectionId: true,
          followUpInspections: { select: { id: true }, take: 1 },
          // A work order's latest hand-off: whether it is approved and its
          // estimate, for the tag on its card (2026-11-26).
          workOrderImports: {
            where: { status: WorkOrderImportStatus.PROCESSED },
            orderBy: { lastReceivedAt: 'desc' },
            take: 1,
            select: { payload: true },
          },
          propertywareBuildingId: true,
          propertywareBuilding: { select: { name: true, addressLine1: true, city: true, state: true, postalCode: true } },
          // The office's notes: what the visit's popup shows when Jobber has no visit for it (2026-12-21).
          internalNotes: true,
          // The instructions the office wrote for the visit, apart from its Details (2026-12-21).
          jobberVisitDetails: true,
          // The title the office gave it (2026-12-22): what a visit only this app has is called on the Schedule.
          jobberVisitTitle: true,
          assignments: {
            where: { isCurrent: true },
            select: { technician: { select: { id: true, displayName: true, email: true } } },
          },
          jobberJobId: true,
          // What is still owed to Jobber, and a work order's send however it ended (2026-12-18).
          jobberOutboundTasks: {
            where: {
              OR: [
                { status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] } },
                { kind: JobberOutboundKind.WORK_ORDER_VISIT },
              ],
            },
            select: { kind: true, status: true, lastError: true, sentAt: true },
          },
          // Its job, and every live kind of work in it -- the companions this
          // read leaves out too -- so the Schedule draws one card a job.
          job: {
            select: {
              id: true,
              number: true,
              title: true,
              inspections: {
                where: { status: { not: InspectionStatus.CANCELLED } },
                select: { inspectionType: true },
              },
            },
          },
        },
      }),
      this.prisma.jobberConnection.findUnique({
        where: { organizationId },
        select: { status: true, lastSyncCompletedAt: true, lastCompletedSyncStartedAt: true },
      }),
      this.technicians(organizationId),
    ]);

    // "Schedule later" on a visit only this app has (2026-12-22): its day is not meant, so the day does not
    // show it -- it is a card in Unscheduled, with whoever is on it. One small read of this app's own rows,
    // and none on a day with no visit of this app's own.
    const ownIds = onTheDay.filter((row) => !row.jobberVisitId).map((row) => row.id);
    const setAside = ownIds.length
      ? new Set(
          (
            await this.prisma.visitExtras.findMany({
              where: { organizationId, scheduleLater: true, inspectionId: { in: ownIds } },
              select: { inspectionId: true },
            })
          ).map((row) => row.inspectionId),
        )
      : new Set<string>();
    const inspections = setAside.size ? onTheDay.filter((row) => !setAside.has(row.id)) : onTheDay;

    // The Jobber visit each work order of the day follows (2026-12-04): its row names the work
    // order, which has no visit of its own, so the two are compared and drawn as one card.
    const workOrderIds = inspections
      .filter((row) => row.source === InspectionSource.WORK_ORDER && !row.jobberVisitId)
      .map((row) => row.id);
    const followed = workOrderIds.length
      ? await this.prisma.jobberVisitImport.findMany({
          where: {
            organizationId,
            inspectionId: { in: workOrderIds },
            status: { not: JobberVisitImportStatus.IMPORTED },
          },
          select: { jobberVisitId: true, inspectionId: true },
        })
      : [];
    const visitOfWorkOrder = new Map(followed.map((row) => [row.inspectionId!, row.jobberVisitId]));
    const visitOf = (row: (typeof inspections)[number]) => row.jobberVisitId ?? visitOfWorkOrder.get(row.id) ?? null;

    const linked = inspections.map(visitOf).filter((id): id is string => Boolean(id));
    const visitIds = [...new Set([...linked, ...(await this.visitIdsOn(organizationId, date, start, end))])];
    const visits = await this.storedVisits(organizationId, visitIds);
    const buildingOfProperty = await this.buildingsOf(organizationId, visits);

    // A visit of the day whose inspection sits on another day here.
    const ofTheDay = new Set(inspections.map((row) => row.id));
    const elsewhereIds = visits
      .map((visit) => visit.inspectionId)
      .filter((id): id is string => Boolean(id) && !ofTheDay.has(id!));
    const elsewhere = elsewhereIds.length
      ? await this.prisma.inspection.findMany({
          where: { organizationId, id: { in: elsewhereIds } },
          select: {
            id: true,
            status: true,
            scheduledAt: true,
            propertywareBuilding: { select: { name: true, addressLine1: true } },
            assignments: { where: { isCurrent: true }, select: { technicianId: true } },
          },
        })
      : [];

    const people = new Map(technicians.map((person) => [person.id, person]));
    for (const row of inspections) {
      const person = row.assignments[0]?.technician;
      if (person && !people.has(person.id)) people.set(person.id, person);
    }

    // The tasks and events the office made on the Schedule for the day
    // (2026-12-01): the app's own, read beside the visits. Empty while off.
    // And Jobber's own tasks of the day (2026-12-08: "Key information"), from
    // what the sync stored: shown whatever the switch is at, and never changed here.
    const [made, jobberTasks] = await Promise.all([
      this.scheduleItems.forDay(
        organizationId,
        date,
        new Map([...people.values()].map((person) => [person.id, person.displayName])),
      ),
      this.jobberTasks.forDay(organizationId, { start, end }, [...people.values()]),
    ]);
    const items = [...jobberTasks, ...made];

    // The order "Optimize route" saved for anybody that day (2026-12-22): one small read of this app's own
    // rows, usually none. A visit's place is its place in the order of whoever it is with now.
    const routeOrders = await this.prisma.visitRouteOrder.findMany({
      where: { organizationId, date: new Date(`${date}T00:00:00.000Z`) },
      select: { technicianId: true, inspectionIds: true },
    });
    const placeOf = new Map(
      routeOrders.flatMap((order) => order.inspectionIds.map((id, index) => [`${order.technicianId}|${id}`, index] as const)),
    );

    const comparison = compareJobberDay({
      date,
      inspections: inspections.map((row) => ({
        id: row.id,
        status: row.status,
        inspectionType: row.inspectionType,
        scheduledStartAt: row.scheduledStartAt,
        scheduledEndAt: row.scheduledEndAt,
        jobberVisitId: visitOf(row),
        walkedAgain: Boolean(row.parentInspectionId || row.followUpInspections.length),
        property:
          row.propertywareBuilding?.addressLine1 ?? row.propertywareBuilding?.name ?? 'Property snapshot',
        buildingId: row.propertywareBuildingId,
        // A work order's Details are what the maintenance app said the work is, not the note built from all of it.
        details:
          row.source === InspectionSource.WORK_ORDER
            ? workOrderDescription(row.workOrderImports[0]?.payload) ?? (row.internalNotes?.trim() || null)
            : row.internalNotes?.trim() || null,
        instructions: row.jobberVisitDetails?.trim() || null,
        title: row.jobberVisitTitle?.trim() || null,
        order: placeOf.get(`${row.assignments[0]?.technician?.id ?? ''}|${row.id}`) ?? null,
        address: wholeAddress(row.propertywareBuilding),
        technician: row.assignments[0]?.technician ?? null,
        waitingKinds: row.jobberOutboundTasks.filter((task) => WAITING.has(task.status)).map((task) => task.kind),
        jobberSend: row.jobberOutboundTasks.find((task) => task.kind === JobberOutboundKind.WORK_ORDER_VISIT) ?? null,
        // A work order with no Jobber job can be sent too: the job is made as it is sent (2026-12-21).
        hasJobberJob: row.source === InspectionSource.WORK_ORDER,
        job: row.job
          ? {
              id: row.job.id,
              number: row.job.number,
              title: row.job.title,
              kinds: jobKindsInOrder(row.job.inspections.map((inspection) => inspection.inspectionType)),
            }
          : null,
        workOrder: row.source === InspectionSource.WORK_ORDER ? workOrderStanding(row.workOrderImports[0]?.payload) : null,
      })),
      visits,
      linkedElsewhere: new Map(
        elsewhere.map((row) => [
          row.id,
          {
            date: row.scheduledAt.toISOString().slice(0, 10),
            status: row.status,
            property:
              row.propertywareBuilding?.addressLine1 ?? row.propertywareBuilding?.name ?? 'Property snapshot',
            technicianId: row.assignments[0]?.technicianId ?? null,
          },
        ]),
      ),
      technicians: [...people.values()],
      buildingOfProperty,
      connection: connection
        ? {
            connected: connection.status === JobberConnectionStatus.CONNECTED,
            lastSyncCompletedAt: connection.lastSyncCompletedAt,
            lastCompletedSyncStartedAt: connection.lastCompletedSyncStartedAt,
          }
        : null,
      pushesEnabled: getJobberConfig().pushEditsEnabled,
      actionsEnabled: getJobberConfig().dayActionsEnabled,
      scheduleEdits: getJobberConfig().scheduleEdits,
    });
    // A task's place among its person's Anytime cards, where the office dragged it to (2026-12-23).
    const placedItems = items.map((item) => {
      const places = item.team.flatMap((member) => placeOf.get(`${member.technicianId}|${item.id}`) ?? []);
      return places.length ? { ...item, routeOrder: Math.min(...places) } : item;
    });
    return { ...comparison, items: placedItems };
  }

  /**
   * Every visit Jobber has on the Texas day, under each technician here it
   * names, for the technician map (2026-12-03). Reads what the sync stored,
   * as `day` does: nothing asks Jobber, nothing is geocoded or routed.
   */
  async jobberWorkByTechnician(organizationId: string, instant: Date): Promise<JobberWorkByTechnician> {
    const date = businessDate(instant);
    const { start, end } = businessDayBounds(instant);
    const [technicians, connection, visitIds] = await Promise.all([
      this.technicians(organizationId),
      this.prisma.jobberConnection.findUnique({
        where: { organizationId },
        select: { lastCompletedSyncStartedAt: true },
      }),
      this.visitIdsOn(organizationId, date, start, end),
    ]);
    if (!visitIds.length) return new Map();
    const visits = await this.storedVisits(organizationId, visitIds);
    const linkedIds = [...new Set(visits.map((visit) => visit.inspectionId).filter((id): id is string => Boolean(id)))];
    const [buildingOfProperty, linked] = await Promise.all([
      this.buildingsOf(organizationId, visits),
      linkedIds.length
        ? this.prisma.inspection.findMany({
            where: { organizationId, id: { in: linkedIds } },
            select: {
              id: true,
              status: true,
              scheduledAt: true,
              assignments: {
                where: { isCurrent: true },
                select: { technicianId: true, technician: { select: { displayName: true } } },
              },
            },
          })
        : [],
    ]);
    return jobberWorkByTechnician({
      date,
      visits,
      technicians,
      buildingOfProperty,
      linked: new Map(
        linked.map((row) => [
          row.id,
          {
            id: row.id,
            status: row.status,
            date: row.scheduledAt.toISOString().slice(0, 10),
            technicianId: row.assignments[0]?.technicianId ?? null,
            technicianName: row.assignments[0]?.technician?.displayName ?? null,
          },
        ]),
      ),
      // The last full run's start, not the current run's: mid-run, that left
      // every visit ever stored for the day on the map (2026-12-10).
      lastCompletedSyncStartedAt: connection?.lastCompletedSyncStartedAt ?? null,
    });
  }

  /**
   * Every visit Jobber has on each technician's day, from what the sync
   * stored, gone from Jobber since or not: the places their hours are read
   * against (`jobberPlacesByTechnician`). Reads only; nothing here asks Jobber.
   */
  async jobberPlacesOn(organizationId: string, instant: Date): Promise<Map<string, JobberDayPlace[]>> {
    const date = businessDate(instant);
    const { start, end } = businessDayBounds(instant);
    const [technicians, visitIds] = await Promise.all([
      this.technicians(organizationId),
      this.visitIdsOn(organizationId, date, start, end),
    ]);
    if (!visitIds.length) return new Map();
    const visits = await this.storedVisits(organizationId, visitIds);
    const buildingOfProperty = await this.buildingsOf(organizationId, visits);
    return jobberPlacesByTechnician({ date, visits, technicians, buildingOfProperty });
  }

  /** The organization's active technicians. */
  private technicians(organizationId: string) {
    return this.prisma.userProfile.findMany({
      where: {
        isActive: true,
        memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } },
      },
      select: { id: true, displayName: true, email: true },
    });
  }

  /**
   * The stored visits that START on the Texas day, by their own instant -- not
   * the sync's `dayOf`, which files a visit by its UTC date and so puts an
   * evening visit on the next day -- and the visits the office moved onto the
   * day in the Schedule's windows, which Jobber's copy still has on another
   * (2026-12-01).
   */
  private async visitIdsOn(organizationId: string, date: string, start: Date, end: Date): Promise<string[]> {
    const onTheDay = await this.prisma.$queryRaw<Array<{ jobberVisitId: string }>>`
      SELECT "jobberVisitId"
        FROM "JobberVisitImport"
       WHERE "organizationId" = ${organizationId}::uuid
         AND payload->>'startAt' IS NOT NULL
         AND (payload->>'startAt')::timestamptz >= ${start}
         AND (payload->>'startAt')::timestamptz < ${end}
    `;
    const movedOnto = await this.visitChanges.movedOnto(organizationId, date);
    return [...new Set([...onTheDay.map((row) => row.jobberVisitId), ...movedOnto])];
  }

  /** The stored visits, with the office's changes laid over Jobber's copy. */
  private async storedVisits(organizationId: string, visitIds: string[]): Promise<StoredJobberVisit[]> {
    const stored = visitIds.length
      ? await this.prisma.jobberVisitImport.findMany({
          where: { organizationId, jobberVisitId: { in: visitIds } },
          select: {
            jobberVisitId: true,
            status: true,
            failureMessage: true,
            inspectionId: true,
            lastAttemptAt: true,
            payload: true,
          },
        })
      : [];
    // The office's own changes to these visits, laid over Jobber's copy: every
    // test change in `test`, the ones still to send in `live`, none when off.
    // The stored visit is not altered -- this is only how the day is drawn.
    const changeRows = await this.visitChanges.changes(organizationId, visitIds);
    const changesOf = new Map<string, StoredVisitChange[]>();
    for (const change of changeRows)
      changesOf.set(change.jobberVisitId, [...(changesOf.get(change.jobberVisitId) ?? []), change]);
    const jobberPeople = new Map(
      changeRows.some((change) => change.kind === 'TEAM')
        ? (await this.visitChanges.people(organizationId)).map((person) => [person.jobberUserId, person] as const)
        : [],
    );
    const visits: StoredJobberVisit[] = stored
      // Deleted in Jobber by a change already sent: gone, whatever the stored
      // copy says until the next full sync notices.
      .filter(
        (row) =>
          !(changesOf.get(row.jobberVisitId) ?? []).some(
            (change) => change.kind === 'DELETE' && change.status === 'SENT',
          ),
      )
      .map((row) => {
        const parsed = row.payload ? jobberVisitSchema.safeParse(row.payload) : null;
        const changes = changesOf.get(row.jobberVisitId) ?? [];
        return {
          ...row,
          payload: parsed?.success ? layChanges(parsed.data, changes, jobberPeople) : null,
          change: pendingOf(changes),
        };
      });

    return visits;
  }

  /**
   * The building each Jobber property is linked to, so Jobber's own work is on
   * the Schedule's map and the technician map too (2026-11-26, 2026-12-03).
   * Stored links first. A property with none -- Jobber's own work at an address
   * the sync never put in the mapping queue -- is placed by its address, for the
   * map alone (`placesByAddress`, 2026-12-23): one more read of this app's own
   * properties in those ZIP codes, only on a day that has such a visit. Nothing
   * is written, geocoded or asked of Jobber.
   */
  private async buildingsOf(organizationId: string, visits: StoredJobberVisit[]): Promise<Map<string, string>> {
    const jobberProperties = [
      ...new Set(visits.map((visit) => visit.payload?.property?.id).filter((id): id is string => Boolean(id))),
    ];
    const propertyLinks = jobberProperties.length
      ? await this.prisma.jobberPropertyLink.findMany({
          where: { organizationId, jobberPropertyId: { in: jobberProperties }, propertywareBuildingId: { not: null } },
          select: { jobberPropertyId: true, propertywareBuildingId: true },
        })
      : [];
    const places = new Map(
      propertyLinks.map((link) => [link.jobberPropertyId, link.propertywareBuildingId!] as [string, string]),
    );

    const unlinked = new Map<string, UnlinkedJobberProperty>();
    for (const visit of visits) {
      const property = visit.payload?.property;
      if (!property?.id || places.has(property.id) || unlinked.has(property.id)) continue;
      unlinked.set(property.id, {
        jobberPropertyId: property.id,
        street1: property.address?.street1,
        street2: property.address?.street2,
        postalCode: property.address?.postalCode,
      });
    }
    const zips = postalCodesOf([...unlinked.values()]);
    if (!zips.length) return places;
    const buildings = await this.prisma.propertywareBuilding.findMany({
      where: {
        organizationId,
        isActive: true,
        OR: zips.map((zip) => ({ postalCode: { startsWith: zip } })),
        // A property of a portfolio that was closed is not one the map shows.
        AND: [{ OR: [{ portfolioId: null }, { portfolio: { isActive: true } }] }],
      },
      select: { id: true, name: true, addressLine1: true, postalCode: true },
    });
    for (const [jobberPropertyId, buildingId] of placesByAddress([...unlinked.values()], buildings)) places.set(jobberPropertyId, buildingId);
    return places;
  }
}
