import {
  AreaCategory,
  AreaChecklistItemKind,
  AreaEnvironment,
  InspectionSource,
  InspectionStatus,
  InspectionType,
  Prisma,
  PropertyAreaStatus,
} from '@prisma/client';

import {
  AreaScope,
  HVAC_CHECKLIST,
  HVAC_SECTIONS,
  HVAC_WALKED_SECTIONS,
  type HvacSection,
  OCCUPIED_CHECKLIST,
  STANDARD_LAYOUT_NOTE,
  STANDARD_LAYOUT_SOURCE,
  STANDARD_PROPERTY_LAYOUT,
  areaScopeFor,
  checklistKindFor,
  checklistTemplateFor,
  layoutAreasFor,
  inspectionComparesToBaseline,
  inspectionIsWorkOrder,
  inspectionSeedsStandardLayout,
  keywordsFromLabel,
} from '@texasrenters/shared';

import { ApplicationError } from '../common/errors';
import { DONE_INSPECTION_STATUSES } from '../common/inspection-done';
import type { PrismaService } from '../common/prisma.service';
import {
  btmLockboxPropertyArea,
  ensureBtmLockboxChecklist,
  includesLockboxArea,
} from '../common/btm-lockbox-area';

/**
 * Every rule that decides what an inspection *is*, independent of who asked.
 *
 * This used to live inside `AdminService.createInspection`, which was fine
 * while a human administrator was the only way an inspection could come into
 * existence. It stops being fine the moment a second source — Jobber, which
 * schedules the visits — needs to create one: a writer that goes straight to
 * `inspection.create` produces a row with no areas, and an inspection with no
 * areas is not a smaller inspection, it is a technician standing in a property
 * with nothing to fill in. Everything that must be true of an inspection
 * therefore lives here, where both callers reach it, rather than in the branch
 * that happens to have been written first.
 *
 * What is deliberately *not* here: audit actor, technician assignment,
 * notification and cache invalidation. Those differ per caller — an
 * administrator's action is attributed to them, a synced visit is not — so they
 * stay with the caller that knows the answer.
 */

export type InspectionCreationClient = Prisma.TransactionClient | PrismaService;

/**
 * A building whose portfolio is either absent or active.
 *
 * Buildings can have no portfolio at all, and filtering on the relation alone
 * would drop every one of them, because an absent relation cannot satisfy
 * `isActive` — so an unassigned property would vanish from the app entirely
 * rather than merely lack an ownership grouping. Nested in `AND` so it composes
 * with a search `OR` on the same query.
 */
export const PORTFOLIO_VISIBLE = {
  AND: [{ OR: [{ portfolioId: null }, { portfolio: { isActive: true } }] }],
} satisfies Prisma.PropertywareBuildingWhereInput;

export interface InspectionCreationInput {
  organizationId: string;
  /** A `PropertywareBuilding` id — not a `Property` id. The two tables are not
   * the same set of rows, and only this one can back an inspection. */
  buildingId: string;
  unitId?: string | null;
  leaseId?: string | null;
  inspectionType: InspectionType;
  /** Date only; the column is DATE and cannot carry a clock value. */
  scheduledAt: Date;
  /** Jobber's clock time for the visit, when it has one. Both null for
   * anything booked here — which the app renders as a day, not as midnight. */
  scheduledStartAt?: Date | null;
  scheduledEndAt?: Date | null;
  areaIds?: string[] | null;
  allowTechnicianAreaCapture?: boolean;
  /**
   * The visit this one books again, for a reschedule request: never a clash
   * with the visit it replaces (see the duplicate check). Set by the server
   * only, never read from a request body.
   */
  rebookOf?: string | null;
  /**
   * Leave the same-day duplicate rule aside: for a work order handed over by
   * the maintenance app, whose own key (`workOrderKey`, unique) is what says
   * whether two are the same job. Two repair visits at one property on one
   * day are two work orders, not one booked twice. Set by the server only.
   */
  skipDuplicateCheck?: boolean;
}

export interface InspectionRecordDetails {
  priority: string;
  internalNotes?: string | null;
  createdById: string | null;
  /** The maintenance app's key and number for a work order this visit does. */
  workOrderKey?: string | null;
  workOrderNumber?: number | null;
  /** Defaults to MANUAL, so a caller that has never heard of Jobber cannot
   * accidentally produce a row the sync believes it owns. */
  source?: InspectionSource;
  jobberVisitId?: string | null;
  jobberJobId?: string | null;
  /** Jobber's number for that job, "20625". */
  jobberJobNumber?: string | null;
  jobberUpdatedAt?: Date | null;
  /** The visit's title and Details, for an inspection made from a Jobber visit. */
  jobberVisitTitle?: string | null;
  jobberVisitDetails?: string | null;
  /** The inspection whose Jobber visit also booked this one; see `Inspection.jobberCompanionOfId`. */
  jobberCompanionOfId?: string | null;
  /** The job it was booked in; see `Inspection.jobId`. */
  jobId?: string | null;
  /**
   * A reservice: the first inspection of the visit it walks again, and which
   * walk of it this is (the first is 1). Set by the Jobber sync when the
   * office gives a visit that is done here a later day.
   */
  parentInspectionId?: string | null;
  inspectionRound?: number;

  /**
   * For work that was already finished before this record existed.
   *
   * Jobber closes a move-in when the visit completes, and a walkthrough done
   * elsewhere reaches us only as a finished visit. Recording it as `SCHEDULED`
   * would put a job somebody already did on a technician's phone — the
   * technician queue is `SCHEDULED` and `IN_PROGRESS` only, so `COMPLETED` is
   * what keeps it off.
   *
   * Defaults to the column default, so a caller that does not pass this gets
   * exactly the behaviour it had before.
   */
  status?: InspectionStatus;
  completedAt?: Date | null;
}

export type InspectionPlan = Awaited<ReturnType<typeof resolveInspectionPlan>>;

