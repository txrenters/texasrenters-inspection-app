import {
  AiProvider,
  AreaCategory,
  AreaEnvironment,
  FindingRejectReason,
  FindingType,
  InspectionSource,
  InspectionType,
  Severity,
  SkillRequirementLevel,
} from '@prisma/client';
import {
  JOB_INSPECTION_TYPES,
  JOB_NUMBER_MAX_LENGTH,
  JOB_TITLE_MAX_LENGTH,
  MAX_BOOKING_FILTER_QUANTITY,
  PLACE_KINDS,
  PROPERTY_DIRECTORIES,
  type JobInspectionType,
  type PlaceKind,
  type PropertyDirectory,
} from '@texasrenters/shared';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { MAX_GUIDANCE_LENGTH } from './ai-guidance.service';

/** Marking a room's action repaired after the walkthrough; see `RecordingActionRepairInput`. */
export class RecordingActionRepairDto {
  @IsIn(['REPAIRS', 'PAINTING', 'CLEANING']) group!: 'REPAIRS' | 'PAINTING' | 'CLEANING';
  @IsString() @MinLength(1) @MaxLength(400) text!: string;
  @IsBoolean() repaired!: boolean;
}

export class PaginationDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class PropertyListQueryDto extends PaginationDto {
  @IsOptional() @IsUUID() portfolioId?: string;
  @IsOptional() @IsString() @MaxLength(120) city?: string;
  @IsOptional() @IsString() @MaxLength(40) state?: string;
  @IsOptional() @IsIn(['true', 'false']) active?: string;
  @IsOptional() @IsIn(['true', 'false']) hasUpcomingMoveOut?: string;
  @IsOptional() @IsIn(['true', 'false']) hasUnassignedInspection?: string;

  /**
   * Whether a tenant is in residence — **not** whether we still manage it.
   *
   * Those are two different Propertyware fields and conflating them would be a
   * real error: `isActive` (the `active` flag) says the property is under
   * management, while occupancy lives in `sourceStatus`. 132 of the 574 active
   * properties are `Vacant`, and every one of them is still managed and still
   * inspectable — a move-out inspection happens *because* a property became
   * vacant.
   *
   * A string enum rather than a boolean because Propertyware writes the words,
   * and a third value already exists in the data (`Inactive`) that is neither.
   */
  @IsOptional() @IsIn(['OCCUPIED', 'VACANT']) occupancy?: string;

  /**
   * Which list of "Properties & addresses" (2026-12-30): `HOMES` is what
   * Propertyware manages and the demo ones, `PLACES` the stores, offices and
   * other addresses made in this app. Left out, both -- as the Schedule's
   * search and every picker need, since a job is booked at either.
   */
  @IsOptional() @IsIn(PROPERTY_DIRECTORIES) directory?: PropertyDirectory;

  /** Among `PLACES`, only the stores, the offices or the others. */
  @IsOptional() @IsIn(PLACE_KINDS) placeKind?: PlaceKind;
}

export class TenantListQueryDto extends PaginationDto {
  /**
   * `TBP` narrows to tenancies the office has confirmed are enrolled.
   *
   * Deliberately not a boolean. Propertyware writes `Yes`, `No` and
   * `Not Verified`, and the third means nobody has checked — a boolean would
   * file those twelve tenancies under whichever side the coercion picked.
   */
  @IsOptional() @IsIn(['TBP', 'NOT_TBP']) enrollment?: string;
  @IsOptional() @IsIn(['true', 'false']) active?: string;
}

export class PortfolioListQueryDto extends PaginationDto {}

export class UnitListQueryDto extends PaginationDto {
  @IsOptional() @IsIn(['true', 'false']) active?: string;
  @IsOptional() @IsIn(['true', 'false']) vacant?: string;
}

export class LeaseListQueryDto extends PaginationDto {
  @IsOptional() @IsString() @MaxLength(80) status?: string;
  @IsOptional() @IsDateString() scheduledMoveOutFrom?: string;
  @IsOptional() @IsDateString() scheduledMoveOutTo?: string;
  @IsOptional() @IsIn(['true', 'false']) active?: string;
}

