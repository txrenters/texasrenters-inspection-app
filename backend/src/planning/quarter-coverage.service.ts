import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, JobberOutboundKind, JobberOutboundStatus, TbpStopStatus, type Prisma } from '@prisma/client';
import {
  COVERAGE_DETAILS,
  COVERAGE_GROUPS,
  isOnlyPlanned,
  isTbpZone,
  type CoverageDetail,
  type CoverageGroup,
  type CoverageJobberSend,
  type CoveragePropertyVisit,
  type CoverageVisit,
  type QuarterCoverage,
  type QuarterCoverageLeaver,
  type QuarterCoverageProperty,
} from '@texasrenters/shared';

import { visitQuarter } from '../admin/admin.service';
import { packageMembership } from '../common/benefit-package';
import { businessDate } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { isDoneInspectionStatus } from '../common/inspection-done';
import { PrismaService } from '../common/prisma.service';
import { isTbpEnrolled } from '../integrations/propertyware/propertyware.tenant-report';
import { TBP_TITLE_MARKER } from './tbp-plan.service';

/**
 * Where every property in the benefit package stands for a quarter (the office,
 * 2026-11-20): completed, scheduled but not completed, not scheduled, or no
 * visit created at all.
 *
 * Counted by property, not by lease, and from every visit the quarter has at
 * the property: the plan's stops, a stop made for a lease that has ended since
 * (its new tenant moved in after it), a visit booked straight in Jobber under
 * the programme's name, and one Jobber completed under it that never became an
 * inspection (`doneInJobberVisits`). Matching by lease filed a property visited for
 * its old tenant under "none", and one re-booked in Jobber after its stop was
 * taken out of the plan likewise -- measured on production that day.
 *
 * Read only, from the database alone: no map, routing or Jobber call, however
 * often the tab is opened.
 */

/** A visit with the one number that decides which of a property's visits speaks for it. */
interface Candidate {
  buildingId: string;
  visit: CoverageVisit;
  /** 1 done, 2 booked, 3 in the plan with no booking, 4 taken out of the plan. */
  rank: 1 | 2 | 3 | 4;
  /**
   * A stop for an ended lease, with no inspection, still waiting for its day:
   * what adding the property carries over to its new lease
   * (`TbpPlanService.addToQuarter`, whose rule this mirrors).
   */
  carriable: boolean;
}

const CARRIABLE_STOP_STATUSES = new Set<string>([
  TbpStopStatus.PLANNED,
  TbpStopStatus.BLOCKED,
  TbpStopStatus.FAILED,
  TbpStopStatus.UNSCHEDULED,
]);

/** What adding the property would do, as `TbpPlanService.addToQuarter` decides it. */
function missingLeaseAction(missing: number, list: readonly Candidate[]): QuarterCoverageProperty['missingLeaseAction'] {
  // Jobber did this quarter's visit with no stop of the plan's: a second would send somebody twice.
  if (!missing || list.some((candidate) => candidate.visit.doneInJobber)) return null;
  const ended = list.filter((candidate) => candidate.visit.stopId && candidate.visit.previousLease);
  if (ended.some((candidate) => candidate.rank === 2)) return 'ALREADY_BOOKED';
  return missing === 1 && ended.filter((candidate) => candidate.carriable).length === 1 ? 'CARRY_OVER' : 'ADD';
}

const GROUP_OF_RANK: Record<Candidate['rank'], CoverageGroup> = {
  1: 'COMPLETED',
  2: 'SCHEDULED',
  3: 'NOT_SCHEDULED',
  4: 'NONE',
};

const dayOf = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? null;

/**
 * What is still owed to Jobber, of these kinds: at most one, since a visit is
 * booked one way. The organization is named though the visit is already its
 * own: every index on these tasks begins with it.
 */
const unsent = (organizationId: string, ...kinds: JobberOutboundKind[]) =>
  ({
    where: { organizationId, kind: { in: kinds }, status: { not: JobberOutboundStatus.SENT } },
    select: { status: true, lastError: true },
    orderBy: { updatedAt: 'desc' },
    take: 1,
  }) satisfies Prisma.JobberOutboundTaskFindManyArgs;