export async function requireBuilding(
  tx: InspectionCreationClient,
  organizationId: string,
  id: string,
  active: boolean,
) {
  const property = await tx.propertywareBuilding.findFirst({
    where: {
      id,
      organizationId,
      ...(active ? { isActive: true, ...PORTFOLIO_VISIBLE } : {}),
    },
    select: {
      id: true,
      externalId: true,
      name: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      postalCode: true,
      portfolio: { select: { name: true } },
    },
  });
  if (!property)
    throw new ApplicationError(
      422,
      'INVALID_ACTIVE_PROPERTY',
      'Select an active synchronized property.',
    );
  return property;
}

export async function resolveLifecycleBaseline(
  tx: InspectionCreationClient,
  input: {
    organizationId: string;
    propertyId: string;
    unitId: string | null;
    leaseId: string | null;
    inspectionType: InspectionType;
    scheduledAt: Date;
  },
) {
  /**
   * The baseline is linked when one exists, and its absence blocks nothing.
   *
   * This used to refuse: no completed move-in for the property, unit and lease
   * meant no occupied, back-to-market or move-out inspection could be created
   * at all. On the live calendar that rejected ten visits, every one of them a
   * move-out and two of them happening that day.
   *
   * Jobber is the scheduling source of record. If the office booked the visit
   * the visit is real, and refusing to represent it does not stop it happening
   * — it only stops a technician being told about it, which is the worst of
   * both outcomes.
   *
   * Nothing is lost by linking optimistically. `ComparisonService` re-resolves
   * the baseline when it runs, preferring this link but falling back to a scope
   * search, so a move-out created before its move-in still finds it later. And
   * `baselineInspectionId` was already nullable and already handled: deleting a
   * move-in nulls it on every inspection that pointed at it.
   *
   * The predecessor chain went with it — back-to-market demanding a completed
   * occupied, move-out demanding a completed back-to-market. Real calendars do
   * not run in that order, and a property entering the system mid-tenancy has
   * no way to ever satisfy it.
   */
  if (!inspectionComparesToBaseline(input.inspectionType)) return null;

  const baseline = await tx.inspection.findFirst({
    where: {
      organizationId: input.organizationId,
      propertywareBuildingId: input.propertyId,
      propertywareUnitId: input.unitId,
      propertywareLeaseId: input.leaseId,
      scheduledAt: { lt: input.scheduledAt },
      // Set by the technician's submission now that submitted is done (and
      // never by a "could not get in" report, which walked nothing), as well
      // as by a finalize, Jobber's completion or an import.
      completedAt: { not: null },
      status: { in: DONE_INSPECTION_STATUSES },
      inspectionType: InspectionType.MOVE_IN,
    },
    orderBy: { scheduledAt: 'desc' },
    select: { id: true },
  });
  return baseline?.id ?? null;
}

export function propertySnapshot(
  property: Awaited<ReturnType<typeof requireBuilding>>,
  unit: {
    id: string;
    externalId: string;
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
  } | null,
) {
  return {
    property: {
      id: property.id,
      externalId: property.externalId,
      name: property.name,
      addressLine1: property.addressLine1,
      addressLine2: property.addressLine2,
      city: property.city,
      state: property.state,
      postalCode: property.postalCode,
      portfolio: property.portfolio?.name ?? 'Unassigned',
    },
    unit,
  };
}

export function leaseSnapshot(lease: {
  id: string;
  externalId: string;
  leaseName: string | null;
  sourceStatus: string | null;
  startDate: Date | null;
  endDate: Date | null;
  scheduledMoveOutDate: Date | null;
}) {
  return {
    id: lease.id,
    externalId: lease.externalId,
    leaseName: lease.leaseName,
    sourceStatus: lease.sourceStatus,
    startDate: lease.startDate,
    endDate: lease.endDate,
    scheduledMoveOutDate: lease.scheduledMoveOutDate,
  };
}

/**
 * Everything that has to be true before an inspection may exist.
 *
 * Returns the resolved property, unit, lease and area list rather than writing
 * anything, so a caller can validate a candidate visit — a Jobber sync deciding
 * whether a visit is bookable yet — without creating a row.
 */
/** What the duplicate check reads of the booking it found: enough to point at it. */
/**
 * Whether the same-day rule holds a visit of this type: an inspection, and
 * never a repair job (the office, 2026-12-22, refused a second job at one
 * address from the Schedule: "doesnt matter if the same, user can still
 * assigned"). Two repairs at one property on one day are two jobs, whether
 * the maintenance app handed them over or the office wrote them here; the
 * booking index leaves the same rows out (202612220002).
 */
export const sameDayRuleHolds = (inspectionType: string | null | undefined): boolean => !inspectionIsWorkOrder(inspectionType);

export const DUPLICATE_BOOKING_SELECT = {
  id: true,
  assignments: {
    where: { isCurrent: true },
    select: { technician: { select: { displayName: true } } },
    take: 1,
  },
} satisfies Prisma.InspectionSelect;

const DUPLICATE_BOOKING_MESSAGE = 'An inspection of this type is already scheduled for this unit at that time.';

/**
 * The refusal for a second live booking of the same work.
 *
 * It names who has the booking and carries its id, because "already
 * scheduled" alone sent the office looking. On 2026-10-29 a technician stood
 * at a visit the Jobber sync had moved to somebody else; the office tried to
 * book it for them, was refused, and could not find the booking on that
 * technician's list, which is where they were looking.
 *
 * Without the row (a race caught by the database), the message stays general.
 */
export function duplicateBooking(existing?: Prisma.InspectionGetPayload<{ select: typeof DUPLICATE_BOOKING_SELECT }>) {
  if (!existing) return new ApplicationError(409, 'DUPLICATE_INSPECTION', DUPLICATE_BOOKING_MESSAGE);
  const technician = existing.assignments[0]?.technician.displayName ?? null;
  return new ApplicationError(
    409,
    'DUPLICATE_INSPECTION',
    technician
      ? `An inspection of this type is already booked for that day, assigned to ${technician}.`
      : 'An inspection of this type is already booked for that day, with no technician assigned yet.',
    [{ inspectionId: existing.id, technician }],
  );
}