export class InspectionListQueryDto extends PaginationDto {
  @IsOptional() @IsString() portfolioId?: string;
  @IsOptional() @IsUUID() propertyId?: string;
  @IsOptional() @IsUUID() technicianId?: string;
  @IsOptional() @IsEnum(InspectionType) inspectionType?: InspectionType;
  /**
   * Where the visit came from. `WORK_ORDER` is the repair work the maintenance
   * app handed over for the in-house crews: the Work orders page lists those.
   */
  @IsOptional() @IsEnum(InspectionSource) source?: InspectionSource;
  @IsOptional() @IsIn(['ASSIGNED', 'UNASSIGNED']) assignmentStatus?: string;
  /**
   * Where the visit stands, in the office's words (`VisitState`): Scheduled,
   * In progress, Done, Could not get in, Follow-up, Cancelled. A raw status is
   * still accepted for links written before. Until 2026-10-07 the filter
   * offered six of the ten statuses, and its "Completed" left out the submitted
   * visits the office counts as done.
   */
  @IsOptional()
  @IsIn([
    'SCHEDULED',
    'IN_PROGRESS',
    'DONE',
    'COULD_NOT_GET_IN',
    'FOLLOW_UP',
    'CANCELLED',
    'TECHNICIAN_SUBMITTED',
    'PROCESSING',
    'REVIEW_REQUIRED',
    'UNDER_REVIEW',
    'TBD',
    'FOLLOW_UP_REQUIRED',
    'COMPLETED',
  ])
  status?: string;
  /**
   * One day, `YYYY-MM-DD`: the visits scheduled on it.
   *
   * `scheduledAt` is a date, stored as that day's UTC midnight, so a day is an
   * equality -- not a range of Texas instants. The list used to send the Texas
   * day's bounds, and the end of that day is the next morning in UTC: cut to a
   * date against the column, it took the next day's visits in as well (the
   * office, 2026-10-07: "if I search for a property or a schedule ... it will
   * not show sometimes").
   */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) scheduledOn?: string;
  @IsOptional() @IsDateString() scheduledFrom?: string;
  @IsOptional() @IsDateString() scheduledTo?: string;
  @IsOptional() @IsIn(['true', 'false']) unassignedOnly?: string;
  /**
   * With `unassignedOnly`, for the Schedule's Unscheduled panel (2026-12-22): also the visits of this app's own
   * that were scheduled later, whoever is on them -- Jobber's "Schedule later" keeps the team.
   */
  @IsOptional() @IsIn(['true', 'false']) withScheduledLater?: string;
  /**
   * Only the work orders the maintenance app has as finished whose Jobber job
   * nobody completed (2026-12-08), for the Work orders list.
   */
  @IsOptional() @IsIn(['true', 'false']) finishedNotInJobber?: string;
  /**
   * Only the benefit-package visits.
   *
   * A visit of this programme either came from a quarter's plan or was booked
   * in Jobber under its name, and both are wanted: the quarters before this
   * system planned them exist only as the second (the office, 2026-09-21,
   * looking for Q3 in a list of 1,533 inspections).
   */
  @IsOptional() @IsIn(['true', 'false']) tbpOnly?: string;
  /**
   * One quarter of the programme, as the office writes it: "Q4 2026".
   *
   * Not the same as the days the calendar calls that quarter. A plan may start
   * fifteen days early, so Q4's first visits fall in September -- 36 HVAC and
   * 19 occupied of them this year -- and reading them as Q3 puts HVAC in a
   * quarter that has none (the office, 2026-09-21: "why there's an HVAC on Q3").
   */
  @IsOptional() @IsString() @Matches(/^Q[1-4] \d{4}$/) quarter?: string;
  /**
   * Which end of the calendar the list starts from. Newest first by default.
   *
   * The office reads the list both ways -- the next visits to happen, and the
   * oldest still open -- and got only one of them (2026-09-21: "can we add a
   * function also in this column that if I click the sort will rotate").
   */
  @IsOptional() @IsIn(['asc', 'desc']) scheduledOrder?: string;
  /** By the day each arrived instead of its scheduled day: the Work orders list's Received (2026-12-18). */
  @IsOptional() @IsIn(['asc', 'desc']) receivedOrder?: string;
  /**
   * Only the work orders the maintenance app has at this status now, in its
   * own words, whatever their case (2026-12-18), for the Work orders list.
   */
  @IsOptional() @IsString() @MaxLength(120) maintenanceStatus?: string;
  /**
   * Also answer how many of each type the same filters hold, for the type tabs
   * across the top of the list (console-development, 2026-10-09). Asked for
   * rather than always sent: the list endpoint has other callers that would
   * pay for a grouped count they never read.
   */
  @IsOptional() @IsIn(['true', 'false']) withTypeCounts?: string;
}

/** One filter a booking asks the technician to bring. */
export class JobberBookingFilterDto {
  /** Checked against the size pattern by `jobberBookingProblems`, which says what is wrong. */
  @IsString() @MaxLength(40) size!: string;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_BOOKING_FILTER_QUANTITY) quantity?: number;
  @IsOptional() @IsString() @MaxLength(80) location?: string | null;
  @IsOptional() @IsBoolean() media?: boolean;
}

export class JobberBookingTenantDto {
  @IsString() @MaxLength(120) name!: string;
  @IsArray() @ArrayMaxSize(4) @IsString({ each: true }) @MaxLength(40, { each: true }) phones!: string[];
  @IsOptional() @IsString() @MaxLength(120) unit?: string | null;
}