/** Why Jobber does not have a visit, as the outbound worker left it (`JobberOutboundWorker.run`). */
function jobberSend(task: { status: JobberOutboundStatus; lastError: string | null } | undefined): CoverageJobberSend | null {
  switch (task?.status) {
    case JobberOutboundStatus.PENDING:
      return { state: 'WAITING', reason: null };
    case JobberOutboundStatus.FAILED:
      return { state: 'RETRYING', reason: task.lastError };
    case JobberOutboundStatus.ABANDONED:
      return { state: 'GAVE_UP', reason: task.lastError };
    default:
      return null;
  }
}

/** The same for an inspection: nothing once Jobber has its visit, or it was done without one. */
const inspectionSend = (inspection: {
  status: InspectionStatus;
  jobberVisitId: string | null;
  jobberOutboundTasks: { status: JobberOutboundStatus; lastError: string | null }[];
}) =>
  inspection.jobberVisitId || isDoneInspectionStatus(inspection.status) ? null : jobberSend(inspection.jobberOutboundTasks[0]);

function rankOf(visit: CoverageVisit): Candidate['rank'] {
  if (visit.doneInJobber) return 1;
  if (visit.inspectionStatus && isDoneInspectionStatus(visit.inspectionStatus as InspectionStatus)) return 1;
  // Not cancelled (those are left out) and not done: booked, under way, or asking for another visit.
  if (visit.inspectionStatus) return 2;
  return visit.stopStatus === TbpStopStatus.EXCLUDED ? 4 : 3;
}

function detailOf(candidate: Candidate, today: string): CoverageDetail {
  const { visit } = candidate;
  switch (candidate.rank) {
    case 1:
      // Done in Jobber with nothing here to review.
      return visit.doneInJobber || visit.inspectionStatus === InspectionStatus.COMPLETED ? 'FINISHED' : 'IN_REVIEW';
    case 2:
      return visit.scheduledOn && visit.scheduledOn < today ? 'PAST_DUE' : 'UPCOMING';
    case 3:
      return visit.stopStatus === TbpStopStatus.UNSCHEDULED
        ? 'NO_DAY'
        : visit.stopStatus === TbpStopStatus.BLOCKED
          ? 'NEEDS_PERSON'
          : 'NOT_SENT';
    default:
      return 'EXCLUDED';
  }
}

/**
 * Whether `next` speaks for its property better than `best`: the furthest
 * along first; then an inspection over a visit done only in Jobber, which has
 * no report; then the current lease's over an ended one; then one made by hand
 * in Jobber over one of ours that sending gave up on, which it stands in for;
 * then, among done visits the latest, and among the rest the soonest.
 */
function betterThan(next: Candidate, best: Candidate): boolean {
  if (next.rank !== best.rank) return next.rank < best.rank;
  if (Boolean(next.visit.doneInJobber) !== Boolean(best.visit.doneInJobber)) return !next.visit.doneInJobber;
  if (next.visit.previousLease !== best.visit.previousLease) return !next.visit.previousLease;
  if (madeByHand(next.visit) && gaveUp(best.visit)) return true;
  if (madeByHand(best.visit) && gaveUp(next.visit)) return false;
  const a = next.visit.scheduledOn ?? '';
  const b = best.visit.scheduledOn ?? '';
  if (a === b) return false;
  if (!a || !b) return Boolean(a);
  return next.rank === 1 ? a > b : a < b;
}

/** Sending it to Jobber ran out of tries. */
const gaveUp = (visit: CoverageVisit) => visit.jobberSend?.state === 'GAVE_UP';

const madeByHand = (visit: CoverageVisit) => visit.fromJobber && visit.bookedInJobber;

/** Given up on, and the plan can send it again: a visit of the plan's that nobody has started. */
const canSendAgain = (visit: CoverageVisit) =>
  gaveUp(visit) && visit.stopId !== null && (visit.inspectionStatus ?? InspectionStatus.SCHEDULED) === InspectionStatus.SCHEDULED;

/** Still going ahead: booked, or waiting in the plan or on Jobber's Unscheduled list. */
const isOpen = (candidate: Candidate) => candidate.rank === 2 || candidate.rank === 3;

const DETAIL_ORDER = new Map(COVERAGE_DETAILS.map(({ detail }, index) => [detail, index]));

/** The Texas day a done visit was sent in, or closed some other way. */
function finishedOn(inspection: { status: string; submittedAt: Date | null; completedAt: Date | null }) {
  if (!isDoneInspectionStatus(inspection.status as InspectionStatus)) return null;
  const at = inspection.submittedAt ?? inspection.completedAt;
  return at ? businessDate(at) : null;
}