export async function resolveInspectionPlan(
  tx: InspectionCreationClient,
  input: InspectionCreationInput,
) {
  const property = await requireBuilding(tx, input.organizationId, input.buildingId, true);
  const unit = input.unitId
    ? await tx.propertywareUnit.findFirst({
        where: {
          id: input.unitId,
          organizationId: input.organizationId,
          buildingId: property.id,
          isActive: true,
        },
        select: {
          id: true,
          externalId: true,
          name: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          state: true,
          postalCode: true,
        },
      })
    : null;
  if (input.unitId && !unit)
    throw new ApplicationError(
      422,
      'INVALID_ACTIVE_UNIT',
      'Select an active unit belonging to this property.',
    );
  if (!unit) {
    // Multi-unit buildings must inspect a specific unit; "entire property"
    // is only valid for buildings without active units.
    const activeUnits = await tx.propertywareUnit.count({
      where: { buildingId: property.id, organizationId: input.organizationId, isActive: true },
    });
    if (activeUnits > 0)
      throw new ApplicationError(
        422,
        'UNIT_REQUIRED',
        'This property has units. Select which unit this inspection covers.',
      );
  }
  if (input.leaseId && !unit)
    throw new ApplicationError(
      422,
      'LEASE_REQUIRES_UNIT',
      'Select the lease unit before selecting a lease.',
    );
  const lease = input.leaseId
    ? await tx.propertywareLease.findFirst({
        where: {
          id: input.leaseId,
          organizationId: input.organizationId,
          unitId: unit!.id,
          isActive: true,
        },
        select: {
          id: true,
          externalId: true,
          leaseName: true,
          sourceStatus: true,
          startDate: true,
          endDate: true,
          scheduledMoveOutDate: true,
        },
      })
    : null;
  if (input.leaseId && !lease)
    throw new ApplicationError(
      422,
      'INVALID_LEASE_RELATIONSHIP',
      'The selected lease is not valid for this unit.',
    );
  const scheduledAt = input.scheduledAt;
  // Only the ordering is checked, not whether the times fall on `scheduledAt`.
  // The day is a DATE and the times are UTC instants, so "same day" has no
  // answer without a timezone — and a visit booked at 7pm Central is genuinely
  // the next UTC day. Asserting agreement here would reject correct data;
  // whichever timezone the office schedules in belongs in the sync, not here.
  if (input.scheduledStartAt && input.scheduledEndAt && input.scheduledEndAt < input.scheduledStartAt)
    throw new ApplicationError(
      422,
      'INVALID_VISIT_WINDOW',
      'The visit end time cannot be before its start time.',
    );
  const baselineInspectionId = await resolveLifecycleBaseline(tx, {
    organizationId: input.organizationId,
    propertyId: property.id,
    unitId: unit?.id ?? null,
    leaseId: lease?.id ?? null,
    inspectionType: input.inspectionType,
    scheduledAt,
  });
  /**
   * The layout an inspection is built from.
   *
   * `archivedAt: null` was missing, and its absence is a plain bug rather than
   * anything to do with the template below: the column's own comment says
   * "archived areas drop out of active lists", and every new inspection was
   * scoping them straight back in. An administrator who archived a room they
   * had merged away saw it reappear on the next visit with nothing to explain
   * why.
   */
  const layoutWhere = (areaUnitId: string | null) => ({
    propertyId: property.id,
    unitId: areaUnitId,
    status: PropertyAreaStatus.APPROVED,
    archivedAt: null,
  });
  const layoutSelect = {
    orderBy: { inspectionOrder: 'asc' as const },
    // `category` for the roof scope, which picks areas by what the property
    // records rather than by anything the caller sent. `source` for the
    // standard-template rule below.
    select: { id: true, category: true, source: true },
  };
  // Prefer the unit's own approved layout; fall back to the building-level
  // layout when the unit has none (identical-layout buildings share one
  // building-level plan instead of duplicating it per unit).
  const unitAreas = unit
    ? await tx.propertyArea.findMany({ where: layoutWhere(unit.id), ...layoutSelect })
    : [];
  const layoutAreas = unitAreas.length
    ? unitAreas
    : await tx.propertyArea.findMany({ where: layoutWhere(null), ...layoutSelect });
  /**
   * A standard-template room stands aside once a real layout exists.
   *
   * Without this, a property seeded by an occupied visit and later given a
   * move-in report carries both sets — the import matches areas by normalised
   * name, and "Main Bedroom" is not "Bedroom 1" — so the next move-out walks
   * about twenty-five rooms instead of twelve. See `standardLayoutSuperseded`
   * for why they are superseded rather than deleted.
   */
  const approvedAreas = layoutAreasFor(layoutAreas);

  /**
   * The areas this inspection actually covers, decided three different ways.
   *
   * ALL — move-in and move-out take the whole approved layout. They are
   * compared to each other area by area, and a subset on either end leaves
   * the other with counterparts that never resolve.
   *
   * CHOSEN — occupied and back-to-market take what the office picked.
   *
   * HVAC_SYSTEM — an HVAC visit inspects the property's system as one
   * subject, against a standard checklist. It has no floor plan and no room
   * walk, so it is given a single system-managed area purely because the
   * evidence, checklist and finding tables all require one.
   *
   * A caller who sends `areaIds` for a type that does not offer a choice is
   * refused rather than quietly widened or narrowed. They asked for
   * something the type cannot honour, and silently doing otherwise is how a
   * move-out ends up scoped differently from the move-in it will be judged
   * against.
   *
   * Every id is checked against the approved set, so a stale or foreign id
   * fails here rather than producing an inspection missing an area nobody
   * notices until a technician is standing in the property.
   */
  const areaScope = areaScopeFor(input.inspectionType);
  const requestedAreaIds = input.areaIds?.length ? [...new Set(input.areaIds)] : null;
  if (requestedAreaIds && areaScope !== AreaScope.CHOSEN)
    throw new ApplicationError(
      422,
      'AREA_SELECTION_NOT_ALLOWED',
      areaScope === AreaScope.HVAC_SYSTEM
        ? 'An HVAC visit inspects the property system as a whole, so it cannot be limited to a selection.'
        : areaScope === AreaScope.ROOF_AREAS
          ? 'A roof inspection covers every area recorded as a roof, so it cannot be limited to a selection.'
          : 'A move-in or move-out covers every area, so it cannot be limited to a selection.',
    );
  if (requestedAreaIds) {
    const approvedIds = new Set(approvedAreas.map((area) => area.id));
    const unknown = requestedAreaIds.filter((id) => !approvedIds.has(id));
    if (unknown.length)
      throw new ApplicationError(
        422,
        'INVALID_AREA_SELECTION',
        'Select only approved areas belonging to this property.',
      );
  }
  const scopedAreas =
    areaScope === AreaScope.HVAC_SYSTEM
      ? // Resolved separately below: this one is not a subset of the approved
        // layout, and a property with no layout at all still gets an HVAC visit.
        []
      : areaScope === AreaScope.ROOF_AREAS
        ? approvedAreas.filter((area) => area.category === AreaCategory.ROOF)
        : requestedAreaIds
          ? approvedAreas.filter((area) => requestedAreaIds.includes(area.id))
          : approvedAreas;

  /**
   * A property whose layout records no roof used to be refused here.
   *
   * It read as the same kind of problem as an unlaid-out property -- a
   * scheduling success reaching the technician as an empty job -- and the
   * message named the fix: categorise the roof area. Nobody ever did, because
   * no layout in this portfolio has a roof in it. A report import names rooms
   * and so does the standard template, so *every* roof inspection at a
   * laid-out property was refused; one roof inspection sat in
   * the held queue from 2026-07-15 until this was noticed on 2026-09-22.
   *
   * `roofArea` creates one on demand instead, the way `hvacSystemArea` has
   * always done for equipment. Every house has a roof; refusing to book one
   * because nobody drew it was the app asking the office to record something it
   * already knew.
   */

  const technicianWillCapture = input.allowTechnicianAreaCapture === true;
  /**
   * The floor-plan gate now applies to almost nothing, and that is the point.
   *
   * It never applied to an HVAC visit: that inspects equipment, not rooms, and
   * requiring a floor plan made HVAC unschedulable on every property in the
   * portfolio. What remains is the roof scope, which covers areas *recorded as
   * a roof* — no template records one, so a roof inspection at an unsurveyed
   * property would be a scheduling success that reaches the technician as an
   * empty job.
   *
   * Every other type walks rooms and is given the standard layout by
   * `ensureStandardLayout` instead of being refused (the office, 2026-09-22).
   * The refusal was the last thing standing between a property Propertyware
   * knows about and a visit somebody wants booked on it.
   */
  if (
    areaScope !== AreaScope.HVAC_SYSTEM &&
    !inspectionSeedsStandardLayout(input.inspectionType) &&
    !approvedAreas.length &&
    !technicianWillCapture
  )
    throw new ApplicationError(
      409,
      'NO_APPROVED_AREAS',
      unit
        ? 'Approve a floor plan for this unit (or a building-level plan) before creating an inspection.'
        : 'Upload or define the property floor plan and approve its areas before creating an inspection.',
    );
  /**
   * A duplicate is the same *work* booked twice, so the type is part of what
   * makes two inspections the same thing.
   *
   * The type was missing from this check, which made every kind of visit
   * mutually exclusive on a date. HVAC is the case that exposed it: the
   * schema calls it "equipment maintenance, outside the tenancy lifecycle
   * chain", and an air-conditioning service has nothing to do with a move-in
   * that happens to fall on the same day. The office could not book one
   * behind the other.
   *
   * Terminal work does not block either. A completed or cancelled
   * inspection is a record, not a booking — a move-in finished this morning
   * is the evidence the unit is ready for the next visit, so treating it as
   * a clash left that unit unbookable for the rest of the day. Only a live
   * booking of the same type at the same time is genuinely a second copy of
   * the same job.
   *
   * Nor does the visit being booked again (2026-10-22). A technician who could
   * not get in closes the visit as submitted, which this check still counts,
   * so booking it again for the same day was refused as a clash with itself:
   * the first request the office answered could not be booked for that
   * afternoon. The new visit is the second attempt at
   * that job, not a second copy of it. Only that one visit is left out; any
   * other live booking of the type that day still refuses.
   */
  const duplicate =
    input.skipDuplicateCheck || !sameDayRuleHolds(input.inspectionType)
    ? null
    : await tx.inspection.findFirst({
        where: {
          ...(input.rebookOf ? { id: { not: input.rebookOf } } : {}),
          organizationId: input.organizationId,
          propertywareBuildingId: property.id,
          propertywareUnitId: unit?.id ?? null,
          inspectionType: input.inspectionType,
          scheduledAt,
          status: { notIn: [InspectionStatus.COMPLETED, InspectionStatus.CANCELLED] },
        },
        select: DUPLICATE_BOOKING_SELECT,
      });
  if (duplicate) throw duplicateBooking(duplicate);

  return {
    organizationId: input.organizationId,
    property,
    unit,
    lease,
    inspectionType: input.inspectionType,
    scheduledAt,
    scheduledStartAt: input.scheduledStartAt ?? null,
    scheduledEndAt: input.scheduledEndAt ?? null,
    baselineInspectionId,
    approvedAreas,
    scopedAreas,
    technicianWillCapture,
  };
}