export class JobberBookingServicesDto {
  @IsBoolean() filterChange!: boolean;
  @IsBoolean() pestControl!: boolean;
  @IsBoolean() fleaTreatment!: boolean;
}

/**
 * Book the inspection's visit in Jobber as well: `JobberBookingInput` in shared.
 *
 * The server writes the title and Details from it with the function the console
 * previews with, so what was read before booking is what Jobber receives.
 */
export class JobberBookingDto {
  @IsOptional() @IsString() @MaxLength(20) zone?: string | null;
  @IsBoolean() benefitPackage!: boolean;
  @ValidateNested() @Type(() => JobberBookingServicesDto) services!: JobberBookingServicesDto;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => JobberBookingFilterDto)
  filters!: JobberBookingFilterDto[];
  @IsOptional() @IsString() @MaxLength(40) planTier?: string | null;
  @IsBoolean() hvacOptedOut!: boolean;
  @IsBoolean() contactTenantsBeforeArrival!: boolean;
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => JobberBookingTenantDto)
  tenants!: JobberBookingTenantDto[];
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(300, { each: true }) accessNotes!: string[];
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(1000, { each: true }) notes!: string[];
}

/**
 * The services a visit books besides its inspection, when it is not booked in
 * Jobber from here: `VisitServicesBooking` in shared.
 *
 * Written onto the inspection as its Details' services line, which is what the
 * phone lists the job's services from.
 */
export class VisitServicesDto {
  @ValidateNested() @Type(() => JobberBookingServicesDto) services!: JobberBookingServicesDto;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => JobberBookingFilterDto)
  filters!: JobberBookingFilterDto[];
}

/** Where a booking would go, asked before the inspection exists. */
export class JobberBookingContextQueryDto {
  @IsUUID() propertyId!: string;
  @IsOptional() @IsUUID() unitId?: string;
  @IsOptional() @IsUUID() leaseId?: string;
  @IsOptional() @IsUUID() technicianId?: string;
}

export class CreateAdminInspectionDto {
  @IsUUID() propertyId!: string;
  @IsOptional() @IsUUID() unitId?: string;
  @IsOptional() @IsUUID() leaseId?: string;
  @IsOptional() @IsUUID() technicianId?: string;
  @IsDateString() scheduledAt!: string;
  @IsOptional() @IsEnum(InspectionType) inspectionType: InspectionType = InspectionType.MOVE_IN;
  @IsOptional() @IsIn(['STANDARD', 'HIGH']) priority = 'STANDARD';
  @IsOptional() @IsString() @MaxLength(2000) internalNotes?: string;
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;
  /**
   * The areas to inspect, when the type does not demand all of them.
   *
   * Occupied, back-to-market and HVAC inspect a chosen part of the property, so
   * the scope is stated here and only these areas are attached. Omitted means
   * every approved area, which is what a move-in and move-out always get —
   * sending a subset for those is refused rather than silently widened, because
   * a move-out missing an area has no counterpart in its move-in and the
   * comparison drops it without a trace.
   */
  @IsOptional() @IsUUID('4', { each: true }) areaIds?: string[];
  /**
   * Schedule without an approved floor plan and let the technician survey the
   * areas on site. Their areas are written to the property as DRAFT, so an
   * administrator still approves the permanent layout.
   */
  @IsOptional() @IsBoolean() allowTechnicianAreaCapture?: boolean;
  /** Book the visit in Jobber too: occupied, move-in, move-out, back-to-market or HVAC. */
  @IsOptional() @ValidateNested() @Type(() => JobberBookingDto) jobberBooking?: JobberBookingDto;
  /**
   * The services the visit books, for one not booked in Jobber from here.
   * Ignored alongside `jobberBooking`, which carries its own.
   */
  @IsOptional() @ValidateNested() @Type(() => VisitServicesDto) visitServices?: VisitServicesDto;
}

/**
 * A job: `CreateJobInput` in shared. Every field of it is named here, because
 * the pipe refuses a field this class does not declare.
 */