/**
 * The programme's name in a Jobber title, written out or short: "Q4 2026 Tenant
 * Benefit Package", "Q4 TBP Filter Change + Pest Control". A Postgres pattern
 * (`\m` and `\M` are its word edges), sent as a value.
 */
const BENEFIT_PACKAGE_PATTERN = '(tenant benefit package|\\mtbp\\M)';
const BENEFIT_PACKAGE_TITLE = /tenant benefit package|\btbp\b/i;

/**
 * The quarter a benefit-package visit's title names, or null when it names
 * none.
 *
 * The office writes the year or leaves it out: "Q4 2026 Tenant Benefit
 * Package", "Q4 Tenant Benefit Package", "Q4 TBP Filter Change + Pest Control".
 * With no year it is the named quarter nearest the visit's day: a "Q4 TBP" done
 * on Sep 29 is the coming Q4, booked a few days early (Jobber, 2026-12-10).
 */
export function benefitPackageQuarter(title: string | null | undefined, day: string): string | null {
  if (!title || !BENEFIT_PACKAGE_TITLE.test(title)) return null;
  const named = /\bQ([1-4])(?:\s+(\d{4}))?\b/i.exec(title);
  if (!named) return null;
  const quarter = Number(named[1]);
  if (named[2]) return `Q${quarter} ${named[2]}`;
  const [year, month] = day.split('-').map(Number);
  const distance = (candidate: number) => Math.abs(candidate * 12 + (quarter - 1) * 3 + 1 - (year * 12 + month - 1));
  const nearest = [year - 1, year + 1].reduce((best, candidate) => (distance(candidate) < distance(best) ? candidate : best), year);
  return `Q${quarter} ${nearest}`;
}

/** A visit Jobber completed under the programme's name that never became an inspection. */
interface DoneInJobberRow {
  buildingId: string;
  title: string | null;
  startAt: string;
  completedAt: string | null;
  jobNumber: string | null;
  technician: string | null;
}

/**
 * Visits Jobber completed under the programme's name that are no inspection
 * here (the office, 2026-12-10: "sync it in jobber if it says those remaining
 * property is already done in jobber").
 *
 * The office books the quarter's filter change and pest control on their own
 * beside a move-in -- "Q4 TBP Filter Change + Pest Control" -- and the import
 * reads that as a filter delivery and skips it on purpose: nobody inspects
 * anything. So twelve properties Jobber had done for Q4 2026 read as not done
 * here, and a thirteenth whose visit was held for a property link until it was
 * out of the sync's reach.
 *
 * Read from the copy the sync keeps of every visit it sees, whatever it
 * decided (`JobberVisitImport.payload`), re-read each sync until a week after
 * the visit's day: a visit done on its day is kept as done. Its property is the
 * one its Jobber property is linked to. A visit any inspection holds is left to
 * that inspection, which says more.
 */
function doneInJobberVisits(prisma: PrismaService, organizationId: string, quarterYear: number, quarterNumber: number) {
  // A quarter either side: a title with no year can name the next quarter from this one's last days.
  const from = new Date(Date.UTC(quarterYear, (quarterNumber - 2) * 3, 1)).toISOString();
  const to = new Date(Date.UTC(quarterYear, (quarterNumber + 1) * 3, 1)).toISOString();
  return prisma.$queryRaw<DoneInJobberRow[]>`
    SELECT link."propertywareBuildingId"::text AS "buildingId",
           visit.payload->>'title' AS title,
           visit.payload->>'startAt' AS "startAt",
           visit.payload->>'completedAt' AS "completedAt",
           visit.payload->'job'->>'jobNumber' AS "jobNumber",
           visit.payload->'assignedUsers'->'nodes'->0->'name'->>'full' AS technician
    FROM "JobberVisitImport" visit
    JOIN "JobberPropertyLink" link
      ON link."organizationId" = visit."organizationId"
     AND link."jobberPropertyId" = visit.payload->'property'->>'id'
     AND link.status = 'LINKED'
     AND link."propertywareBuildingId" IS NOT NULL
    WHERE visit."organizationId" = ${organizationId}::uuid
      AND visit."inspectionId" IS NULL
      AND (visit.payload->>'completedAt' IS NOT NULL OR visit.payload->>'visitStatus' = 'COMPLETED')
      AND visit.payload->>'title' ~* ${BENEFIT_PACKAGE_PATTERN}
      AND visit.payload->>'startAt' >= ${from}
      AND visit.payload->>'startAt' < ${to}
      AND NOT EXISTS (
        SELECT 1 FROM "Inspection" inspection
        WHERE inspection."organizationId" = visit."organizationId"
          AND inspection."jobberVisitId" = visit."jobberVisitId"
      )
  `;
}