/**
 * The name of the single area HVAC inspections were given before 2026-09-16.
 *
 * Still the area a filter delivery hangs off, and still the area of every HVAC
 * inspection created before the report's sections became areas -- an
 * inspection's areas are a snapshot, so those keep it and answer the whole list
 * in it.
 */
export const HVAC_SYSTEM_AREA_NAME = 'HVAC System';

/**
 * The roof a roof inspection is walked on.
 *
 * Created on demand like the HVAC system area, because no floor plan in this
 * portfolio records one: a report import names rooms and the standard template
 * names rooms, so every roof inspection at a laid-out property was refused.
 */
export const ROOF_AREA_NAME = 'Roof';

/**
 * The `Property` row has to exist before an area can point at it.
 *
 * `PropertyArea.propertyId` carries a *building* id but its foreign key
 * references `Property`, a separate table that is populated lazily — the
 * floor-plan admin calls the same upsert before every area it creates. Most
 * buildings have never had one, so creating the area first violates
 * `PropertyArea_propertyId_fkey` and takes the whole sync down with it.
 */
async function ensureAreaProperty(tx: InspectionCreationClient, plan: InspectionPlan) {
  await tx.property.upsert({
    where: { id: plan.property.id },
    update: {},
    create: {
      id: plan.property.id,
      organizationId: plan.organizationId,
      name: plan.property.name,
      // The same fallbacks the floor-plan admin uses. These columns are
      // required and a Propertyware building is not guaranteed to have them.
      addressLine1: plan.property.addressLine1 || 'Address not provided',
      city: plan.property.city || 'Not provided',
      state: plan.property.state || 'TX',
      postalCode: plan.property.postalCode || 'Not provided',
    },
  });
}