export class CreateAdminJobDto {
  @IsUUID() propertyId!: string;
  @IsOptional() @IsUUID() unitId?: string;
  @IsOptional() @IsUUID() leaseId?: string;
  @IsDateString() scheduledAt!: string;
  @IsOptional() @IsUUID() technicianId?: string;
  @IsOptional() @IsString() @MaxLength(JOB_TITLE_MAX_LENGTH) title?: string;
  @IsOptional() @IsString() @MaxLength(JOB_NUMBER_MAX_LENGTH) number?: string;
  @IsArray()
  @ArrayMinSize(1, {
    message: 'Tick at least one inspection. A job of services alone comes with the next phone update.',
  })
  @ArrayMaxSize(JOB_INSPECTION_TYPES.length)
  @ArrayUnique({ message: 'Each kind of inspection can be ticked once in a job.' })
  @IsIn(JOB_INSPECTION_TYPES, { each: true })
  inspectionTypes!: JobInspectionType[];
  /** The services, for a job not booked in Jobber; ignored beside `jobberBooking`, which carries its own. */
  @IsOptional() @ValidateNested() @Type(() => VisitServicesDto) visitServices?: VisitServicesDto;
  /** Book the job's one Jobber visit, on its lead inspection. */
  @IsOptional() @ValidateNested() @Type(() => JobberBookingDto) jobberBooking?: JobberBookingDto;
  @IsOptional() @IsIn(['STANDARD', 'HIGH']) priority?: 'STANDARD' | 'HIGH';
  @IsOptional() @IsString() @MaxLength(2000) internalNotes?: string;
  @IsOptional() @IsBoolean() allowTechnicianAreaCapture?: boolean;
  /** One press of Save: a retry with the same key returns the job it made. */
  @IsString() @MinLength(8) @MaxLength(120) requestKey!: string;
}

/** More inspections on a job: `AddJobWorkInput` in shared. */
export class AddJobWorkDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Tick at least one inspection to add.' })
  @ArrayMaxSize(JOB_INSPECTION_TYPES.length)
  @ArrayUnique()
  @IsIn(JOB_INSPECTION_TYPES, { each: true })
  inspectionTypes!: JobInspectionType[];
}

/** The visit's title and Details, as edited in the console. */
export class UpdateJobberVisitDto {
  @IsOptional() @IsString() @MaxLength(300) title?: string;
  @IsString() @MaxLength(10000) details!: string;
}

export class UpdateAdminInspectionDto {
  @IsOptional() @IsDateString() scheduledAt?: string;
  @IsOptional() @IsIn(['STANDARD', 'HIGH']) priority?: string;
  @IsOptional() @IsString() @MaxLength(2000) internalNotes?: string;
  /**
   * The visit's hours, as Texas clock times ("09:00"): both or neither, and
   * `anytime` clears them (2026-12-21, Edit visit for a visit only this app
   * has). Refused for a visit Jobber holds, whose hours are changed through
   * its own Edit visit and sent to Jobber.
   */
  @IsOptional() @Matches(/^([01]d|2[0-3]):[0-5]d$/) startTime?: string;
  @IsOptional() @Matches(/^([01]d|2[0-3]):[0-5]d$/) endTime?: string;
  @IsOptional() @IsBoolean() anytime?: boolean;
  // Finalization (COMPLETED) is a separate, permission-gated action; this generic
  // update only allows cancellation.
  @IsOptional() @IsIn(['CANCELLED']) status?: string;
  @IsOptional() @IsString() @MaxLength(500) cancellationReason?: string;
  /**
   * The report's closing block, written at sign-off.
   *
   * Kept apart from `internalNotes`, which is deliberately never published —
   * these three are printed on the document a tenant and an owner read. Folding
   * them into the internal note would either leak it or bury them.
   */
  @IsOptional() @IsString() @MaxLength(1000) nextInspectionAlert?: string;
  @IsOptional() @IsString() @MaxLength(4000) maintenanceComments?: string;
  @IsOptional() @IsString() @MaxLength(4000) generalComments?: string;
}

/** Finalize (complete) an inspection — a human-only decision (spec §11). */
export class FinalizeInspectionDto {
  // Required only to override the unresolved-required-items block; the override
  // is recorded in the audit trail.
  @IsOptional() @IsString() @MinLength(2) @MaxLength(500) overrideReason?: string;
}

/**
 * Close an inspection the technician never submitted.
 *
 * The reason is **required**, unlike the finalize override: this skips the
 * submit and review steps entirely, so the only record of why it was closed is
 * what the person types here.
 */
export class CompleteInspectionDto {
  @IsString() @MinLength(2) @MaxLength(500) reason!: string;
}

