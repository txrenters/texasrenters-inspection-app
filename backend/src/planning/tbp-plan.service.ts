import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  InspectionStatus,
  InspectionType,
  JobberOutboundKind,
  TbpPlanStatus,
  TbpStopStatus,
  TbpUnitResolution,
} from '@prisma/client';
import type { Prisma, TbpOrderSource } from '@prisma/client';
import {
  MAX_CARRY_BACK_QUARTERS,
  type AddToQuarterResult,
  type PriorRank,
  type Quarter,
  type RotationCandidate,
  type TbpInspectionReason,
  type TbpInspectionType,
  FILTER_SIZE_IN_TEXT,
  carryForwardOrder,
  detailsNamingInspection,
  isTbpZone,
  managementPlanExcludesHvac,
  monthOfPlan,
  previousQuarter,
  quarterLabel,
  quarterStart,
  tbpInspectionFor,
  tbpServicesLine,
  tbpServicesLineFromTenancy,
  tbpVisitDetails,
  type TbpVisitInfo,
  tenancyZoneLabel,
  unitFilterSizes,
  withInspectionLink,
} from '@texasrenters/shared';

import { visitAccess } from '../admin/property-details-view';
import { leftBenefitPackage, SERVICE_SWITCHES_SELECT } from '../admin/property-service-status';
import { type AuthenticatedUser, auditActor } from '../common/auth';
import { businessDate } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { isDoneInspectionStatus, UPCOMING_INSPECTION_STATUSES } from '../common/inspection-done';
import { PrismaService } from '../common/prisma.service';
import {
  addressKeyCandidates,
  buildAddressIndex,
  buildLooseAddressIndex,
  looseAddressKey,
  matchBuildingWithFallback,
  normalizeAddressKey,
} from '../integrations/jobber/jobber.address';
import { getJobberConfig } from '../integrations/jobber/jobber.config';
import { requestVisitPush } from '../integrations/jobber/jobber.outbound';
import { isTbpEnrolled } from '../integrations/propertyware/propertyware.tenant-report';
import { webOrigin } from './tbp-publish.service';

/**
 * What the office calls the programme, lowercased for the SQL comparison.
 *
 * The same phrase `DEFAULT_VISIT_TYPE_RULES` files under `AC_FILTER_DELIVERY`.
 * Kept as one constant rather than repeated inline so the bootstrap and the
 * classifier cannot end up looking for different things.
 */
export const TBP_TITLE_MARKER = 'tenant benefit package';

/**
 * The tenancy fields generation needs, and no more.
 *
 * Selected explicitly rather than taking the whole row because several of these
 * -- the filter sizes, the zone, the plans the visit's type is decided from --
 * are copied onto the stop and frozen there, and a reader should be able to see
 * at a glance which parts of a tenancy a published plan depends on.
 */
const TENANT_SELECT = {
  id: true,
  externalId: true,
  leaseName: true,
  startDate: true,
  zone: true,
  addressLine1: true,
  postalCode: true,
  hvacFilterSizes: true,
  hvacFilterLocation: true,
  managementPlan: true,
  hvacPlan: true,
  propertywareBuildingId: true,
  unitExternalId: true,
  unitName: true,
  // What the visit's Details tell the technician: the tenant's contact, and
  // the building's key information and codes (`planVisitInfo`).
  contactName: true,
  contactPhones: true,
  contactEmail: true,
  building: { select: { details: true } },
} satisfies Prisma.PropertywareTenantSelect;

type PlanTenant = Prisma.PropertywareTenantGetPayload<{ select: typeof TENANT_SELECT }>;

/**
 * The filter sizes one stop is for: the building's, narrowed to the unit's own
 * where the office labels the building's by unit.
 *
 * `unitFilterSizes` returning an empty list is an answer, not a miss -- a unit
 * whose building lists sizes, all of them labelled for its neighbours, has none
 * of its own. Falling back to the building's there would send a technician to
 * change next door's filter, so only a null (nothing labelled at all) falls
 * back.
 */
export const stopFilterSizes = (sizes: readonly string[], unit: Pick<ResolvedUnit, 'unit' | 'units'>): string[] =>
  unit.unit && unit.units ? (unitFilterSizes(sizes, unit.unit, unit.units) ?? [...sizes]) : [...sizes];

interface ResolvedUnit {
  unitId: string | null;
  leaseId: string | null;
  resolution: TbpUnitResolution;
  /** The unit's name and address, and every unit of its building, when a unit was found. */
  unit?: { name: string; addressLine1: string | null } | null;
  units?: { name: string; addressLine1: string | null }[];
}

export interface GenerationResult {
  planId: string;
  quarter: Quarter;
  stopCount: number;
  blockedCount: number;
  unverifiedEnrollmentCount: number;
  regenerated: boolean;
}

/** A unit's name, abbreviation or address, compared without case or punctuation. */
const unitKey = (label: string | null | undefined) =>
  (label ?? '').toLowerCase().replace(/[^a-z0-9/]+/g, ' ').trim();

/**
 * The same, without the word naming what it is: "Unit 1/2", "Apt 1/2" and
 * "#1/2" are all "1/2". One side of a report often writes the word and the
 * other does not (the office, 2026-10-02: a grouped building still asked for
 * its units).
 */
const bareUnitKey = (label: string | null | undefined) =>
  unitKey(label).replace(/^(?:unit|units|apt|apartment|suite|ste|no|number)\s+/, '');

/**
 * The unit the tenant report says a tenancy is in, when it names one of its
 * building's: by Propertyware's own id, or by a name, abbreviation or address
 * only one of them answers to -- as written first, and then without a word
 * like "Unit" on either side. Null when it says nothing, or nothing certain.
 */
export function unitFromReport<Unit extends { id: string; externalId: string; name: string; abbreviation: string | null; addressLine1: string | null }>(
  units: readonly Unit[],
  tenant: { unitExternalId: string | null; unitName: string | null },
): Unit | null {
  if (tenant.unitExternalId) {
    const byId = units.find((unit) => unit.externalId === tenant.unitExternalId);
    if (byId) return byId;
  }
  for (const key of [unitKey, bareUnitKey]) {
    const wanted = key(tenant.unitName);
    if (!wanted) return null;
    const answering = units.filter((unit) =>
      [unit.name, unit.abbreviation, unit.addressLine1].some((label) => key(label) === wanted),
    );
    // Two units answering is not an answer, and no looser reading makes it one.
    if (answering.length) return answering.length === 1 ? answering[0]! : null;
  }
  return null;
}

/** One row of the office's sheet of visit Details for a quarter. */
export interface OfficeDetailsRow {
  address: string;
  city?: string | null;
  postalCode?: string | null;
  details: string;
}

type OfficeDetailsAddress = Pick<OfficeDetailsRow, 'address' | 'city' | 'postalCode'>;

/** What an import of the office's sheet matched, for the coordinator to check. */
export interface OfficeDetailsImport {
  planId: string;
  rows: number;
  matched: number;
  unmatched: OfficeDetailsAddress[];
  ambiguous: OfficeDetailsAddress[];
  duplicates: OfficeDetailsAddress[];
  stopsWithoutOfficeDetails: number;
}

/** The most rows one sheet may hold: the programme is a few hundred tenancies. */
export const MAX_OFFICE_DETAILS_ROWS = 2000;

/** A visit whose filter size Propertyware does not hold, for the office to chase. */
export interface TenancyWithoutFilterSize {
  stopId: string;
  tenancyId: string;
  address: string;
}

/** What re-reading a quarter's filter sizes from the tenant report changed. */
export interface FilterSizeRefresh {
  planId: string;
  stops: number;
  /** Stops whose frozen sizes were out of date. */
  updated: number;
  /** Of those, the ones whose visit Details were rewritten from the new sizes. */
  detailsRewritten: number;
  /** Published visits queued for the corrected text in Jobber. */
  jobberQueued: number;
  /** Sizes updated, but the Details left as a coordinator wrote them. */
  keptOverridden: number;
  /** Left alone: the visit has been walked or called off, and is history. */
  keptFinished: number;
  /** Left alone: somebody edited this visit's text in the console, and their words win. */
  keptEditedInConsole: number;
  /** Left alone: the unit it is booked at is no longer active, so its own sizes cannot be told from the building's. */
  keptUnresolvedUnit: number;
  /** Changed here, but this server does not send edits to Jobber. */
  notSentToJobber: number;
  /** Stops that threw. The rest still committed. */
  failed: number;
  /** Whether Jobber edits are switched off on this server at all. */
  jobberPushDisabled: boolean;
  /** Still says "Update filter sizes", because the report holds no size to use. */
  stillMissing: TenancyWithoutFilterSize[];
}