@Injectable()
export class QuarterCoverageService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async coverage(organizationId: string, planId: string, now: Date = new Date()): Promise<QuarterCoverage> {
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { id: true, quarterYear: true, quarterNumber: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    const label = `Q${plan.quarterNumber} ${plan.quarterYear}`;
    const today = businessDate(now);
    const unsentBooking = unsent(organizationId, JobberOutboundKind.TBP_VISIT_CREATE, JobberOutboundKind.VISIT_CREATE);

    const [membership, stops, jobberVisits, doneInJobber] = await Promise.all([
      packageMembership(this.prisma, organizationId),
      this.prisma.tbpQuarterPlanStop.findMany({
        where: { organizationId, planId: plan.id },
        select: {
          id: true,
          propertywareBuildingId: true,
          propertywareTenantId: true,
          status: true,
          scheduledOn: true,
          inspectionType: true,
          jobberVisitId: true,
          jobberJobId: true,
          jobberTasks: unsent(organizationId, JobberOutboundKind.TBP_JOB_UNSCHEDULED),
          blockedMessage: true,
          assignedTechnician: { select: { displayName: true } },
          tenant: { select: { isActive: true, propertywareBuildingId: true } },
          inspection: {
            select: {
              id: true,
              status: true,
              scheduledAt: true,
              submittedAt: true,
              completedAt: true,
              jobberVisitId: true,
              jobberOutboundTasks: unsentBooking,
              assignments: { where: { isCurrent: true }, select: { technician: { select: { displayName: true } } }, take: 1 },
            },
          },
        },
      }),
      // Booked in Jobber under the programme's name, with no stop: the same
      // three-way rule the inspections list uses for its quarter filter.
      this.prisma.inspection.findMany({
        where: {
          organizationId,
          tbpPlanStop: { is: null },
          status: { not: InspectionStatus.CANCELLED },
          propertywareBuildingId: { not: null },
          AND: [
            { jobberVisitTitle: { contains: TBP_TITLE_MARKER, mode: 'insensitive' } },
            { jobberVisitTitle: { contains: label, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          propertywareBuildingId: true,
          status: true,
          scheduledAt: true,
          submittedAt: true,
          completedAt: true,
          inspectionType: true,
          jobberVisitId: true,
          jobberVisitTitle: true,
          jobberOutboundTasks: unsentBooking,
          assignments: { where: { isCurrent: true }, select: { technician: { select: { displayName: true } } }, take: 1 },
        },
      }),
      doneInJobberVisits(this.prisma, organizationId, plan.quarterYear, plan.quarterNumber),
    ]);

    const candidates: Candidate[] = [];
    const add = (buildingId: string, visit: CoverageVisit, carriable = false) =>
      candidates.push({ buildingId, visit, rank: rankOf(visit), carriable });
    for (const stop of stops) {
      const buildingId = stop.propertywareBuildingId ?? stop.tenant.propertywareBuildingId;
      if (!buildingId) continue;
      // A cancelled inspection is no visit: the stop is what is left.
      const inspection = stop.inspection && stop.inspection.status !== InspectionStatus.CANCELLED ? stop.inspection : null;
      // Its job alone counts until there is an inspection: unscheduled here, a
      // visit stays on its old day in Jobber until Jobber takes the change, and
      // only the job is kept on the stop until then.
      const bookedInJobber = Boolean(inspection?.jobberVisitId ?? stop.jobberVisitId ?? (inspection ? null : stop.jobberJobId));
      // Sent with no day only while it has none: given one, or taken out of the
      // plan, what is left of that task says nothing about the visit.
      const stopSend = stop.status === TbpStopStatus.UNSCHEDULED ? jobberSend(stop.jobberTasks[0]) : null;
      add(buildingId, {
        stopId: stop.id,
        inspectionId: inspection?.id ?? null,
        inspectionType: stop.inspectionType,
        scheduledOn: dayOf(inspection?.scheduledAt ?? stop.scheduledOn),
        technician: inspection?.assignments[0]?.technician.displayName ?? stop.assignedTechnician?.displayName ?? null,
        inspectionStatus: inspection?.status ?? null,
        finishedOn: inspection ? finishedOn(inspection) : null,
        stopStatus: stop.status,
        bookedInJobber,
        fromJobber: false,
        previousLease: !stop.tenant.isActive,
        note: stop.blockedMessage,
        doneInJobber: null,
        jobberSend: bookedInJobber ? null : inspection ? inspectionSend(inspection) : stopSend,
      }, !stop.tenant.isActive && !stop.inspection && CARRIABLE_STOP_STATUSES.has(stop.status));
    }
    for (const inspection of jobberVisits) {
      // "Q4 2026" in some other part of the title is not the quarter it names.
      if (visitQuarter({ scheduledAt: inspection.scheduledAt, jobberVisitTitle: inspection.jobberVisitTitle }) !== label) continue;
      add(inspection.propertywareBuildingId!, {
        stopId: null,
        inspectionId: inspection.id,
        inspectionType: inspection.inspectionType,
        scheduledOn: dayOf(inspection.scheduledAt),
        technician: inspection.assignments[0]?.technician.displayName ?? null,
        inspectionStatus: inspection.status,
        finishedOn: finishedOn(inspection),
        stopStatus: null,
        bookedInJobber: Boolean(inspection.jobberVisitId),
        fromJobber: true,
        previousLease: false,
        note: null,
        doneInJobber: null,
        jobberSend: inspectionSend(inspection),
      });
    }
    for (const visit of doneInJobber) {
      const scheduledOn = businessDate(new Date(visit.startAt));
      if (benefitPackageQuarter(visit.title, scheduledOn) !== label) continue;
      add(visit.buildingId, {
        stopId: null,
        inspectionId: null,
        inspectionType: null,
        scheduledOn,
        technician: visit.technician,
        inspectionStatus: null,
        finishedOn: visit.completedAt ? businessDate(new Date(visit.completedAt)) : scheduledOn,
        stopStatus: null,
        bookedInJobber: true,
        fromJobber: true,
        previousLease: false,
        note: null,
        doneInJobber: { jobNumber: visit.jobNumber },
        jobberSend: null,
      });
    }

    const byBuilding = new Map<string, Candidate[]>();
    for (const candidate of candidates)
      byBuilding.set(candidate.buildingId, [...(byBuilding.get(candidate.buildingId) ?? []), candidate]);
    const bestOf = (list: Candidate[]) => list.reduce((best, next) => (betterThan(next, best) ? next : best));

    const inPackage = [...membership].filter(([, standing]) => standing.inPackage).map(([buildingId]) => buildingId);
    const leavers = [...byBuilding]
      .filter(([buildingId]) => membership.get(buildingId)?.inPackage !== true)
      .map(([buildingId, list]) => ({ buildingId, open: list.filter(isOpen) }))
      .filter(({ open }) => open.length);

    const [buildings, tenancies] = await Promise.all([
      this.prisma.propertywareBuilding.findMany({
        where: { organizationId, id: { in: [...inPackage, ...leavers.map(({ buildingId }) => buildingId)] } },
        select: { id: true, addressLine1: true, name: true, city: true },
      }),
      this.prisma.propertywareTenant.findMany({
        where: { organizationId, isActive: true, propertywareBuildingId: { in: inPackage } },
        select: { id: true, propertywareBuildingId: true, tbpEnrollment: true, zone: true, firstSyncedAt: true },
      }),
    ]);
    const buildingOf = new Map(buildings.map((building) => [building.id, building]));
    const addressOf = (buildingId: string) => {
      const building = buildingOf.get(buildingId);
      return building?.addressLine1?.trim() || building?.name || 'Unknown property';
    };
    // The leases the plan has a stop for, under any status: what adding a property would leave alone.
    const planned = new Set(stops.map((stop) => stop.propertywareTenantId));
    const leasesOf = new Map<string, { count: number; missing: number; zone: string | null; newest: Date | null }>();
    for (const tenancy of tenancies) {
      if (!isTbpEnrolled(tenancy.tbpEnrollment) || !isTbpZone(tenancy.zone)) continue;
      const buildingId = tenancy.propertywareBuildingId!;
      const was = leasesOf.get(buildingId) ?? { count: 0, missing: 0, zone: null, newest: null };
      leasesOf.set(buildingId, {
        count: was.count + 1,
        missing: was.missing + (planned.has(tenancy.id) ? 0 : 1),
        zone: was.zone ?? tenancy.zone?.trim() ?? null,
        newest: !was.newest || tenancy.firstSyncedAt > was.newest ? tenancy.firstSyncedAt : was.newest,
      });
    }

    const properties: QuarterCoverageProperty[] = inPackage.map((buildingId) => {
      const list = byBuilding.get(buildingId) ?? [];
      const best = list.length ? bestOf(list) : null;
      const leases = leasesOf.get(buildingId);
      return {
        buildingId,
        address: addressOf(buildingId),
        city: buildingOf.get(buildingId)?.city?.trim() || null,
        zone: leases?.zone ?? null,
        leases: leases?.count ?? 0,
        firstOnReport: leases?.newest?.toISOString() ?? null,
        group: best ? GROUP_OF_RANK[best.rank] : 'NONE',
        detail: best ? detailOf(best, today) : 'NOT_PLANNED',
        visit: best?.visit ?? null,
        previousLeaseOpen: list.filter((candidate) => candidate !== best && candidate.visit.previousLease && isOpen(candidate))
          .length,
        missingLeases: leases?.missing ?? 0,
        missingLeaseAction: missingLeaseAction(leases?.missing ?? 0, list),
      };
    });

    const leftWithOpenVisit: QuarterCoverageLeaver[] = leavers.map(({ buildingId, open }) => {
      // One Jobber has is the one to cancel, whatever else is planned there; then one on its way to it.
      const booked = open.filter(({ visit }) => visit.bookedInJobber);
      const published = open.filter(({ visit }) => !isOnlyPlanned(visit));
      return {
        buildingId,
        address: addressOf(buildingId),
        city: buildingOf.get(buildingId)?.city?.trim() || null,
        visit: bestOf([booked, published, open].find((list) => list.length)!).visit,
      };
    });

    // One hidden behind another visit counts only for a lease that visit was not
    // for: another unit's, or the tenant after the one it was for. Otherwise the
    // other was made in its place, and sending this again would send somebody twice.
    const notSentToJobber: CoveragePropertyVisit[] = properties.flatMap(({ buildingId, address, city, leases, visit: best }) =>
      (byBuilding.get(buildingId) ?? [])
        .filter(
          ({ visit }) =>
            canSendAgain(visit) && (visit === best || (!visit.previousLease && (leases > 1 || Boolean(best?.previousLease)))),
        )
        .map(({ visit }) => ({ buildingId, address, city, visit })),
    );

    const soonestFirst = (a: CoveragePropertyVisit, b: CoveragePropertyVisit) =>
      (a.visit.scheduledOn ?? '9999').localeCompare(b.visit.scheduledOn ?? '9999') || a.address.localeCompare(b.address);
    const groupOrder = (group: CoverageGroup) => COVERAGE_GROUPS.indexOf(group);
    return {
      planId: plan.id,
      quarterYear: plan.quarterYear,
      quarterNumber: plan.quarterNumber,
      today,
      properties: properties.sort(
        (a, b) =>
          groupOrder(a.group) - groupOrder(b.group) ||
          DETAIL_ORDER.get(a.detail)! - DETAIL_ORDER.get(b.detail)! ||
          (a.visit?.scheduledOn ?? '9999').localeCompare(b.visit?.scheduledOn ?? '9999') ||
          a.address.localeCompare(b.address),
      ),
      leftWithOpenVisit: leftWithOpenVisit.sort(soonestFirst),
      notSentToJobber: notSentToJobber.sort(soonestFirst),
    };
  }
}

/**
 * The same reading for the dashboard's quarter card (the office, 2026-12-10:
 * the card said 389 of 393 while this tab said 389 of 409), so the two never
 * count differently. Nothing here is held between calls.
 */
export function readQuarterCoverage(prisma: PrismaService, organizationId: string, planId: string, now?: Date) {
  return new QuarterCoverageService(prisma).coverage(organizationId, planId, now);
}