/** Mark an inspection TBD / pending-finalization (spec §11). */
export class InspectionTbdDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/** Require a follow-up inspection with an optional planned date and tasks. */
export class InspectionFollowUpDto {
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsString() @MaxLength(2000) tasks?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/** The most areas one send may name; a house walks about thirty. */
export const MAX_EVIDENCE_REQUEST_AREAS = 60;

/**
 * Ask the technician for more evidence in one area, or in several at once.
 *
 * The note is required: a request that does not say what is wrong sends the
 * technician back to a finished room with nothing to act on, which is the
 * failure this whole route exists to fix.
 *
 * `inspectionAreaIds` names the areas (the office, 2026-12-12, of the one-area
 * picker: "this should be checkbox so we can request as many as we need").
 * `inspectionAreaId` is the one-area form the console sent before that, still
 * read so a console tab opened before the release keeps working.
 *
 * `checklistItemIds` is optional — omitted or empty means the whole area. When
 * given, the ids are checked against that area's own checklist, so a request
 * can never point at an item the technician's app will not show. Items belong
 * to one area, so they are refused when more than one area is named.
 */
export class CreateEvidenceRequestDto {
  @ValidateIf((body: CreateEvidenceRequestDto) => body.inspectionAreaIds === undefined)
  @IsUUID()
  inspectionAreaId?: string;
  @ValidateIf(
    (body: CreateEvidenceRequestDto) =>
      body.inspectionAreaIds !== undefined || body.inspectionAreaId === undefined,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_EVIDENCE_REQUEST_AREAS)
  @IsUUID('4', { each: true })
  inspectionAreaIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  checklistItemIds?: string[];
  @IsString() @MinLength(3) @MaxLength(1000) note!: string;
}

/**
 * A photograph the office adds to one area of an inspection from the console
 * (the office, 2026-12-12: "office should be able to upload evidence also ...
 * directly to the console").
 *
 * The key is the console's own, one per file, so a retried upload is the same
 * photograph and not a second copy.
 */
export class OfficePhotoUploadDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) idempotencyKey!: string;
  @IsOptional() @IsUUID() checklistItemId?: string;
  @IsOptional() @IsString() @MaxLength(120) label?: string;
}

/**
 * The office takes a photograph off an inspection (the office, 2026-12-12:
 * "they want to be able to remove or replace evidence too").
 *
 * The reason is required, as it is for a reopen: this changes what a closed
 * report shows, so the history has to say why on every use.
 */
export class RemovePhotoDto {
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

/**
 * The title and date a report prints (2026-12-15). A field left out stays as
 * it is; null or empty puts back the form's name or the day it was completed.
 */
export class InspectionReportDetailsDto {
  @IsOptional() @IsString() @MaxLength(200) reportTitle?: string | null;
  @IsOptional() @IsString() @Matches(/^(\d{4}-\d{2}-\d{2})?$/) reportDate?: string | null;
  /**
   * The inspection's type, changed with its title (2026-12-16): a move-in made
   * a move-out or the other way round. Any other type is refused by the
   * service, in words (`assertRetypable`).
   */
  @IsOptional() @IsEnum(InspectionType) inspectionType?: InspectionType;
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

/** The same, with the photograph that takes its place sent beside it. */
export class ReplacePhotoDto extends RemovePhotoDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) idempotencyKey!: string;
}

/** Move an inspection into administrator review / request more evidence. */
export class InspectionUnderReviewDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/**
 * Send a submitted or finalized inspection back to the technician (spec §11).
 *
 * The reason is required, unlike the other review transitions. This one can
 * reverse a finalization — the human decision that closed the inspection — so
 * the audit trail has to say why on every use, not only when overriding.
 */
export class ReopenInspectionDto {
  // Trimmed before validation, or "  " satisfies MinLength(2) and the audit
  // trail records whitespace as the justification for reversing a
  // finalization. The web dialog trims already; the API is where the guarantee
  // has to hold unconditionally.
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason!: string;
}

/** Merge a duplicate inspection area into another within the same inspection. */
/**
 * Areas to add to an inspection that is already under way.
 *
 * Ids of *property* areas, not inspection areas: the caller is choosing from the
 * property's approved layout, and the InspectionArea row is what this creates.
 *
 * A list rather than one id, because the office discovers a missed room and a
 * missed hallway in the same breath, and two requests would mean two
 * notifications on the technician's handset for one decision.
 */
export class AddInspectionAreasDto {
  @IsArray()
  @ArrayMinSize(1)
  // The whole layout of a large property, and nothing near a runaway payload.
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  propertyAreaIds!: string[];
}

export class MergeInspectionAreasDto {
  @IsUUID() sourceAreaId!: string;
  @IsUUID() targetAreaId!: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/** Configure a charge rule (spec §13/§14) — e.g. the unauthorized-pet amount. */
export class ChargeRuleDto {
  @IsOptional() @IsString() @MaxLength(60) code?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1_000_000) amount!: number;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional()
  @IsIn(['PER_UNIQUE_ENTITY', 'FLAT', 'PER_UNIT'])
  calculationType?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** A technician's pet observation (evidence only) during an occupied inspection. */
export class PetObservationDto {
  @IsString() @MinLength(1) @MaxLength(120) temporaryLabel!: string;
  @IsString() @MinLength(1) @MaxLength(60) species!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(500) characteristics?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @IsUUID() propertyAreaId?: string;
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) photoIds?: string[];
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) mediaIds?: string[];
  @IsOptional() @IsUUID() possibleDuplicateOfId?: string;
  /**
   * Client-supplied, so a retried submission records one sighting.
   *
   * Optional: a caller that omits it behaves exactly as before. The mobile
   * app sends one because it will be retrying these from a queue.
   */
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;
}