@Injectable()
export class TbpPlanService {
  private readonly logger = new Logger(TbpPlanService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Build, or rebuild, the draft plan for a quarter.
   *
   * Idempotent by construction: the plan is upserted on
   * `(organization, year, quarter)` and every stop on `(plan, tenancy)`, and
   * the ordering is deterministic. Running this every day inside the planning
   * window produces the same draft, which is what lets the cron be a window
   * rather than a single date it can miss.
   *
   * A plan that is no longer DRAFT is never touched. Once a coordinator has
   * published, the quarter is several hundred real appointments and a
   * regeneration would be rewriting history.
   */
  async generate(organizationId: string, quarter: Quarter): Promise<GenerationResult> {
    const existing = await this.prisma.tbpQuarterPlan.findUnique({
      where: {
        organizationId_quarterYear_quarterNumber: {
          organizationId,
          quarterYear: quarter.year,
          quarterNumber: quarter.quarter,
        },
      },
      select: { id: true, status: true },
    });
    // A published quarter is regenerated too, for the visits it has not created
    // yet (the office, 2026-09-20: "I should be able to rebuild it", on a
    // quarter whose publish had failed). Every stop that already has an
    // inspection is left exactly as it is -- `editableStop` -- so a rebuild can
    // only touch what nobody has been sent to yet. A quarter mid-publish or
    // cancelled is not regenerated.
    if (
      existing &&
      existing.status !== TbpPlanStatus.DRAFT &&
      existing.status !== TbpPlanStatus.PUBLISHED &&
      existing.status !== TbpPlanStatus.PUBLISH_FAILED
    )
      throw new ApplicationError(
        409,
        'PLAN_NOT_DRAFT',
        `The ${quarterLabel(quarter)} plan is ${existing.status.toLowerCase()} and cannot be regenerated.`,
      );

    const { enrolled, unverified } = await this.enrolledTenancies(organizationId);
    const priorQuarters = await this.ordersForRotation(organizationId, quarter);
    const ranked = carryForwardOrder(enrolled.map(rotationCandidate), priorQuarters);
    const previousTechnician = previousTechnicians(priorQuarters);

    const byExternalId = new Map(enrolled.map((tenant) => [tenant.externalId, tenant]));
    const generationRunId = randomUUID();

    const plan = await this.prisma.tbpQuarterPlan.upsert({
      where: {
        organizationId_quarterYear_quarterNumber: {
          organizationId,
          quarterYear: quarter.year,
          quarterNumber: quarter.quarter,
        },
      },
      create: {
        organizationId,
        quarterYear: quarter.year,
        quarterNumber: quarter.quarter,
        quarterStartsOn: quarterStart(quarter),
        generationRunId,
        // A seed, not a constant: k-means++ needs randomness to escape a bad
        // start, and storing the draw is what makes the result reproducible.
        randomSeed: Math.floor(Math.random() * 2_147_483_647),
        unverifiedEnrollmentCount: unverified,
      },
      update: { generationRunId, generatedAt: new Date(), unverifiedEnrollmentCount: unverified },
      select: { id: true, officeDetailsRows: true },
    });

    const office = matchOfficeDetails(officeRowsFrom(plan.officeDetailsRows), enrolled);

    let blockedCount = 0;
    // Sequentially, in chunks. Unit resolution is several queries per tenancy
    // and there are a few hundred of them; firing them all at once buys
    // nothing and risks exhausting the pool the rest of the API is sharing.
    for (const batch of chunk(ranked, 25)) {
      for (const stop of batch) {
        const tenant = byExternalId.get(stop.tenantExternalId);
        if (!tenant) continue;
        const blocked = await this.upsertStop(organizationId, plan.id, tenant, stop, quarter, {
          officeDetails: office.byTenantId.get(tenant.id) ?? null,
          previousTechnicianId: previousTechnician.get(tenant.externalId) ?? null,
        });
        if (blocked) blockedCount += 1;
      }
    }

    // Anything left from a previous run whose tenancy is no longer enrolled.
    // Only untouched, unpublished stops: a coordinator's edit or a published
    // row is a decision, and a regeneration must not quietly reverse it.
    const stale = {
      planId: plan.id,
      inspectionId: null,
      // One in Jobber's Unscheduled list stays: deleting it here would leave
      // its visit there with nothing in the console to say whose it is.
      jobberVisitId: null,
      propertywareTenantId: { notIn: enrolled.map((tenant) => tenant.id) },
      sequenceOverriddenAt: null,
      scheduleOverriddenAt: null,
      technicianOverriddenAt: null,
      inspectionTypeOverriddenAt: null,
      visitTitleOverriddenAt: null,
      visitDetailsOverriddenAt: null,
      onSiteMinutesOverriddenAt: null,
      unitOverriddenAt: null,
    } satisfies Prisma.TbpQuarterPlanStopWhereInput;
    const { count: removed } = await this.prisma.tbpQuarterPlanStop.deleteMany({
      where: { ...stale, status: { in: [TbpStopStatus.PLANNED, TbpStopStatus.BLOCKED] } },
    });
    const removedOutsideThePackage = await this.removeUnsentOutsideThePackage(stale);

    const stopCount = await this.prisma.tbpQuarterPlanStop.count({ where: { planId: plan.id } });
    await this.prisma.tbpQuarterPlan.update({
      where: { id: plan.id },
      data: { stopCount, blockedCount },
    });

    this.logger.log({
      event: 'tbp_plan_generated',
      organizationId,
      quarter: quarterLabel(quarter),
      planId: plan.id,
      regenerated: Boolean(existing),
      stopCount,
      blockedCount,
      unverifiedEnrollmentCount: unverified,
      removedUnenrolled: removed,
      removedOutsideThePackage,
      officeDetailsMatched: office.byTenantId.size,
    });

    return {
      planId: plan.id,
      quarter,
      stopCount,
      blockedCount,
      unverifiedEnrollmentCount: unverified,
      regenerated: Boolean(existing),
    };
  }

  /**
   * Give a property in the package a visit in a quarter already built (the
   * office, 2026-11-20, from the plan's Coverage tab): one whose lease began
   * after the build, so the quarter has no stop for it. Each of its enrolled
   * leases with no stop gets one, at the end of the queue and with no day: the
   * office gives it a day in its window, and "Publish the rest" books it in
   * Jobber.
   *
   * Only this property's stops are written. A rebuild (`generate`) would add it
   * too, but it re-plans every visit not yet booked, which a button on one row
   * must not do. A lease that already has a stop keeps it as it is -- excluded
   * included, which is a decision -- so a second press adds nothing.
   *
   * A visit the quarter made for a lease at the property that has ended since
   * is never joined by a second (the office, 2026-11-20: one property offered
   * both "give the old visit a day" and "add a new one", which would have sent
   * Jobber two). One already booked stands, and is changed rather than doubled.
   * One still waiting for its day -- on Jobber's Unscheduled list, or never sent
   * -- is carried over to the new lease: it keeps its place and its Jobber
   * visit, takes the new lease's Details, and "Publish the rest" gives that same
   * visit its day.
   */
  async addToQuarter(user: AuthenticatedUser, planId: string, buildingId: string): Promise<AddToQuarterResult> {
    const organizationId = user.organizationId;
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { id: true, status: true, quarterYear: true, quarterNumber: true, officeDetailsRows: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    const quarter: Quarter = { year: plan.quarterYear, quarter: plan.quarterNumber as Quarter['quarter'] };
    // The plans a rebuild may touch: never one mid-publish, nor one called off.
    if (
      plan.status !== TbpPlanStatus.DRAFT &&
      plan.status !== TbpPlanStatus.PUBLISHED &&
      plan.status !== TbpPlanStatus.PUBLISH_FAILED
    )
      throw new ApplicationError(
        409,
        'PLAN_NOT_OPEN',
        `The ${quarterLabel(quarter)} plan is ${plan.status.toLowerCase().replace('_', ' ')}, so nothing can be added to it.`,
      );

    const { enrolled } = await this.enrolledTenancies(organizationId);
    const here = enrolled.filter((tenant) => tenant.propertywareBuildingId === buildingId);
    if (!here.length)
      throw new ApplicationError(
        409,
        'NOT_IN_PACKAGE',
        'This property is not in the benefit package, so the quarter has no visit to give it.',
      );

    const existing = await this.prisma.tbpQuarterPlanStop.findMany({
      where: { planId: plan.id, propertywareTenantId: { in: here.map((tenant) => tenant.id) } },
      select: { id: true, propertywareTenantId: true },
    });
    const missing = here.filter((tenant) => !existing.some((stop) => stop.propertywareTenantId === tenant.id));
    const kept = existing.map((stop) => stop.id);
    if (!missing.length) return { planId: plan.id, added: [], kept, carried: [] };

    const ended = await this.prisma.tbpQuarterPlanStop.findMany({
      where: {
        planId: plan.id,
        propertywareBuildingId: buildingId,
        tenant: { isActive: false },
        status: { not: TbpStopStatus.EXCLUDED },
      },
      select: { id: true, status: true, sequence: true, inspectionId: true, inspection: { select: { status: true, scheduledAt: true } } },
    });
    const booked = ended.find((stop) => stop.inspection && UPCOMING_INSPECTION_STATUSES.includes(stop.inspection.status));
    if (booked)
      throw new ApplicationError(
        409,
        'ALREADY_BOOKED',
        `This property already has a visit booked this quarter, on ${booked.inspection!.scheduledAt.toISOString().slice(0, 10)}, made for its previous lease. Change that visit rather than add a second.`,
      );
    const waiting = ended.filter((stop) => !stop.inspectionId && CARRIABLE_STOP_STATUSES.includes(stop.status));
    // One for one only: which of two units' visits is whose is not a guess to make here.
    const carry = missing.length === 1 && waiting.length === 1 ? { stop: waiting[0]!, tenant: missing[0]! } : null;
    if (carry)
      await this.prisma.tbpQuarterPlanStop.update({
        where: { id: carry.stop.id },
        data: {
          propertywareTenantId: carry.tenant.id,
          tenantExternalId: carry.tenant.externalId,
          // The words, the door and the kind of visit chosen for the previous
          // lease were about that lease; the new one's are worked out afresh.
          visitTitleOverriddenAt: null,
          visitDetailsOverriddenAt: null,
          unitOverriddenAt: null,
          inspectionTypeOverriddenAt: null,
        },
      });

    // Where it stood in earlier quarters, as a rebuild would carry it; the end
    // of the queue for its place in this one, which is already laid out.
    const priorQuarters = await this.ordersForRotation(organizationId, quarter);
    const ranked = new Map(carryForwardOrder(missing.map(rotationCandidate), priorQuarters).map((rank) => [rank.tenantExternalId, rank]));
    const previousTechnician = previousTechnicians(priorQuarters);
    const office = matchOfficeDetails(officeRowsFrom(plan.officeDetailsRows), here);
    const last = await this.prisma.tbpQuarterPlanStop.aggregate({ where: { planId: plan.id }, _max: { sequence: true } });

    let sequence = last._max.sequence ?? 0;
    let blocked = 0;
    for (const tenant of missing) {
      // A visit carried over keeps its place in the queue.
      const carriedTo = carry && carry.tenant === tenant ? carry.stop : null;
      if (!carriedTo) sequence += 1;
      const rank = ranked.get(tenant.externalId)!;
      const at = carriedTo ? carriedTo.sequence : sequence;
      const isBlocked = await this.upsertStop(organizationId, plan.id, tenant, { ...rank, sequence: at }, quarter, {
        officeDetails: office.byTenantId.get(tenant.id) ?? null,
        previousTechnicianId: previousTechnician.get(tenant.externalId) ?? null,
      });
      if (isBlocked) blocked += 1;
    }

    const carried = carry ? [carry.stop.id] : [];
    const added = (
      await this.prisma.tbpQuarterPlanStop.findMany({
        where: { planId: plan.id, propertywareTenantId: { in: missing.map((tenant) => tenant.id) } },
        select: { id: true },
        orderBy: { sequence: 'asc' },
      })
    )
      .map((stop) => stop.id)
      .filter((id) => !carried.includes(id));
    const stopCount = await this.prisma.tbpQuarterPlanStop.count({ where: { planId: plan.id } });
    await this.prisma.tbpQuarterPlan.update({
      where: { id: plan.id },
      data: { stopCount, ...(blocked ? { blockedCount: { increment: blocked } } : {}) },
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_PROPERTY_ADDED',
        entityType: 'TbpQuarterPlan',
        entityId: plan.id,
        metadata: { quarter: quarterLabel(quarter), buildingId, stopIds: added, keptStopIds: kept, carriedStopIds: carried },
      },
    });
    this.logger.log({
      event: 'tbp_plan_property_added',
      organizationId,
      planId: plan.id,
      quarter: quarterLabel(quarter),
      buildingId,
      added: added.length,
      kept: kept.length,
      carried: carried.length,
      blocked,
    });

    return { planId: plan.id, added, kept, carried };
  }

  /**
   * A stale visit with no day in a zone the package does not cover, when none
   * of it ever reached Jobber.
   *
   * Zone 5 left the package on 2026-10-02 and its stops went with the next
   * generation -- except the ones a publish had already sent to Jobber's
   * Unscheduled list, which the clean-up above keeps. One of those had never
   * got there: its booking was refused for want of a Jobber property until one
   * was matched by its address, and on 2026-10-16 it was queued again. Nothing
   * of it is in Jobber, so it goes, and its queued booking with it
   * (`onDelete: Cascade`).
   *
   * Only while that is so: no visit or job on the stop, and no task that made
   * one -- a job made before its visit failed is in Jobber too, and a visit
   * being unscheduled from a day still is. What is in Jobber stays for the
   * office, in any zone.
   */
  private async removeUnsentOutsideThePackage(stale: Prisma.TbpQuarterPlanStopWhereInput): Promise<number> {
    const unsent = {
      ...stale,
      status: TbpStopStatus.UNSCHEDULED,
      jobberJobId: null,
      jobberTasks: { every: { kind: JobberOutboundKind.TBP_JOB_UNSCHEDULED, jobberJobId: null, jobberVisitId: null } },
    } satisfies Prisma.TbpQuarterPlanStopWhereInput;
    const candidates = await this.prisma.tbpQuarterPlanStop.findMany({ where: unsent, select: { id: true, zone: true } });
    const outside = candidates.filter((stop) => !isTbpZone(stop.zone)).map((stop) => stop.id);
    if (!outside.length) return 0;
    const { count } = await this.prisma.tbpQuarterPlanStop.deleteMany({ where: { ...unsent, id: { in: outside } } });
    return count;
  }

  /**
   * Take the office's sheet of visit Details for the quarter.
   *
   * The office writes each tenancy's services line by hand -- "Filter Change:
   * 20x25x1 + Pest Control + Occupied Inspection (Basic Plan - Opted Out HVAC
   * Plan)" -- and those are the Details the quarter's visits carry (the office,
   * 2026-09-16), with the inspection made an HVAC inspection where the rule
   * applies. A tenancy the sheet does not cover gets a line written the same
   * way from the tenant report.
   *
   * The rows are kept whole on the plan, so a regeneration matches them to the
   * tenancies it adds; importing again replaces them. Only a draft takes a
   * sheet: a published stop's Details are what Jobber was sent.
   */
  async importOfficeDetails(
    user: AuthenticatedUser,
    planId: string,
    input: readonly OfficeDetailsRow[],
  ): Promise<OfficeDetailsImport> {
    const organizationId = user.organizationId;
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { id: true, status: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    if (plan.status !== TbpPlanStatus.DRAFT)
      throw new ApplicationError(409, 'PLAN_NOT_DRAFT', 'Visit Details can only be imported into a draft plan.');
    if (input.length > MAX_OFFICE_DETAILS_ROWS)
      throw new ApplicationError(
        422,
        'TOO_MANY_ROWS',
        `A sheet can hold at most ${MAX_OFFICE_DETAILS_ROWS} rows; this one has ${input.length}.`,
      );

    const rows = cleanOfficeRows(input);
    await this.prisma.tbpQuarterPlan.update({
      where: { id: plan.id },
      data: { officeDetailsRows: rows as unknown as Prisma.InputJsonValue, officeDetailsImportedAt: new Date() },
    });

    const stops = await this.prisma.tbpQuarterPlanStop.findMany({
      where: { planId: plan.id, organizationId },
      select: {
        id: true,
        status: true,
        inspectionId: true,
        inspectionType: true,
        hvacFilterSizes: true,
        visitDetailsOverriddenAt: true,
        tenant: { select: TENANT_SELECT },
      },
    });
    // Matched against every stop, published or not, so a row for a tenancy the
    // coordinator excluded is not reported as an address nobody recognises.
    const match = matchOfficeDetails(
      rows,
      stops.map((stop) => stop.tenant),
    );

    let withoutOfficeDetails = 0;
    for (const stop of stops) {
      if (!editableStop(stop)) continue;
      const officeDetails = match.byTenantId.get(stop.tenant.id) ?? null;
      if (!officeDetails) withoutOfficeDetails += 1;
      await this.prisma.tbpQuarterPlanStop.update({
        where: { id: stop.id },
        // Details a coordinator wrote are sent as written; the sheet's line is
        // still kept on the stop, beside them.
        data: stop.visitDetailsOverriddenAt
          ? { officeDetails }
          : {
              officeDetails,
              visitDetails: planVisitDetails(
                { ...stop.tenant, hvacFilterSizes: stop.hvacFilterSizes },
                stop.inspectionType as TbpInspectionType,
                officeDetails,
              ),
            },
      });
    }

    const summary: OfficeDetailsImport = {
      planId: plan.id,
      rows: rows.length,
      matched: match.byTenantId.size,
      unmatched: match.unmatched.map(addressOf),
      ambiguous: match.ambiguous.map(addressOf),
      duplicates: match.duplicates.map(addressOf),
      stopsWithoutOfficeDetails: withoutOfficeDetails,
    };

    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_OFFICE_DETAILS_IMPORTED',
        entityType: 'TbpQuarterPlan',
        entityId: plan.id,
        // Counts only: the rows carry addresses and whatever the office typed.
        metadata: {
          rows: summary.rows,
          matched: summary.matched,
          unmatched: summary.unmatched.length,
          ambiguous: summary.ambiguous.length,
          duplicates: summary.duplicates.length,
          stopsWithoutOfficeDetails: withoutOfficeDetails,
        },
      },
    });