/**
 * Finds or creates the one area a filter delivery hangs off.
 *
 * A delivery inspects nothing, but `InspectionArea`, `InspectionPhoto`,
 * `InspectionAreaChecklistResponse` and `InspectionFinding` all require an area,
 * so there has to be exactly one to point at.
 *
 * APPROVED on creation, and `source` records that nobody drew it. It is
 * deliberately NOT part of any floor plan: it has no marker and no floor, which
 * is why it is created here rather than through the floor-plan admin path.
 * `isRequired` is false: nothing on a delivery asks for it to be finished.
 */
async function hvacSystemArea(tx: InspectionCreationClient, plan: InspectionPlan) {
  await ensureAreaProperty(tx, plan);

  const where = {
    propertyId: plan.property.id,
    unitId: plan.unit?.id ?? null,
    floorId: null,
    name: HVAC_SYSTEM_AREA_NAME,
  };
  const existing = await tx.propertyArea.findFirst({ where, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.propertyArea.create({
    data: {
      ...where,
      inspectionOrder: 0,
      isRequired: false,
      status: PropertyAreaStatus.APPROVED,
      source: 'SYSTEM',
      environment: AreaEnvironment.INDOOR,
      category: AreaCategory.UTILITY,
      notes: 'Created automatically for HVAC inspections. Not part of the floor plan.',
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Finds or creates the roof a roof inspection is walked on.
 *
 * Every house has one, and no floor plan in this portfolio records it: a report
 * import names rooms, and the standard template names rooms too, so a roof
 * inspection at a laid-out property still found nothing categorised ROOF and
 * was refused -- one booked for 2026-07-15 had sat in the held queue ever
 * since.
 *
 * The same shape as `hvacSystemArea` and for the same reason: equipment and
 * structure that exist without anybody drawing them. `source: SYSTEM` keeps it
 * out of the room counts (`NON_ROOM_SOURCES`), so a property with a roof and
 * nothing else still reads as having no layout, and an occupied visit is still
 * seeded its rooms.
 *
 * Not added to `STANDARD_PROPERTY_LAYOUT` instead, which was the obvious move
 * and the wrong one: that list is walked on every occupied visit, and a roof is
 * not something a technician inspects from inside the kitchen.
 */
async function roofArea(tx: InspectionCreationClient, plan: InspectionPlan) {
  await ensureAreaProperty(tx, plan);

  const where = {
    propertyId: plan.property.id,
    unitId: plan.unit?.id ?? null,
    floorId: null,
    name: ROOF_AREA_NAME,
  };
  const existing = await tx.propertyArea.findFirst({ where, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.propertyArea.create({
    data: {
      ...where,
      inspectionOrder: 0,
      isRequired: true,
      status: PropertyAreaStatus.APPROVED,
      source: 'SYSTEM',
      environment: AreaEnvironment.OUTDOOR,
      category: AreaCategory.ROOF,
      notes: 'Created automatically for roof inspections. Not part of the floor plan.',
    },
    select: { id: true },
  });
  return created.id;
}

/** Where each section of the report is, for the area it becomes. */
const HVAC_SECTION_PLACE: Record<HvacSection, { category: AreaCategory; environment: AreaEnvironment }> = {
  Attic: { category: AreaCategory.ATTIC, environment: AreaEnvironment.INDOOR },
  Filters: { category: AreaCategory.UTILITY, environment: AreaEnvironment.INDOOR },
  'A/C unit': { category: AreaCategory.UTILITY, environment: AreaEnvironment.OUTDOOR },
  Thermostat: { category: AreaCategory.UTILITY, environment: AreaEnvironment.INDOOR },
};

/**
 * Finds or creates the areas an HVAC inspection is walked in: the four sections
 * of the office's report, in its order.
 *
 * One set per building and unit, reused by every HVAC visit there, so the
 * photographs and answers of successive visits sit against the same Attic and
 * the same A/C unit. Named exactly as the report's sections, because the name
 * is what decides which items an area asks (`hvacSectionOf`).
 *
 * Required, where the old single area was not: the office's rule (2026-09-16)
 * is that an HVAC inspection is submitted with every section's items answered
 * and photographed, and a required area is how the completion gate asks. A
 * section the property genuinely does not have is skipped with a reason, as a
 * room is.
 *
 * Not part of any floor plan -- `source` SYSTEM, no floor -- so none of them is
 * counted as a room layout. A property that already has an area of the same
 * name at no floor keeps it and it is used, because the database allows only one.
 */
async function hvacSectionAreas(tx: InspectionCreationClient, plan: InspectionPlan) {
  await ensureAreaProperty(tx, plan);

  const ids: string[] = [];
  // Every section but the filters, which the job's AC filter change scores now
  // (`HVAC_WALKED_SECTIONS`). The order is the report's, so an Attic made
  // before keeps its place.
  for (const section of HVAC_WALKED_SECTIONS) {
    const index = HVAC_SECTIONS.indexOf(section);
    const where = { propertyId: plan.property.id, unitId: plan.unit?.id ?? null, floorId: null, name: section };
    const existing = await tx.propertyArea.findFirst({ where, select: { id: true } });
    const id =
      existing?.id ??
      (
        await tx.propertyArea.create({
          data: {
            ...where,
            inspectionOrder: index,
            isRequired: true,
            status: PropertyAreaStatus.APPROVED,
            source: 'SYSTEM',
            ...HVAC_SECTION_PLACE[section],
            notes: 'Created automatically for HVAC inspections: a section of the office’s HVAC report. Not part of the floor plan.',
          },
          select: { id: true },
        })
      ).id;
    ids.push(id);
  }
  return ids;
}

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

/**
 * Makes sure the organization's HVAC checklist is the one in `HVAC_CHECKLIST`.
 *
 * One list for the whole organization, not one per property: the same items are
 * asked of every system in the portfolio, so copying them onto ~570 properties
 * would mean keeping ~570 copies in step every time a line is reworded.
 *
 * `skipDuplicates` rather than a count-then-insert: the partial unique index on
 * (organization, kind, label) where the area is null makes a re-run free, and
 * two inspections created at the same moment cannot produce two sets. Answers
 * already recorded against an item survive, because the row is reused rather
 * than replaced.
 *
 * And then kept in step, which it used not to be. A row once inserted was never
 * touched again, so when the office's report replaced the sixty-item form, the
 * old items would have gone on being asked beside the new ones, and a label the
 * two share ("Temperature split") would have stayed in the old form's section,
 * asked in no area at all. Now an item still in the list takes its section,
 * type, unit and place from it, and one no longer in it is archived: it stops
 * being asked, while every answer already given to it stays on its report.
 * Only rows that differ are written, so after the first inspection this is a
 * read.
 */
async function ensureHvacChecklist(tx: InspectionCreationClient, organizationId: string) {
  const rows = HVAC_CHECKLIST.map((item, index) => ({
    label: item.label,
    section: item.section as string,
    responseType: item.responseType,
    unit: item.unit ?? null,
    choices: item.choices ?? [],
    /**
     * Keywords only for the items a spoken walkthrough can cover.
     *
     * A reading is a number the technician types; no phrasing in a transcript
     * means "the split was 18 degrees", and pretending otherwise would tick a
     * measurement nobody took.
     */
    keywords: item.responseType === 'STATUS' ? keywordsFromLabel(item.label) : [],
    // The order of the report, which is the order it is walked.
    sortOrder: index,
  }));
  const scope = { organizationId, propertyAreaId: null, kind: AreaChecklistItemKind.AIR_CONDITIONING };

  await tx.areaChecklistItem.createMany({
    data: rows.map((row) => ({ ...scope, ...row })),
    skipDuplicates: true,
  });

  await tx.areaChecklistItem.updateMany({
    where: { ...scope, archivedAt: null, label: { notIn: rows.map((row) => row.label) } },
    data: { archivedAt: new Date() },
  });

  const current = await tx.areaChecklistItem.findMany({
    where: { ...scope, label: { in: rows.map((row) => row.label) } },
    select: {
      id: true,
      label: true,
      section: true,
      responseType: true,
      unit: true,
      choices: true,
      keywords: true,
      sortOrder: true,
      archivedAt: true,
    },
  });
  const wanted = new Map(rows.map((row) => [row.label, row]));
  for (const item of current) {
    const row = wanted.get(item.label)!;
    const inStep =
      !item.archivedAt &&
      item.section === row.section &&
      item.responseType === row.responseType &&
      item.unit === row.unit &&
      item.sortOrder === row.sortOrder &&
      sameList(item.choices, row.choices) &&
      sameList(item.keywords, row.keywords);
    if (inStep) continue;
    await tx.areaChecklistItem.update({
      where: { id: item.id },
      data: {
        section: row.section,
        responseType: row.responseType,
        unit: row.unit,
        choices: row.choices,
        keywords: row.keywords,
        sortOrder: row.sortOrder,
        archivedAt: null,
      },
    });
  }
}

/**
 * Makes sure the organization's occupied checklist exists.
 *
 * Organization-wide for the same reason the HVAC list is, and for a stronger
 * one: "Room condition" is the same question in a kitchen and in a hallway, so
 * there is nothing per-area about it at all. Writing it per area would put two
 * rows on every area of every property and leave thousands of copies to be kept
 * in step when the office rewords an option.
 *
 * The answers stay separate regardless — `InspectionAreaChecklistResponse` is
 * unique on `(inspectionAreaId, checklistItemId)`, so every room records its own
 * answer against the one shared item.
 *
 * `skipDuplicates` and the same partial unique index the HVAC list relies on, so
 * a re-run is free and two inspections created at the same moment cannot produce
 * two sets. An answer already recorded survives, because the row is reused
 * rather than replaced.
 *
 * No keywords. These are not items a spoken walkthrough can tick: no phrasing in
 * a transcript means "the overall condition of this room is Fair", and matching
 * the bare word "condition" against narration would answer the question for the
 * technician. They are two taps, which is the entire point of the list.
 */
async function ensureOccupiedChecklist(tx: InspectionCreationClient, organizationId: string) {
  await tx.areaChecklistItem.createMany({
    data: OCCUPIED_CHECKLIST.map((item, index) => ({
      organizationId,
      propertyAreaId: null,
      kind: AreaChecklistItemKind.OCCUPIED,
      label: item.label,
      // Two items need no heading, and an empty-looking subheading above every
      // room is worse than none.
      section: null,
      responseType: item.responseType,
      unit: null,
      choices: item.choices,
      keywords: [],
      sortOrder: index,
    })),
    skipDuplicates: true,
  });
}

/**
 * Gives a property the standard layout when it has none, and returns the areas.
 *
 * The Jobber sync's own comment names the problem: visits are refused or
 * arrive empty "on a property with no approved plan, which is currently every
 * property in this portfolio". So an occupied inspection reached the technician
 * with no rooms, and the technician typed them in — at every property, on every
 * visit, inside the fifteen minutes the office allows for the whole walk.
 *
 * ── WHERE THIS RUNS, AND WHY NOT IN `resolveInspectionPlan` ──────────────────
 *
 * Here, in the writer. `resolveInspectionPlan` is deliberately read-only — the
 * Jobber sync calls it to validate a visit without writing anything — and this
 * has to create rows. `hvacSystemArea` sits here for exactly the same reason.
 *
 * ── WHICH SCOPES GET IT, AND WHAT IT COSTS ───────────────────────────────────
 *
 * Every scope that walks rooms: occupied and back-to-market, and — since
 * 2026-09-22 — move-in and move-out as well. `inspectionSeedsStandardLayout`
 * is the rule, shared with the console so the form and the writer cannot
 * disagree about which visits can be booked.
 *
 * Move-in and move-out were excluded, on two arguments. The first is real and
 * survives: the type *overrides* `isRequired` there, so a guessed Bedroom 3 at
 * a one-bedroom property is mandatory and the technician has to skip it. The
 * office weighed that against the alternative and took it — "moses will skip
 * them" — because the alternative was the visit not existing.
 *
 * The second does not survive: that a move-out compared to its move-in area by
 * area would be judged against rooms nobody has seen. Both ends now take the
 * *same* property layout, which is the condition the comparison wants; a room
 * neither visit walked carries no evidence on either side and the comparison
 * says so rather than inventing a difference. The properties this reaches have
 * no move-in on record at all — that is why they have no layout.
 *
 * The layout written here is the *property's*, permanently, so whichever visit
 * arrives first establishes it and every later inspection of any type inherits
 * it through the ordinary lookup.
 */
async function ensureStandardLayout(tx: InspectionCreationClient, plan: InspectionPlan) {
  /**
   * The `Property` row has to exist before an area can point at it.
   *
   * `PropertyArea.propertyId` carries a *building* id but its foreign key
   * references `Property`, a separate table populated lazily. Most buildings
   * have never had one, so creating an area first violates the foreign key and
   * takes the whole sync down with it — the same trap `hvacSystemArea`
   * documents, and the same upsert.
   */
  await tx.property.upsert({
    where: { id: plan.property.id },
    update: {},
    create: {
      id: plan.property.id,
      organizationId: plan.organizationId,
      name: plan.property.name,
      addressLine1: plan.property.addressLine1 || 'Address not provided',
      city: plan.property.city || 'Not provided',
      state: plan.property.state || 'TX',
      postalCode: plan.property.postalCode || 'Not provided',
    },
  });

  /**
   * Written at the unit when there is one, at the building when there is not.
   *
   * Mirrors the lookup in `resolveInspectionPlan`, which prefers a unit's own
   * layout and falls back to the building's. Seeding at the wrong level would
   * produce areas the next inspection does not find.
   */
  const unitId = plan.unit?.id ?? null;
  await tx.propertyArea.createMany({
    data: STANDARD_PROPERTY_LAYOUT.map((area, index) => ({
      propertyId: plan.property.id,
      unitId,
      floorId: null,
      name: area.name,
      inspectionOrder: index,
      isRequired: area.isRequired,
      // Approved, or the snapshot would exclude every one of them and this
      // would fix nothing. The provenance below is what keeps that honest.
      status: PropertyAreaStatus.APPROVED,
      source: STANDARD_LAYOUT_SOURCE,
      environment: area.environment as AreaEnvironment,
      category: (area.category as AreaCategory | null) ?? null,
      notes: STANDARD_LAYOUT_NOTE,
    })),
    // The unique index on (propertyId, unitId, floorId, name) is NULLS NOT
    // DISTINCT, so this is idempotent and two inspections created at the same
    // moment cannot produce two layouts.
    skipDuplicates: true,
  });

  const areas = await tx.propertyArea.findMany({
    where: { propertyId: plan.property.id, unitId, status: PropertyAreaStatus.APPROVED },
    orderBy: { inspectionOrder: 'asc' },
    select: { id: true, name: true, category: true, environment: true },
  });

  /**
   * The room checklists for the areas just created.
   *
   * Deterministic, from the shared table — never the AI generator. That makes a
   * provider call, and this runs inside the inspection-creation transaction,
   * where a 60-second call would be dropped by the pooler and lose the
   * inspection along with it. An administrator can regenerate a better list
   * later; a technician needs *a* list now.
   *
   * Occupied visits do not read these — their checklist is organization-wide —
   * but the move-in and move-out that inherit this layout do.
   */
  await tx.areaChecklistItem.createMany({
    data: areas.flatMap((area) =>
      checklistTemplateFor({
        name: area.name,
        category: area.category,
        environment: area.environment,
      }).map((label, index) => ({
        organizationId: plan.organizationId,
        propertyAreaId: area.id,
        kind: AreaChecklistItemKind.ROOM,
        label,
        keywords: keywordsFromLabel(label),
        sortOrder: index,
      })),
    ),
    skipDuplicates: true,
  });

  return areas.map((area) => ({ id: area.id, category: area.category }));
}

/**
 * Writes the inspection a resolved plan describes.
 *
 * Split from the resolution above so the area snapshot — the thing the whole
 * technician workflow reads — can never be skipped by a caller that only meant
 * to insert a row.
 */
export async function insertInspection(
  tx: InspectionCreationClient,
  plan: InspectionPlan,
  details: InspectionRecordDetails,
) {
  /**
   * HVAC resolves its area here rather than in the plan.
   *
   * `resolveInspectionPlan` is deliberately read-only — the Jobber sync calls it
   * to validate a visit without writing anything — and this one has to create a
   * row the first time a property is inspected.
   */
  let areaIds: string[];
  if (areaScopeFor(plan.inspectionType) === AreaScope.HVAC_SYSTEM) {
    await ensureHvacChecklist(tx, plan.organizationId);
    // An HVAC inspection is walked in the report's sections. A filter delivery,
    // which shares the scope and asks nothing, keeps the one area it always had.
    areaIds =
      plan.inspectionType === InspectionType.HVAC
        ? await hvacSectionAreas(tx, plan)
        : [await hvacSystemArea(tx, plan)];
  } else if (areaScopeFor(plan.inspectionType) === AreaScope.ROOF_AREAS) {
    /**
     * Whatever the property records as a roof, and a created one when it
     * records none -- which is every property here. See `roofArea`.
     */
    areaIds = plan.scopedAreas.length
      ? plan.scopedAreas.map((area) => area.id)
      : [await roofArea(tx, plan)];
  } else {
    /**
     * An occupied visit walks ordinary rooms, so it resolves its areas exactly
     * as every other type does — only the questions differ. The list is written
     * here rather than at floor-plan approval because it is not a property's
     * list: it belongs to the organization, and a property that has never had an
     * occupied inspection has no reason to carry a copy.
     */
    if (checklistKindFor(plan.inspectionType) === 'OCCUPIED')
      await ensureOccupiedChecklist(tx, plan.organizationId);
    /**
     * A visit that walks rooms, at a property with no rooms recorded.
     *
     * A plan that resolved to nothing is a property with no approved layout —
     * 147 of the 588 active ones. Rather than the refusal that used to stand
     * here, the visit is given the standard template; see
     * `ensureStandardLayout` for which scopes and what it costs.
     *
     * After the checklist above, and independent of it: an occupied visit at a
     * property nobody has laid out needs both, and neither reads the other.
     */
    areaIds =
      inspectionSeedsStandardLayout(plan.inspectionType) && !plan.scopedAreas.length
        ? (await ensureStandardLayout(tx, plan)).map((area) => area.id)
        : plan.scopedAreas.map((area) => area.id);
    /**
     * A back-to-market visit always ends at the sign, supra and lockbox
     * (Moses, 2026-10-08) -- unless the office picked an area that already is
     * one, which a technician may have added by hand at this property.
     */
    if (plan.inspectionType === InspectionType.BACK_TO_MARKET) {
      await ensureBtmLockboxChecklist(tx, plan.organizationId);
      const chosen = areaIds.length
        ? await tx.propertyArea.findMany({ where: { id: { in: areaIds } }, select: { name: true } })
        : [];
      if (!includesLockboxArea(chosen)) {
        await ensureAreaProperty(tx, plan);
        areaIds = [
          ...areaIds,
          await btmLockboxPropertyArea(tx, { propertyId: plan.property.id, unitId: plan.unit?.id ?? null }),
        ];
      }
    }
  }
  try {
    return await tx.inspection.create({
      data: {
        organizationId: plan.organizationId,
        propertywareBuildingId: plan.property.id,
        propertywareUnitId: plan.unit?.id,
        propertywareLeaseId: plan.lease?.id,
        inspectionType: plan.inspectionType,
        baselineInspectionId: plan.baselineInspectionId,
        priority: details.priority,
        internalNotes: details.internalNotes,
        createdById: details.createdById,
        scheduledAt: plan.scheduledAt,
        scheduledStartAt: plan.scheduledStartAt,
        scheduledEndAt: plan.scheduledEndAt,
        source: details.source ?? InspectionSource.MANUAL,
        jobberVisitId: details.jobberVisitId,
        jobberJobId: details.jobberJobId,
        jobberJobNumber: details.jobberJobNumber,
        jobberUpdatedAt: details.jobberUpdatedAt,
        jobberVisitTitle: details.jobberVisitTitle,
        jobberVisitDetails: details.jobberVisitDetails,
        jobberCompanionOfId: details.jobberCompanionOfId,
        jobId: details.jobId,
        parentInspectionId: details.parentInspectionId,
        ...(details.inspectionRound ? { inspectionRound: details.inspectionRound } : {}),
        workOrderKey: details.workOrderKey,
        workOrderNumber: details.workOrderNumber,
        // Spread rather than assigned, so omitting them leaves the column
        // defaults exactly as they were for every existing caller.
        ...(details.status ? { status: details.status } : {}),
        ...(details.completedAt ? { completedAt: details.completedAt } : {}),
        // Recorded even when the property turned out to have areas after
        // all: it is the administrator's instruction to the technician, not
        // a description of what the property had at the time.
        allowTechnicianAreaCapture: plan.technicianWillCapture,
        propertySnapshot: propertySnapshot(plan.property, plan.unit),
        leaseSnapshot: plan.lease ? leaseSnapshot(plan.lease) : Prisma.JsonNull,
        areas: {
          create: areaIds.map((propertyAreaId) => ({ propertyAreaId })),
        },
      },
    });
  } catch (error) {
    /**
     * There is NO unique index behind the duplicate check in
     * `resolveInspectionPlan`. A comment here used to claim a "partial unique
     * index on (org, building, unit, scheduledAt)" was the race-proof backstop;
     * `pg_indexes` on this table lists only the primary key, and no migration
     * has ever created one. So the findFirst is the only gate, and two
     * concurrent creates can both pass it.
     *
     * That race is left open deliberately rather than papered over: the
     * matching index would have to be partial (`WHERE status NOT IN
     * ('COMPLETED','CANCELLED')`) to agree with the rule above, existing
     * rows would need checking against it first, and adding it silently
     * here would be a schema change nobody asked for. Booking the same
     * visit twice in the same second is also not a thing the office does by
     * hand.
     *
     * It stops being merely theoretical once a sync writes inspections on a
     * schedule, so it is worth revisiting alongside the Jobber worker rather
     * than inheriting unexamined.
     *
     * The mapping is kept because P2002 can still arrive from the nested
     * area creates, and a 409 is the honest answer to either.
     */
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw duplicateBooking();
    throw error;
  }
}