/** A reviewer's determination for a pet candidate (uniqueness + authorization). */
export class PetCandidateReviewDto {
  @IsIn(['PENDING_REVIEW', 'UNIQUE_PET', 'DUPLICATE', 'INSUFFICIENT_EVIDENCE'])
  reviewStatus!: string;
  @IsOptional() @IsIn(['UNKNOWN', 'AUTHORIZED', 'UNAUTHORIZED']) authorizationStatus?: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

/** An administrator-created charge (e.g. a damage charge referencing a finding). */
export class CreateChargeDto {
  @IsOptional() @IsString() @MaxLength(60) chargeCode?: string;
  @IsString() @MinLength(1) @MaxLength(300) description!: string;
  @IsOptional() @IsUUID() propertyAreaId?: string;
  @IsOptional() @IsUUID() findingId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) quantity?: number;
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  unitAmount!: number;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/** A human decision on a proposed charge (spec §14). AI never reaches this. */
export class ChargeReviewDto {
  @IsIn(['APPROVE', 'REJECT', 'ADJUST', 'WAIVE']) decision!: string;
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  approvedAmount?: number;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class FindingReviewDto {
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

export class CreateReportShareDto {
  @IsOptional() @IsEmail() @MaxLength(320) recipientEmail?: string;
  /**
   * Which document the link serves. Defaults to the inspection report, so a
   * client that predates comparison links keeps issuing what it always did.
   */
  @IsOptional() @IsIn(['INSPECTION', 'COMPARISON']) kind?: 'INSPECTION' | 'COMPARISON';
}

/**
 * How an imported report is written onto its inspection.
 *
 * Defaults to REPLACE, which is what every existing client sends by omitting
 * it. ADD is for the second report an agent issues when the first walkthrough
 * was incomplete: it writes the areas that report covers and leaves the rest of
 * the inspection alone.
 */
export class CommitInspectionImportDto {
  @IsOptional() @IsIn(['REPLACE', 'ADD']) mode?: 'REPLACE' | 'ADD';
}

export class TestMailDto {
  @IsEmail() @MaxLength(320) recipientEmail!: string;
}

/**
 * A rejection says why: a reason from the fixed list, which the AI is later
 * shown as a lesson, or a note in the reviewer's words. The note is required
 * only when no reason was chosen or the reason is OTHER, and is checked
 * whenever it is sent.
 */
export class FindingRejectDto {
  @IsOptional() @IsEnum(FindingRejectReason) reasonCode?: FindingRejectReason;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @ValidateIf(
    (dto: FindingRejectDto) =>
      dto.reason !== undefined || !dto.reasonCode || dto.reasonCode === FindingRejectReason.OTHER,
  )
  @IsString()
  @MinLength(2)
  @MaxLength(1000)
  reason?: string;
}

/**
 * The finding as the office would have written it, approved in one step.
 *
 * Every field is sent, changed or not, so the record of the correction says
 * exactly what was kept. The note is the reviewer's own, for the audit trail.
 * Bounds match what the AI itself may write, with room for a longer title.
 */
export class FindingEditDto {
  @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @IsString() @MaxLength(4000) description!: string;
  @IsEnum(Severity) severity!: Severity;
  @IsEnum(FindingType) findingType!: FindingType;
  @IsString() @MinLength(1) @MaxLength(80) category!: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

/**
 * A finding a reviewer adds: something the AI missed, at a moment of one of
 * the area's recordings. Bounded as an AI finding is.
 */
export class CreateFindingDto {
  @IsUUID() recordingId!: string;
  /** Where in the recording it shows; omitted when it shows nowhere in particular. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(60 * 60 * 3) atSeconds?: number;
  @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @IsString() @MaxLength(4000) description!: string;
  @IsEnum(Severity) severity!: Severity;
  @IsEnum(FindingType) findingType!: FindingType;
  @IsString() @MinLength(1) @MaxLength(80) category!: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class SaveAiGuidanceDto {
  // Empty is allowed: it saves a version with no rules, which is how they are
  // switched off without losing the history.
  @IsString() @MaxLength(MAX_GUIDANCE_LENGTH) text!: string;
}

/** Rules to test on the recent decided recordings: a draft, or the saved ones as they are. */
export class StartAiEvaluationDto {
  @IsString() @MaxLength(MAX_GUIDANCE_LENGTH) houseRules!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(20) size?: number;
}

export class AiScorecardQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(365) days?: number;
}

export class AdminFindingsQueryDto extends PaginationDto {
  @IsOptional()
  @IsIn(['PENDING_REVIEW', 'APPROVED', 'EDITED', 'REJECTED', 'REINSPECTION_REQUESTED'])
  reviewStatus?: string;
  // DEFECTS = chargeable review queue; SUMMARIES = informational room summaries.
  @IsOptional() @IsIn(['ALL', 'DEFECTS', 'SUMMARIES']) kind?: 'ALL' | 'DEFECTS' | 'SUMMARIES';
}

export class AssignmentDto {
  @IsUUID() technicianId!: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @IsOptional() @IsString() @MaxLength(120) idempotencyKey?: string;
}

export class UnassignDto {
  @IsString() @MinLength(2) @MaxLength(500) reason!: string;
}

/** Who did a finished visit, corrected (`AdminService.changeDoneTechnician`). */
export class DoneTechnicianDto {
  @IsUUID() technicianId!: string;
  @IsString() @MinLength(2) @MaxLength(500) reason!: string;
}

export class AssignmentListQueryDto extends PaginationDto {
  @IsOptional() @IsUUID() inspectionId?: string;
  /**
   * Which kind of visit these assignments are for.
   *
   * Strict `@IsEnum`, matching the inspection list rather than the loose
   * `@IsIn` the assignment statuses use: an unrecognised type is a mistake
   * worth a 400, not a filter that silently does nothing and returns the whole
   * list looking like a section.
   */
  @IsOptional() @IsEnum(InspectionType) inspectionType?: InspectionType;
  @IsOptional() @IsUUID() technicianId?: string;
  @IsOptional() @IsUUID() propertyId?: string;
  @IsOptional()
  @IsIn([
    'SCHEDULED',
    'IN_PROGRESS',
    'TECHNICIAN_SUBMITTED',
    'PROCESSING',
    'REVIEW_REQUIRED',
    'UNDER_REVIEW',
    'TBD',
    'FOLLOW_UP_REQUIRED',
    'COMPLETED',
    'CANCELLED',
  ])
  inspectionStatus?: string;
  @IsOptional() @IsIn(['ASSIGNED', 'REASSIGNED', 'UNASSIGNED']) assignmentStatus?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsIn(['true', 'false']) includeUnassigned?: string;
  /**
   * Include assignments that have been superseded or ended.
   *
   * Off by default, so "assignments" means the ones that are actually in force.
   * The endpoint used to return every row ever written, which is right for the
   * history panel on an inspection and wrong everywhere else — after a
   * reassignment the work list showed the previous technician alongside the
   * current one, while the mobile app showed only the current one, and the two
   * appeared not to agree.
   */
  @IsOptional() @IsIn(['true', 'false']) includeSuperseded?: string;
}

export class AuditListQueryDto extends PaginationDto {}

export class TechnicianListQueryDto extends PaginationDto {
  @IsOptional() @IsIn(['true', 'false']) active?: string;
}

export class TechnicianStatusDto {
  @IsBoolean() isActive!: boolean;
}

export class UpdateAiRoutingDto {
  @IsEnum(AiProvider) activeProvider!: AiProvider;
}

export class UpdateAiVisualReviewDto {
  @IsBoolean() enabled!: boolean;
}

export class UpdateAiProviderDto {
  @IsString() @MinLength(2) @MaxLength(120) modelId!: string;
  @IsOptional() @IsString() @MinLength(20) @MaxLength(500) apiKey?: string;
  @IsOptional() @IsBoolean() clearApiKey?: boolean;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1_000)
  @Max(2_000_000_000)
  monthlyTokenBudget?: number | null;
}

export class CreateTechnicianDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(2) @MaxLength(120) displayName!: string;
}

export class CreatePropertyAreaDto {
  @IsOptional() @IsUUID() unitId?: string;
  @IsString() @MinLength(1) @MaxLength(80) floorName!: string;
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(500) inspectionOrder!: number;
  @IsBoolean() isRequired!: boolean;
  /** Optional here, unlike `isRequired`: absent means no, which is the default. */
  @IsOptional() @IsEnum(AreaEnvironment) environment?: AreaEnvironment;
  @IsOptional() @IsEnum(AreaCategory) category?: AreaCategory;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** Upper bound on keywords per item — a guard against a pasted wall of text. */
const MAX_CHECKLIST_KEYWORDS = 25;

export class CreateAreaChecklistItemDto {
  @IsString() @MinLength(1) @MaxLength(200) label!: string;
  /**
   * Spoken words that count as covering this item.
   *
   * Lowercased and de-duplicated on write so matching never depends on how an
   * administrator happened to type them, and so the same word twice does not
   * read as two ways to satisfy the item.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHECKLIST_KEYWORDS)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  keywords?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(500) sortOrder?: number;
}

export class UpdateAreaChecklistItemDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) label?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CHECKLIST_KEYWORDS)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  keywords?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(500) sortOrder?: number;
}

export class UploadFloorPlanDto {
  @IsOptional() @IsUUID() unitId?: string;
}

export class UpdatePropertyAreaDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) floorName?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) inspectionOrder?: number;
  @IsOptional() @IsBoolean() isRequired?: boolean;
  /**
   * Whether this area holds air-conditioning equipment.
   *
   * Scheduling scope, not a condition observation: an HVAC inspection covers
   * every area where this is true, so it is the office saying where the units
   * are rather than a technician reporting what they found.
   */
  @IsOptional() @IsEnum(AreaEnvironment) environment?: AreaEnvironment;
  @IsOptional() @IsEnum(AreaCategory) category?: AreaCategory;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsDateString() expectedUpdatedAt?: string;
}

export class RejectPropertyAreaDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

/** Place or adjust an area's spatial marker (normalized 0..1). */
export class UpdateAreaMarkerDto {
  @Type(() => Number) @IsNumber() @Min(0) @Max(1) x!: number;
  @Type(() => Number) @IsNumber() @Min(0) @Max(1) y!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) pageNumber?: number;
  @IsOptional() @IsDateString() expectedUpdatedAt?: string;
}

export class ApprovePropertyAreasDto {
  @ArrayMinSize(1) @IsUUID('4', { each: true }) areaIds!: string[];
}

export class DeletePropertyAreasDto {
  @ArrayMinSize(1) @IsUUID('4', { each: true }) areaIds!: string[];
}

/**
 * Bulk inspection deletion. POST-with-body rather than DELETE, matching
 * `DeletePropertyAreasDto` above — a DELETE carrying a body is poorly supported
 * by proxies and by `fetch`.
 */
export class DeleteInspectionsDto {
  @ArrayMinSize(1) @IsUUID('4', { each: true }) inspectionIds!: string[];
}

/**
 * How one checklist item was found, recorded by a reviewer.
 *
 * Each axis is tri-state: true, false, or omitted for not assessed. Omitted is
 * not the same as false — the report prints an unassessed cell blank precisely
 * so a skipped item cannot be read as a fault.
 */
export class AdminChecklistAssessmentDto {
  /** Seconds into the area's recording, when the answer refers to a moment. */
  @IsOptional() @IsInt() @Min(0) @Max(86_400) videoTimestampSeconds?: number | null;
  @IsOptional() @IsBoolean() isClean?: boolean | null;
  @IsOptional() @IsBoolean() isUndamaged?: boolean | null;
  @IsOptional() @IsBoolean() isWorking?: boolean | null;
  @IsOptional() @IsString() @MaxLength(2000) comment?: string | null;
}

/**
 * A capability the office can grant a technician.
 *
 * The key is a slug and is fixed once created -- it is what an audit row and
 * an import both read, so a key that means one thing in June and another in
 * September makes both unreadable. Retire the skill and add a new one.
 */
export class TechnicianSkillDto {
  @IsString() @MinLength(2) @MaxLength(60) key!: string;
  @IsString() @MinLength(2) @MaxLength(80) label!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class UpdateTechnicianSkillDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) label?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class GrantTechnicianSkillDto {
  @IsUUID() skillId!: string;
  /**
   * The last day the skill counts, or omitted when it does not lapse.
   *
   * A date rather than a timestamp, to match `Inspection.scheduledAt`:
   * scheduling asks whether somebody is qualified on the day of a visit, and a
   * clock time would make that question answerable differently depending on
   * which hour of that day it was asked.
   */
  @IsOptional() @IsDateString() expiresAt?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class RevokeTechnicianSkillDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class SetSkillRequirementDto {
  @IsEnum(InspectionType) inspectionType!: InspectionType;
  @IsUUID() skillId!: string;
  @IsEnum(SkillRequirementLevel) requirement!: SkillRequirementLevel;
}

export class SkillCatalogQueryDto {
  @IsOptional() @IsIn(['true', 'false']) includeInactive?: string;
}

/**
 * How close a technician has to be for a property to count as visited.
 *
 * The numbers are bounded in `shared` rather than here, by
 * `geofenceRadiusProblem`, so the console can refuse a value before it is sent
 * and the phone reads the same rule. The decorators below only guarantee the
 * shape; the service asks shared whether the values make sense.
 */
/** A stop on a technician's day, by the timesheet's own row: its position becomes the property's. */
export class LocatePropertyFromStopDto {
  @IsString() @MinLength(1) @MaxLength(64) segmentId!: string;
}

export class SetPropertyGeofenceDto {
  @IsInt() enterRadiusMeters!: number;
  @IsInt() exitRadiusMeters!: number;

  /**
   * Where the property is, when the office says so itself: both or neither.
   *
   * Every map, the Group maker, the planner and the time on site read it ahead
   * of the geocoder's (`propertyPosition`). Not sent leaves it as it is; null
   * goes back to where the address was found.
   */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number | null;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number | null;
}