    return summary;
  }

  /**
   * Re-reads every stop's filter sizes from the tenant report as it stands now.
   *
   * A stop freezes its filter sizes when the quarter is generated, on purpose:
   * the console shows, and Jobber receives, exactly what a coordinator
   * reviewed. The cost of that is what the office reported on 2026-09-22 --
   * 131 of Q4's visits say "Update filter sizes", the office puts the size into
   * Propertyware, the nightly sync stores it, and the visit goes on saying
   * "Update filter sizes" forever, because nothing was ever able to thaw the
   * snapshot. There was no refresh of any kind: not a button, not an endpoint,
   * not a script.
   *
   * So the freeze stays and this is the thaw, asked for rather than automatic.
   * Details a coordinator wrote are never rewritten -- their sizes are updated
   * underneath so the next edit starts from the truth, but the words are
   * theirs. A published stop is included, which is the whole point: those are
   * the visits a technician will be handed. Its Jobber visit is queued for the
   * corrected text, and its inspection carries the same.
   *
   * `stillMissing` is the other half of the answer. A refresh cannot invent a
   * size Propertyware does not hold, and 126 tenancies hold nothing but "Not
   * Completed", "UPDATE" or ".". Naming them here is what lets the office fix
   * them at the source instead of finding out one visit at a time.
   */
  async refreshFilterSizes(user: AuthenticatedUser, planId: string): Promise<FilterSizeRefresh> {
    const { organizationId } = user;
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { id: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'That quarter plan does not exist.');

    const stops = await this.prisma.tbpQuarterPlanStop.findMany({
      where: { planId, organizationId, status: { not: TbpStopStatus.EXCLUDED } },
      select: {
        id: true,
        status: true,
        inspectionId: true,
        inspectionType: true,
        hvacFilterSizes: true,
        visitDetails: true,
        visitDetailsOverriddenAt: true,
        officeDetails: true,
        propertywareUnitId: true,
        tenant: { select: TENANT_SELECT },
        // The inspection decides whether this visit may be rewritten at all,
        // and its Details are what Jobber is actually sent.
        inspection: { select: { id: true, status: true, jobberVisitDetails: true } },
      },
      orderBy: { id: 'asc' },
    });

    const pushEdits = getJobberConfig().pushEditsEnabled;
    const result: FilterSizeRefresh = {
      planId,
      stops: stops.length,
      updated: 0,
      detailsRewritten: 0,
      jobberQueued: 0,
      keptOverridden: 0,
      keptFinished: 0,
      keptEditedInConsole: 0,
      keptUnresolvedUnit: 0,
      notSentToJobber: 0,
      failed: 0,
      jobberPushDisabled: !pushEdits,
      stillMissing: [],
    };

    for (const stop of stops) {
      const tenant = stop.tenant;

      /**
       * A visit that has been walked, or called off, is history.
       *
       * `AdminService.updateJobberVisit` refuses the same two statuses before
       * writing the same column, and for the same reason: `jobberVisitDetails`
       * is the record of what the technician was told, and the old text is not
       * kept anywhere. Rewriting it would destroy that, and the Jobber edit
       * behind it would be an edit to a visit somebody already completed. The
       * endpoint takes any plan id, including a quarter that ended months ago,
       * so this is the ordinary case rather than an unlikely one. Walked means
       * submitted (`DONE_INSPECTION_STATUSES`), not only completed: nobody
       * finalizes any more.
       */
      if (
        stop.inspection &&
        (isDoneInspectionStatus(stop.inspection.status) ||
          stop.inspection.status === InspectionStatus.CANCELLED)
      ) {
        result.keptFinished += 1;
        continue;
      }

      /**
       * The unit a coordinator chose, or the one generation resolved.
       *
       * Read back from the stop rather than matched again -- except that a unit
       * deactivated since generation no longer comes back, and
       * `stopFilterSizes` would then quietly widen this visit to the whole
       * building's sizes. For a house of several units that is somebody else's
       * filter, so the stop is left exactly as the coordinator last saw it and
       * counted for them to look at.
       */
      let unit: Pick<ResolvedUnit, 'unit' | 'units'> = { unit: null, units: undefined };
      if (tenant.propertywareBuildingId && stop.propertywareUnitId) {
        unit = await this.chosenUnit(organizationId, tenant.propertywareBuildingId, stop.propertywareUnitId);
        if (!unit.unit) {
          result.keptUnresolvedUnit += 1;
          continue;
        }
      }
      const sizes = stopFilterSizes(tenant.hvacFilterSizes, unit);

      // What the visit would say. Measured against the rule the writer prints
      // by, not by counting the array: an entry with no size in it -- a note
      // about a reusable filter -- is kept on the tenancy but printed by
      // nothing, so an array holding only those is a visit still asking the
      // office to update the filter sizes.
      if (!sizes.some((size) => FILTER_SIZE_IN_TEXT.test(size)))
        result.stillMissing.push({
          stopId: stop.id,
          tenancyId: tenant.id,
          address: tenant.addressLine1 ?? '(no address on the tenancy)',
        });

      const same =
        sizes.length === stop.hvacFilterSizes.length &&
        sizes.every((size, index) => size === stop.hvacFilterSizes[index]);
      if (same) continue;

      const details = stop.visitDetailsOverriddenAt
        ? null
        : planVisitDetails({ ...tenant, hvacFilterSizes: sizes }, stop.inspectionType as TbpInspectionType, stop.officeDetails);
      if (details === null) result.keptOverridden += 1;

      /**
       * Whether the words actually changed, as against the sizes behind them.
       *
       * A size can move without the line moving -- the office reorders the
       * cells, or corrects a size the writer never printed -- and Jobber should
       * not be touched for that. Only a stop whose rendered Details differ
       * reaches an appointment.
       */
      const rewritten = details !== null && details !== stop.visitDetails;
      if (rewritten) result.detailsRewritten += 1;

      /**
       * Whether the inspection still says what this plan last wrote.
       *
       * A coordinator editing a published visit from the console writes
       * `Inspection.jobberVisitDetails` directly and never touches the stop, so
       * `visitDetailsOverriddenAt` is null and there is no flag to read. What
       * there is, is the text: publish wrote the stop's Details plus the link,
       * and so does this. Anything else is somebody's own words, and they win.
       */
      const link = (text: string) => withInspectionLink(text, `${webOrigin()}/inspections/${stop.inspectionId}`);
      const consoleEdited =
        Boolean(stop.inspection) &&
        stop.visitDetails !== null &&
        stop.inspection!.jobberVisitDetails !== null &&
        stop.inspection!.jobberVisitDetails !== stop.visitDetails &&
        stop.inspection!.jobberVisitDetails !== link(stop.visitDetails);
      const touchesInspection = rewritten && Boolean(stop.inspectionId) && !consoleEdited;
      if (rewritten && stop.inspectionId && consoleEdited) result.keptEditedInConsole += 1;
      // Changed here, and Jobber will not be told, which the office has to know
      // before it trusts the visit in front of the technician.
      if (touchesInspection && !pushEdits) result.notSentToJobber += 1;

      /**
       * One stop at a time, and one stop's failure is not the quarter's.
       *
       * Several hundred short transactions cannot be one long one, and a throw
       * partway through would otherwise leave the quarter half refreshed with
       * no audit of what moved. Every stop that did move is already committed,
       * so the count is true either way.
       */
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.tbpQuarterPlanStop.update({
            where: { id: stop.id },
            data: { hvacFilterSizes: sizes, ...(rewritten ? { visitDetails: details } : {}) },
          });
          if (touchesInspection) {
            // The link back to the inspection is what the technician follows
            // out of the Jobber visit. Publish puts it there; writing the bare
            // rendered text here would take it away again.
            await tx.inspection.update({
              where: { id: stop.inspectionId!, organizationId },
              data: { jobberVisitDetails: link(details!) },
            });
            if (pushEdits) {
              const queued = await requestVisitPush(tx, {
                organizationId,
                inspectionId: stop.inspectionId!,
                kind: JobberOutboundKind.VISIT_EDIT,
                requestedById: user.id,
              });
              if (queued) result.jobberQueued += 1;
            }
          }
        });
        result.updated += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `Filter sizes could not be refreshed for stop ${stop.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    await this.prisma.auditLog.create({
      data: {
        organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_FILTER_SIZES_REFRESHED',
        entityType: 'TbpQuarterPlan',
        entityId: planId,
        // Counts, and how many tenancies still hold no size. Never the sizes or
        // the addresses themselves.
        metadata: {
          stops: result.stops,
          updated: result.updated,
          detailsRewritten: result.detailsRewritten,
          jobberQueued: result.jobberQueued,
          keptOverridden: result.keptOverridden,
          keptFinished: result.keptFinished,
          keptEditedInConsole: result.keptEditedInConsole,
          keptUnresolvedUnit: result.keptUnresolvedUnit,
          notSentToJobber: result.notSentToJobber,
          failed: result.failed,
          stillMissing: result.stillMissing.length,
        },
      },
    });

    this.logger.log(
      `Filter sizes refreshed for plan ${planId}: ${result.updated} of ${result.stops} stops changed, ` +
        `${result.keptFinished} already finished, ${result.keptEditedInConsole} edited in the console, ` +
        `${result.failed} failed, ${result.stillMissing.length} tenancies still hold no size.`,
    );
    return result;
  }

  /**
   * A coordinator deciding a stop is an HVAC or an occupied inspection.
   *
   * The rule reads a tenant report typed by hand, and some tenancies are
   * flagged for exactly this -- a Premium plan whose HVAC plan is blank, say.
   * Not a BX or MX tenancy's HVAC inspection, though: that one is the office's
   * rule, not a reading of the report, and is refused. The choice
   * sticks through regeneration, and the Details follow it: Details a
   * coordinator wrote keep their words, with only the inspection on their
   * services line renamed. A length a coordinator set stays. The day it sits on
   * is measured again by `TbpStopEditService`, which is how the console asks.
   */
  async setInspectionType(user: AuthenticatedUser, stopId: string, inspectionType: TbpInspectionType) {
    const stop = await this.prisma.tbpQuarterPlanStop.findFirst({
      where: { id: stopId, organizationId: user.organizationId },
      select: {
        id: true,
        planId: true,
        status: true,
        inspectionId: true,
        inspectionType: true,
        officeDetails: true,
        visitDetails: true,
        visitDetailsOverriddenAt: true,
        onSiteMinutesOverriddenAt: true,
        hvacFilterSizes: true,
        plan: { select: { status: true, occupiedVisitMinutes: true, hvacVisitMinutes: true } },
        tenant: { select: TENANT_SELECT },
      },
    });
    if (!stop) throw new ApplicationError(404, 'STOP_NOT_FOUND', 'This stop does not exist.');
    if (stop.plan.status !== TbpPlanStatus.DRAFT || !editableStop(stop))
      throw new ApplicationError(
        409,
        'STOP_NOT_EDITABLE',
        'Only a stop in a draft plan that has not been published or excluded can change type.',
      );
    // Not a coordinator's to choose: BX and MX never take the HVAC inspection
    // (the office, 2026-11-04, and again 2026-11-24: "that should not happen").
    if (inspectionType === 'HVAC' && managementPlanExcludesHvac(stop.tenant.managementPlan))
      throw new ApplicationError(
        422,
        'MANAGEMENT_PLAN_WITHOUT_HVAC',
        'BX and MX properties do not get an HVAC inspection: this visit stays an occupied inspection.',
      );

    const reason: TbpInspectionReason = 'SET_BY_COORDINATOR';
    const updated = await this.prisma.tbpQuarterPlanStop.update({
      where: { id: stop.id },
      data: {
        inspectionType,
        inspectionTypeReason: reason,
        inspectionTypeNeedsReview: false,
        inspectionTypeOverriddenAt: new Date(),
        ...(stop.onSiteMinutesOverriddenAt
          ? {}
          : { onSiteMinutes: inspectionType === 'HVAC' ? stop.plan.hvacVisitMinutes : stop.plan.occupiedVisitMinutes }),
        visitDetails:
          stop.visitDetailsOverriddenAt && stop.visitDetails
            ? detailsNamingInspection(
                stop.visitDetails,
                inspectionType,
                servicesLineFor({ ...stop.tenant, hvacFilterSizes: stop.hvacFilterSizes }, inspectionType, stop.officeDetails),
              )
            : planVisitDetails({ ...stop.tenant, hvacFilterSizes: stop.hvacFilterSizes }, inspectionType, stop.officeDetails),
      },
      select: { id: true, inspectionType: true, inspectionTypeReason: true, onSiteMinutes: true, visitDetails: true },
    });

    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action: 'TBP_PLAN_STOP_TYPE_SET',
        entityType: 'TbpQuarterPlanStop',
        entityId: stop.id,
        metadata: { planId: stop.planId, from: stop.inspectionType, to: inspectionType },
      },
    });

    return updated;
  }

  /**
   * Tenancies the office has confirmed are enrolled, plus a count of the ones
   * nobody has checked.
   *
   * `Not Verified` is Propertyware's third value and it is neither a yes nor a
   * no. Those tenancies get no stop — booking a visit somebody may not be
   * paying for is the worse error — but they are counted so the console can
   * say so rather than letting them vanish between the tenant list and the
   * plan.
   *
   * A property the office has switched out of the package -- or out of
   * management altogether -- is not enrolled, whatever Propertyware still says
   * (the office, 2026-10-08: Propertyware is updated late).
   */
  private async enrolledTenancies(organizationId: string) {
    const tenancies = await this.prisma.propertywareTenant.findMany({
      where: { organizationId, isActive: true },
      select: {
        ...TENANT_SELECT,
        tbpEnrollment: true,
        building: { select: { details: true, serviceStatus: { select: SERVICE_SWITCHES_SELECT } } },
      },
      orderBy: { externalId: 'asc' },
    });

    const enrolled: PlanTenant[] = [];
    let unverified = 0;
    for (const tenancy of tenancies) {
      const { tbpEnrollment, building, ...rest } = tenancy;
      if (isTbpEnrolled(tbpEnrollment)) {
        // Zone 5 is not part of the benefit package (the office, 2026-10-02):
        // no visit, so a quarter has nothing there to hold back. A visit already
        // made for one goes with the next generation, as any tenancy's that left.
        if (isTbpZone(rest.zone) && !leftBenefitPackage(building?.serviceStatus))
          enrolled.push({ ...rest, building: building ? { details: building.details } : null });
      } else if ((tbpEnrollment ?? '').trim().toLowerCase() !== 'no') unverified += 1;
    }
    return { enrolled, unverified };
  }

  /**
   * Earlier quarters' orders, newest first, falling back to Jobber's own
   * history for the first quarter this system plans.
   *
   * Without the fallback the first plan would treat every enrolled tenancy as a
   * new enrolment and order the lot alphabetically by zone — discarding the
   * rotation the office has actually been running and moving every tenant to a
   * different point in the year. That is the one quarter where getting it wrong
   * is most visible, and the data to get it right already exists.
   */
  private async ordersForRotation(organizationId: string, quarter: Quarter): Promise<PriorRank[][]> {
    const published = await this.priorOrders(organizationId, quarter);
    if (published.length > 0) return published;

    const bootstrapped = await this.bootstrapOrderFromJobber(organizationId, quarter);
    return bootstrapped.length > 0 ? [bootstrapped] : [];
  }

  /**
   * Last quarter's order, recovered from the visits Jobber already ran.
   *
   * Benefit-package visits type as `AC_FILTER_DELIVERY`, which is in
   * `TYPES_NOT_SYNCED`, so there are no `Inspection` rows to read and no plans
   * of our own yet. But `processVisit` upserts `JobberVisitImport.payload` for
   * *every* visit it sees, before any of the skip branches — so the full title,
   * address and start time of every benefit-package visit is sitting there
   * regardless of the row being marked `SKIPPED_NOT_SYNCED`. It is the only
   * surviving record of the order the office ran, and this reads it.
   *
   * Runs only when no plan of ours has been published. Once one has, that is a
   * better answer and this never runs again.
   */
  private async bootstrapOrderFromJobber(organizationId: string, quarter: Quarter): Promise<PriorRank[]> {
    const previous = previousQuarter(quarter);
    const from = quarterStart(previous);
    const to = quarterStart(quarter);

    // Ordering lexicographically on the raw string, which is safe *here* and
    // only because it was checked: every `startAt` in this table ends in `Z`,
    // so the text sorts the same way the instants do. A mixed-offset feed would
    // silently interleave the quarter, so this is asserted below rather than
    // assumed.
    const visits = await this.prisma.$queryRaw<BootstrapVisit[]>`
      SELECT payload->>'startAt' AS "startAt",
             payload->'property'->'address'->>'street1'    AS street1,
             payload->'property'->'address'->>'street2'    AS street2,
             payload->'property'->'address'->>'postalCode' AS "postalCode",
             payload->'assignedUsers'->'nodes'->0->'email'->>'raw' AS "technicianEmail"
      FROM "JobberVisitImport"
      WHERE "organizationId" = ${organizationId}::uuid
        AND lower(payload->>'title') LIKE ${`%${TBP_TITLE_MARKER}%`}
        AND payload->>'startAt' >= ${from.toISOString()}
        AND payload->>'startAt' <  ${to.toISOString()}
      ORDER BY payload->>'startAt' ASC
    `;
    if (visits.length === 0) return [];

    const offending = visits.filter((visit) => !isUtcTimestamp(visit.startAt)).length;
    if (offending > 0) {
      // Refuse rather than produce a plausible wrong order. A rotation built
      // from an interleaved quarter looks entirely normal and moves hundreds of
      // tenants to the wrong week.
      this.logger.warn({
        event: 'tbp_rotation_bootstrap_refused',
        reason: 'Some Jobber startAt values are not UTC, so text ordering is not chronological.',
        offending,
      });
      return [];
    }

    const buildings = await this.prisma.propertywareBuilding.findMany({
      where: { organizationId },
      select: { id: true, addressLine1: true, postalCode: true },
    });
    const strict = buildAddressIndex(buildings);
    const loose = buildLooseAddressIndex(buildings);

    // A building can hold more than one enrolled tenancy, and a visit carries
    // an address rather than a lease — so there is no tiebreak here that would
    // not be a guess. Those buildings are skipped and their tenancies start as
    // new enrolments, which is the honest answer to "we cannot tell which of
    // these two this visit was for".
    const tenancies = await this.prisma.propertywareTenant.findMany({
      where: { organizationId, isActive: true },
      select: { externalId: true, propertywareBuildingId: true, tbpEnrollment: true },
    });
    const byBuilding = new Map<string, string[]>();
    for (const tenancy of tenancies) {
      if (!tenancy.propertywareBuildingId || !isTbpEnrolled(tenancy.tbpEnrollment)) continue;
      const held = byBuilding.get(tenancy.propertywareBuildingId);
      if (held) held.push(tenancy.externalId);
      else byBuilding.set(tenancy.propertywareBuildingId, [tenancy.externalId]);
    }

    const { ranks, unmatchedAddress, ambiguousBuilding } = rankBootstrapVisits(
      visits,
      (visit) => {
        const match = matchBuildingWithFallback(
          strict,
          loose,
          // Jobber splits a unit onto its own line while Propertyware writes it
          // inline, so both the unit-bearing and street-only keys are tried,
          // most specific first.
          addressKeyCandidates(visit.street1, visit.street2, visit.postalCode),
          looseAddressKey(visit.street1, visit.postalCode),
        );
        if (match.outcome !== 'MATCHED') return 'NO_ADDRESS_MATCH';
        const candidates = byBuilding.get(match.buildingId) ?? [];
        return candidates.length === 1 ? candidates[0] : 'AMBIGUOUS_BUILDING';
      },
    );

    // Who ran each visit, as one of our technicians. Matched by email, as the
    // booking does; an assignee with no account here is simply not preferred.
    const emails = [
      ...new Set(ranks.map((rank) => rank.technicianEmail?.toLowerCase()).filter((email): email is string => Boolean(email))),
    ];
    const technicians = emails.length
      ? await this.prisma.userProfile.findMany({
          where: {
            email: { in: emails, mode: 'insensitive' },
            memberships: { some: { organizationId } },
          },
          select: { id: true, email: true },
        })
      : [];
    const technicianByEmail = new Map(technicians.map((technician) => [technician.email.toLowerCase(), technician.id]));
    const technicianOf = (email: string | undefined) => (email ? (technicianByEmail.get(email.toLowerCase()) ?? null) : null);

    this.logger.log({
      event: 'tbp_rotation_bootstrapped_from_jobber',
      organizationId,
      fromQuarter: quarterLabel(previous),
      visitsFound: visits.length,
      ranked: ranks.length,
      unmatchedAddress,
      ambiguousBuilding,
      withTechnician: ranks.filter((rank) => technicianOf(rank.technicianEmail)).length,
    });

    return ranks.map(({ technicianEmail, ...rank }) => ({ ...rank, technicianId: technicianOf(technicianEmail) }));
  }

  /**
   * Earlier quarters' orders, newest first.
   *
   * Read from `TbpQuarterPlanStop` rather than from `Inspection`: this is the
   * order that was actually published, and it survives an inspection being
   * cancelled or deleted afterwards. Only PUBLISHED plans count — a draft
   * somebody abandoned is not evidence of anything.
   */
  private async priorOrders(organizationId: string, quarter: Quarter): Promise<PriorRank[][]> {
    const wanted: Quarter[] = [];
    let cursor = quarter;
    for (let index = 0; index < MAX_CARRY_BACK_QUARTERS; index += 1) {
      cursor = previousQuarter(cursor);
      wanted.push(cursor);
    }

    const plans = await this.prisma.tbpQuarterPlan.findMany({
      where: {
        organizationId,
        status: TbpPlanStatus.PUBLISHED,
        OR: wanted.map((entry) => ({ quarterYear: entry.year, quarterNumber: entry.quarter })),
      },
      select: {
        quarterYear: true,
        quarterNumber: true,
        stops: {
          // A stop the coordinator excluded was a decision not to inspect, not
          // a position in the queue. Including it would hand next quarter a
          // rank for work that never happened.
          where: { status: { not: TbpStopStatus.EXCLUDED } },
          select: { tenantExternalId: true, sequence: true, assignedTechnicianId: true, scheduledOn: true },
          orderBy: { sequence: 'asc' },
        },
      },
    });

    const byQuarter = new Map(
      plans.map((plan) => {
        const planQuarter: Quarter = { year: plan.quarterYear, quarter: plan.quarterNumber as Quarter['quarter'] };
        return [
          `${plan.quarterYear}-${plan.quarterNumber}`,
          plan.stops.map((stop) => {
            const visitedOn = stop.scheduledOn ? stop.scheduledOn.toISOString().slice(0, 10) : null;
            return {
              tenantExternalId: stop.tenantExternalId,
              sequence: stop.sequence,
              technicianId: stop.assignedTechnicianId,
              // Its day, and the month of its own quarter the next quarter's visit
              // keeps: a day before that quarter -- a plan may start fifteen days
              // early (2026-09-19) -- was its first month.
              visitedOn,
              visitedMonth: visitedOn ? monthOfPlan(visitedOn, planQuarter) : null,
            };
          }),
        ];
      }),
    );
    return wanted
      .map((entry) => byQuarter.get(`${entry.year}-${entry.quarter}`) ?? [])
      .filter((stops) => stops.length > 0);
  }

  /**
   * Write one stop, leaving anything a coordinator has touched alone.
   *
   * Returns whether the stop is blocked.
   */
  private async upsertStop(
    organizationId: string,
    planId: string,
    tenant: PlanTenant,
    ranked: {
      sequence: number;
      previousSequence: number | null;
      previousVisitOn: string | null;
      previousVisitMonth?: number | null;
      orderSource: string;
    },
    quarter: Quarter,
    context: { officeDetails: string | null; previousTechnicianId: string | null },
  ) {
    const existing = await this.prisma.tbpQuarterPlanStop.findUnique({
      where: { planId_propertywareTenantId: { planId, propertywareTenantId: tenant.id } },
      select: {
        id: true,
        status: true,
        sequenceOverriddenAt: true,
        inspectionId: true,
        inspectionType: true,
        inspectionTypeOverriddenAt: true,
        visitDetails: true,
        visitTitleOverriddenAt: true,
        visitDetailsOverriddenAt: true,
        propertywareUnitId: true,
        unitOverriddenAt: true,
      },
    });

    // Published or excluded stops are settled. Nothing a regeneration computes
    // is worth reopening a decision or a real appointment.
    if (
      existing &&
      (existing.inspectionId ||
        existing.status === TbpStopStatus.PUBLISHED ||
        existing.status === TbpStopStatus.EXCLUDED)
    )
      return false;

    // The unit a coordinator chose stands: nothing in the reports can say better.
    const unit = tenant.propertywareBuildingId
      ? existing?.unitOverriddenAt && existing.propertywareUnitId
        ? await this.chosenUnit(organizationId, tenant.propertywareBuildingId, existing.propertywareUnitId)
        : await this.resolveUnit(organizationId, tenant)
      : { unitId: null, leaseId: null, resolution: TbpUnitResolution.UNRESOLVED };

    // A unit nobody can name yet does not hold the visit back: it goes on a day
    // at its building, which is the same drive whichever door it is (the office,
    // 2026-09-18), and publishing waits for the unit (`TbpPublishService`).
    const blocked = !tenant.propertywareBuildingId
      ? { code: 'NO_BUILDING', message: 'This tenancy is not linked to a building.' }
      : null;

    // A coordinator who chose the type decided it; the rule does not get to
    // undo that on the next run. Except an HVAC inspection chosen for a BX or
    // MX tenancy, which nobody may choose: the rule takes it back.
    const hvacAgainstPlan =
      Boolean(existing?.inspectionTypeOverriddenAt) &&
      existing?.inspectionType === 'HVAC' &&
      managementPlanExcludesHvac(tenant.managementPlan);
    const decided = existing?.inspectionTypeOverriddenAt && !hvacAgainstPlan
      ? {
          inspectionType: existing.inspectionType as TbpInspectionType,
          reason: 'SET_BY_COORDINATOR' as const,
          needsReview: false,
        }
      : tbpInspectionFor(quarter.quarter, tenant);

    const sizes = stopFilterSizes(tenant.hvacFilterSizes, unit);
    const sized = { ...tenant, hvacFilterSizes: sizes };
    // A coordinator's title and Details are sent as written; only the
    // inspection on the Details' services line follows a new kind of visit.
    const details =
      existing?.visitDetailsOverriddenAt && existing.visitDetails
        ? existing.inspectionType === decided.inspectionType
          ? existing.visitDetails
          : detailsNamingInspection(
              existing.visitDetails,
              decided.inspectionType,
              servicesLineFor(sized, decided.inspectionType, context.officeDetails),
            )
        : planVisitDetails(sized, decided.inspectionType, context.officeDetails);

    const shared = {
      previousSequence: ranked.previousSequence,
      previousVisitOn: ranked.previousVisitOn ? new Date(`${ranked.previousVisitOn}T00:00:00.000Z`) : null,
      previousVisitMonth: ranked.previousVisitMonth ?? null,
      orderSource: ranked.orderSource as TbpOrderSource,
      zone: tenant.zone,
      propertywareBuildingId: tenant.propertywareBuildingId,
      propertywareUnitId: unit.unitId,
      propertywareLeaseId: unit.leaseId,
      unitResolution: unit.resolution,
      hvacFilterSizes: sizes,
      inspectionType: decided.inspectionType,
      inspectionTypeReason: decided.reason,
      inspectionTypeNeedsReview: decided.needsReview,
      ...(hvacAgainstPlan ? { inspectionTypeOverriddenAt: null } : {}),
      previousTechnicianId: context.previousTechnicianId,
      officeDetails: context.officeDetails,
      ...(existing?.visitTitleOverriddenAt
        ? {}
        : {
            // A unit a coordinator chose, or the report names -- this quarter or an
            // earlier one -- is the door the visit is for.
            visitTitle: visitTitle(
              (unit.resolution === TbpUnitResolution.MANUAL ||
                unit.resolution === TbpUnitResolution.REPORT_UNIT ||
                unit.resolution === TbpUnitResolution.PRIOR_QUARTER) &&
                unit.unit?.addressLine1
                ? { ...tenant, addressLine1: unit.unit.addressLine1 }
                : tenant,
              quarter,
            ),
          }),
      visitDetails: details,
      status: blocked ? TbpStopStatus.BLOCKED : TbpStopStatus.PLANNED,
      blockedCode: blocked?.code ?? null,
      blockedMessage: blocked?.message ?? null,
    };

    await this.prisma.tbpQuarterPlanStop.upsert({
      where: { planId_propertywareTenantId: { planId, propertywareTenantId: tenant.id } },
      create: {
        organizationId,
        planId,
        propertywareTenantId: tenant.id,
        tenantExternalId: tenant.externalId,
        sequence: ranked.sequence,
        ...shared,
      },
      // A coordinator who dragged this stop decided where it goes. Recomputing
      // its sequence would silently undo that on the next fortnightly run,
      // which is the single most annoying thing an automation can do.
      update: existing?.sequenceOverriddenAt ? shared : { sequence: ranked.sequence, ...shared },
    });

    return Boolean(blocked);
  }

  /**
   * Which unit a tenancy is in.
   *
   * `PropertywareTenant` records a building and nothing finer — there is no
   * unit and no lease on a tenancy row — while `resolveInspectionPlan` refuses
   * any multi-unit building without one. This ladder is what bridges that, and
   * every rung is recorded rather than inferred: `SOLE_UNIT` and `LEASE_MATCH`
   * are the same answer reached with very different confidence, and when a
   * technician is sent to the wrong door that difference is the first thing
   * worth knowing.
   *
   * Nothing here guesses. An unresolved tenancy stays in the plan, given a day
   * at its building, and cannot be published until somebody chooses its unit --
   * or the report names it -- because a tenancy dropped quietly is one nobody
   * inspects for a year, and one booked at the wrong door is a wasted visit.
   */
  private async resolveUnit(organizationId: string, tenant: PlanTenant): Promise<ResolvedUnit> {
    const buildingId = tenant.propertywareBuildingId;
    if (!buildingId) return { unitId: null, leaseId: null, resolution: TbpUnitResolution.UNRESOLVED };

    const units = await this.prisma.propertywareUnit.findMany({
      where: { organizationId, buildingId, isActive: true },
      select: { id: true, name: true, addressLine1: true, externalId: true, abbreviation: true },
    });
    const named = (unitId: string | null) => {
      const found = units.find((candidate) => candidate.id === unitId);
      return found ? { unit: { name: found.name, addressLine1: found.addressLine1 }, units } : {};
    };

    // A building with no units of its own is inspected as the building, which
    // `resolveInspectionPlan` accepts.
    if (units.length === 0)
      return { unitId: null, leaseId: null, resolution: TbpUnitResolution.NO_UNITS };

    // The tenancy's own key is sha256(leaseName | startDate | address), so the
    // lease it came from carries the same two fields. This is an exact match,
    // not an approximation.
    const leases = await this.prisma.propertywareLease.findMany({
      where: {
        organizationId,
        buildingId,
        isActive: true,
        leaseName: tenant.leaseName,
        ...(tenant.startDate ? { startDate: tenant.startDate } : {}),
        unitId: { not: null },
      },
      select: { id: true, unitId: true },
    });
    if (leases.length === 1 && leases[0].unitId)
      return {
        unitId: leases[0].unitId,
        leaseId: leases[0].id,
        resolution: TbpUnitResolution.LEASE_MATCH,
        ...named(leases[0].unitId),
      };

    // The report names the unit, where the office added it for buildings of
    // several: Propertyware's own unit id, or a name only one unit answers to.
    const reported = unitFromReport(units, tenant);
    if (reported)
      return { unitId: reported.id, leaseId: null, resolution: TbpUnitResolution.REPORT_UNIT, ...named(reported.id) };

    if (units.length === 1)
      return { unitId: units[0].id, leaseId: null, resolution: TbpUnitResolution.SOLE_UNIT, ...named(units[0].id) };

    // The unit this tenancy's visit had in an earlier quarter (the office,
    // 2026-10-02: "why do we still have a blocker on this when we already
    // grouped them?"). Grouping is by building and never says which door; and a
    // unit chosen by hand was kept on that quarter's visit alone, so the same
    // building asked again every quarter. The newest answer, while it is still
    // one of the building's units -- the same tenancy, by its own key.
    const earlier = await this.prisma.tbpQuarterPlanStop.findFirst({
      where: {
        organizationId,
        tenantExternalId: tenant.externalId,
        propertywareUnitId: { in: units.map((unit) => unit.id) },
      },
      orderBy: [{ plan: { quarterYear: 'desc' } }, { plan: { quarterNumber: 'desc' } }],
      select: { propertywareUnitId: true },
    });
    if (earlier?.propertywareUnitId)
      return {
        unitId: earlier.propertywareUnitId,
        leaseId: null,
        resolution: TbpUnitResolution.PRIOR_QUARTER,
        ...named(earlier.propertywareUnitId),
      };

    // Somebody has already inspected this tenancy and named a unit. That is a
    // human answer to the same question, and it is better than none -- an HVAC
    // visit to the tenancy answers it as well as an occupied one.
    const prior = await this.prisma.inspection.findFirst({
      where: {
        organizationId,
        propertywareBuildingId: buildingId,
        propertywareUnitId: { not: null },
        inspectionType: { in: [InspectionType.OCCUPIED, InspectionType.HVAC] },
        propertywareLease: { leaseName: tenant.leaseName },
      },
      orderBy: { scheduledAt: 'desc' },
      select: { propertywareUnitId: true, propertywareLeaseId: true },
    });
    if (prior?.propertywareUnitId)
      return {
        unitId: prior.propertywareUnitId,
        leaseId: prior.propertywareLeaseId,
        resolution: TbpUnitResolution.PRIOR_INSPECTION,
        ...named(prior.propertywareUnitId),
      };

    return { unitId: null, leaseId: null, resolution: TbpUnitResolution.UNRESOLVED };
  }

  /**
   * The unit a coordinator chose for a tenancy, if it is still one of its
   * building's. A unit Propertyware has since removed falls back to the ladder.
   */
  private async chosenUnit(organizationId: string, buildingId: string, unitId: string): Promise<ResolvedUnit> {
    const units = await this.prisma.propertywareUnit.findMany({
      where: { organizationId, buildingId, isActive: true },
      select: { id: true, name: true, addressLine1: true },
    });
    const chosen = units.find((candidate) => candidate.id === unitId);
    if (!chosen) return { unitId: null, leaseId: null, resolution: TbpUnitResolution.UNRESOLVED };
    return {
      unitId: chosen.id,
      leaseId: null,
      resolution: TbpUnitResolution.MANUAL,
      unit: { name: chosen.name, addressLine1: chosen.addressLine1 },
      units,
    };
  }
}

/**
 * One benefit-package visit as it survives in `JobberVisitImport.payload`.
 */
export interface BootstrapVisit {
  startAt: string;
  street1: string | null;
  street2: string | null;
  postalCode: string | null;
  /** Whoever Jobber had on the visit first, when anybody. */
  technicianEmail?: string | null;
}

/**
 * Why a visit could not be turned into a place in the queue.
 *
 * Two distinct failures, counted separately because they need different fixes:
 * an address we hold no building for is a mapping gap, while a building with
 * two enrolled tenancies is a question no address can answer.
 */
export type BootstrapResolution = string | 'NO_ADDRESS_MATCH' | 'AMBIGUOUS_BUILDING';

/**
 * Whether a Jobber timestamp is UTC, and therefore safe to order as text.
 *
 * The bootstrap sorts on the raw string in SQL, which is only chronological if
 * every value shares an offset. Every `startAt` in the live table ends in `Z`,
 * but a feed that started mixing offsets would interleave the quarter while
 * looking entirely normal — so this is checked rather than assumed.
 */
export function isUtcTimestamp(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.endsWith('Z');
}

/**
 * Turn a quarter's visits, already in chronological order, into positions.
 *
 * Separated from the database work so the three decisions here — order,
 * de-duplication, and what counts as unresolvable — can be tested without a
 * Prisma fake. The address matching itself is `jobber.address`'s job and is
 * tested there.
 */
export function rankBootstrapVisits(
  visits: readonly BootstrapVisit[],
  resolveTenant: (visit: BootstrapVisit) => BootstrapResolution,
) {
  const ranks: { tenantExternalId: string; sequence: number; visitedOn: string; technicianEmail?: string }[] = [];
  const seen = new Set<string>();
  let unmatchedAddress = 0;
  let ambiguousBuilding = 0;

  for (const visit of visits) {
    const resolved = resolveTenant(visit);
    if (resolved === 'NO_ADDRESS_MATCH') {
      unmatchedAddress += 1;
      continue;
    }
    if (resolved === 'AMBIGUOUS_BUILDING') {
      ambiguousBuilding += 1;
      continue;
    }
    // A property visited twice in a quarter keeps its first position: the
    // second visit is a repeat of the same work, not a later place in the
    // queue.
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    ranks.push({
      tenantExternalId: resolved,
      sequence: ranks.length + 1,
      // Its day as the Jobber import dates a visit (the Texas day), for the month the next one keeps.
      visitedOn: businessDate(new Date(visit.startAt)),
      // Who ran it, carried for the planner to prefer again -- not part of the order.
      ...(visit.technicianEmail ? { technicianEmail: visit.technicianEmail } : {}),
    });
  }

  return { ranks, unmatchedAddress, ambiguousBuilding };
}

/** Each tenancy's last known technician, from the newest quarter that names one. */
export function previousTechnicians(priorQuarters: readonly (readonly PriorRank[])[]): Map<string, string> {
  const technicians = new Map<string, string>();
  for (const quarter of priorQuarters)
    for (const entry of quarter)
      if (entry.technicianId && !technicians.has(entry.tenantExternalId))
        technicians.set(entry.tenantExternalId, entry.technicianId);
  return technicians;
}

const rotationCandidate = (tenant: PlanTenant): RotationCandidate => ({
  tenantExternalId: tenant.externalId,
  zone: tenant.zone,
  // The same normaliser the Jobber and Propertyware syncs share. A second one
  // here would let a stop and a visit disagree about the same address with
  // nothing to report it.
  addressKey: normalizeAddressKey(tenant.addressLine1, tenant.postalCode) || null,
});

/**
 * A stop with no booking yet that can be carried over to a property's new
 * lease: waiting in the plan, held for a person, refused, or on Jobber's
 * Unscheduled list -- never one published or taken out.
 */
const CARRIABLE_STOP_STATUSES: TbpStopStatus[] = [
  TbpStopStatus.PLANNED,
  TbpStopStatus.BLOCKED,
  TbpStopStatus.FAILED,
  TbpStopStatus.UNSCHEDULED,
];

/** A stop a person may still change: not published, not excluded, no inspection. */
function editableStop(stop: { status: TbpStopStatus; inspectionId: string | null }) {
  return !stop.inspectionId && stop.status !== TbpStopStatus.PUBLISHED && stop.status !== TbpStopStatus.EXCLUDED;
}

const addressOf = (row: OfficeDetailsRow): OfficeDetailsAddress => ({
  address: row.address,
  city: row.city ?? null,
  postalCode: row.postalCode ?? null,
});

/** Rows as stored: trimmed, bounded, and only those carrying both an address and Details. */
function cleanOfficeRows(rows: readonly OfficeDetailsRow[]): OfficeDetailsRow[] {
  const clip = (value: unknown, length: number) => (typeof value === 'string' ? value.trim().slice(0, length) : '');
  return rows
    .map((row) => ({
      address: clip(row?.address, 200),
      city: clip(row?.city, 100) || null,
      postalCode: clip(row?.postalCode, 20) || null,
      details: clip(row?.details, 2000),
    }))
    .filter((row) => row.address && row.details);
}

/** The rows a plan holds, read back defensively: it is JSON a person's sheet produced. */
function officeRowsFrom(value: Prisma.JsonValue | null): OfficeDetailsRow[] {
  return Array.isArray(value) ? cleanOfficeRows(value as unknown as OfficeDetailsRow[]) : [];
}

/**
 * The office's Details for each tenancy, matched by address.
 *
 * The same address rules as the Jobber sync -- strict first, then without the
 * street type -- so a sheet and a visit cannot disagree about one house. A row
 * matching two tenancies, which a building with two enrolled units would, is
 * left out rather than handed to either; a second row for a tenancy already
 * matched is left out too, and both are reported.
 */
export function matchOfficeDetails(
  rows: readonly OfficeDetailsRow[],
  tenancies: readonly { id: string; addressLine1: string | null; postalCode: string | null }[],
) {
  const strict = buildAddressIndex(tenancies);
  const loose = buildLooseAddressIndex(tenancies);
  const byTenantId = new Map<string, string>();
  const unmatched: OfficeDetailsRow[] = [];
  const ambiguous: OfficeDetailsRow[] = [];
  const duplicates: OfficeDetailsRow[] = [];

  for (const row of rows) {
    const match = matchBuildingWithFallback(
      strict,
      loose,
      addressKeyCandidates(row.address, null, row.postalCode),
      looseAddressKey(row.address, row.postalCode),
    );
    if (match.outcome === 'AMBIGUOUS') ambiguous.push(row);
    else if (match.outcome === 'NONE') unmatched.push(row);
    else if (byTenantId.has(match.buildingId)) duplicates.push(row);
    else byTenantId.set(match.buildingId, row.details.trim());
  }

  return { byTenantId, unmatched, ambiguous, duplicates };
}

/**
 * The title the office already reads in Jobber.
 *
 * Reproduced rather than improved on: a real one is
 * `19412 Lookalike Bridge Ln - Zone 1 - Q3 2026 Tenant Benefit Package`, and the
 * technicians and coordinators have been reading that shape for as long as the
 * programme has run. A tidier format would be a change nobody asked for, on the
 * one string every person in this workflow sees.
 *
 * The tenant report holds the zone as "4" or "Not Set", so it goes through
 * `tenancyZoneLabel`, the rule the console's booking uses, rather than being
 * copied in as it is.
 */
export function visitTitle(
  tenant: Pick<PlanTenant, 'addressLine1' | 'zone'>,
  quarter: Quarter,
): string {
  const address = tenant.addressLine1?.trim() || 'Unknown address';
  return [address, tenancyZoneLabel(tenant.zone), `${quarterLabel(quarter)} Tenant Benefit Package`]
    .filter(Boolean)
    .join(' - ');
}

/**
 * The Details a planned visit carries.
 *
 * The office's own services line where its sheet has one, otherwise one written
 * the same way from the tenant report -- either way naming the inspection this
 * quarter's rule chose -- and then the office's completion steps. The services
 * line is what makes a benefit-package title an inspection here:
 * `benefitPackageInspectionInDetails` reads "Occupied Inspection" or "HVAC
 * Inspection" on it. Change the wording and the visits we create stop becoming
 * inspections, silently.
 */
export function planVisitDetails(
  tenant: Pick<
    PlanTenant,
    | 'hvacFilterSizes'
    | 'hvacFilterLocation'
    | 'managementPlan'
    | 'hvacPlan'
    | 'contactName'
    | 'contactPhones'
    | 'contactEmail'
    | 'building'
  >,
  inspectionType: TbpInspectionType,
  officeDetails?: string | null,
): string {
  return tbpVisitDetails(servicesLineFor(tenant, inspectionType, officeDetails), planVisitInfo(tenant));
}

/**
 * The management plan, the tenant's contact and the building's access codes a
 * planned visit carries (the office, 2026-11-04).
 *
 * The tenancy's own contact, from the tenant report: a building of several
 * units has a tenant per unit, and the stop is one tenancy's visit.
 */
export function planVisitInfo(
  tenant: Pick<PlanTenant, 'managementPlan' | 'contactName' | 'contactPhones' | 'contactEmail' | 'building'>,
): TbpVisitInfo {
  return {
    managementPlan: tenant.managementPlan,
    tenantName: tenant.contactName,
    tenantPhones: tenant.contactPhones,
    tenantEmail: tenant.contactEmail,
    access: visitAccess(tenant.building?.details),
  };
}

/** The services line a planned visit's Details open with: the office's, or one written from the tenancy. */
export function servicesLineFor(
  tenant: Pick<PlanTenant, 'hvacFilterSizes' | 'hvacFilterLocation' | 'managementPlan' | 'hvacPlan'>,
  inspectionType: TbpInspectionType,
  officeDetails?: string | null,
): string {
  return officeDetails?.trim()
    ? tbpServicesLine(officeDetails, inspectionType)
    : tbpServicesLineFromTenancy(tenant, inspectionType);
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size));
  return batches;
}
