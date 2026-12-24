import { TbpStopStatus } from '@prisma/client';
import { TBP_INSPECTION_TYPES, type TbpInspectionType } from '@texasrenters/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** A date the office chose for one of the template's groups. */
export class PlanGroupDateDto {
  @IsUUID('all') groupId!: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
}

/**
 * The office's rules for a technician-day and the visit lengths they are
 * measured with. Any left out keep the plan's current values.
 */
export class PlanRoutingSettingsDto {
  /** Minutes an occupied inspection counts for in a day: twenty is the office's rule. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240) occupiedVisitMinutes?: number;
  /** Minutes an HVAC inspection counts for in a day: twenty is the office's rule. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240) hvacVisitMinutes?: number;
  /** Time spent inspecting in one technician-day: six hours is the office's rule. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(720) maxOnSiteMinutes?: number;
  /**
   * How far, by an estimated drive, a zone may be from the nearest crew member's
   * home for the crew to work it: ninety minutes. Not a limit on a day's driving,
   * which is kept short and never capped.
   */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(480) maxDriveMinutes?: number;
  /** The visits the planner groups into a day: nine is the office's rule (2026-09-19). */
  /**
   * Zones to leave out of this build entirely, by number.
   *
   * The office works zones 1 to 4 and leaves 5 to be arranged by hand. Left in,
   * its 34 visits take four days of the quarter and pull a technician across
   * the county for them; left out, they are held back and said so rather than
   * quietly dropped.
   *
   * Strings because a zone is a string everywhere else here -- `zoneNumberOf`
   * reduces "Zone 3" and "3" to the same thing, and this is compared after it.
   */
  @IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(8, { each: true })
  excludedZones?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) minStopsPerDay?: number;
  /** The most a day may hold, with the visits the office adds by hand: twelve is the office's rule. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) maxStopsPerDay?: number;
  /**
   * The longest drive between two of a day's properties, in minutes: twenty is
   * the office's rule (2026-09-19). The drive from home is not held to it.
   */
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(120) maxLegMinutes?: number;

  /**
   * Group the visits that are already booked again, rather than leaving them
   * where they are.
   *
   * Off unless asked for. A booked visit is an inspection and usually a Jobber
   * visit on a technician's calendar, so routing normally measures those days
   * rather than rebuilding them. This is the office saying the whole quarter
   * should be grouped again -- their Q4 came out at 6.5 visits a day over 55
   * days where the same visits pack into 33 days of twelve.
   *
   * Work that is done, being reviewed or cancelled never moves, nor does a day
   * a coordinator set by hand.
   *
   * Read only by `POST quarters/:planId/route`. `POST quarters` accepts it and
   * ignores it -- see `PlanningController.generate`.
   */
  @IsOptional() @IsBoolean() movePublishedVisits?: boolean;

  /**
   * Days the office is closed besides weekends and US federal holidays, as
   * `YYYY-MM-DD`. Those are always left out; this is for any other day.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { each: true })
  holidays?: string[];

  /**
   * The plan's first day, `YYYY-MM-DD`: any from the quarter before it to the
   * quarter's last (`planStartRange`; the office, 2026-12-19: "a full control
   * to the date"). Fifteen days either side of the quarter's first until then.
   */
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) startsOn?: string;

  /**
   * Who to send out on the plan's days (the office, 2026-09-19: "before
   * generating ... it should ask for the technicians"). Left out: the plan's
   * crew as it was, or the benefit-package crew on the planning profiles.
   *
   * Empty only with `jobberUnassigned` (the office, 2026-09-29): a quarter sent
   * out to nobody has nobody to choose, and its days are then sized for the
   * benefit-package crew. `routingSettings` refuses it otherwise.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  technicianIds?: string[];

  /**
   * Send this plan's visits to Jobber with nobody on them, so they arrive in
   * Jobber's Unassigned list for the office to hand out there.
   *
   * Left out: whatever the plan already says, so a rebuild that does not mention
   * it keeps the coordinator's last answer.
   */
  @IsOptional() @IsBoolean() jobberUnassigned?: boolean;

  /**
   * Lay the days out from one of the office's group templates (2026-09-30), or
   * null for the planner's own grouping. Left out: whatever the plan already
   * says, so a rebuild that does not mention it groups the same way.
   */
  @IsOptional() @IsUUID('all') groupTemplateId?: string | null;

  /**
   * Visit on Mondays too, rather than keep each Monday from the plan's second
   * week free for rescheduled visits (the office, 2026-10-15). Left out:
   * whatever the plan already says.
   */
  @IsOptional() @IsBoolean() useMondays?: boolean;

  /**
   * The dates chosen for the template's groups (the office, 2026-12-24); the
   * rest go in number order. Every one there is, so an empty list clears them.
   * Left out: whatever the plan already says.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PlanGroupDateDto)
  groupDates?: PlanGroupDateDto[];
}

export class PlanQuarterDto extends PlanRoutingSettingsDto {
  @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(4) quarter!: number;
  /**
   * The first day this build may give a visit, `YYYY-MM-DD`; never before
   * today. For a quarter already under way (the office, 2026-10-15: regroup
   * "starting next week"): the days before it keep what they hold. Not kept on
   * the plan -- it is about this build, and the next starts from its own day.
   */
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) firstDay?: string;
}

export class PlanStopListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  // A quarter is a few hundred stops and the review page shows them as one
  // list, so the ceiling is high enough to hold a whole plan in one request.
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize = 100;
  @IsOptional() @IsEnum(TbpStopStatus) status?: TbpStopStatus;
}

export class PlanStopTypeDto {
  @IsIn(TBP_INSPECTION_TYPES) inspectionType!: TbpInspectionType;
}

/** A coordinator's change to one visit in a draft. Anything left out stays as it is. */
export class PlanStopEditDto {
  /** The visit's day, `YYYY-MM-DD`, inside the plan's quarter. */
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) scheduledOn?: string;
  @IsOptional() @IsUUID('all') assignedTechnicianId?: string;
  /** One of the property's units, for a building of several. */
  @IsOptional() @IsUUID('all') propertywareUnitId?: string;
  /** Sent to Jobber as written, and keeps "Tenant Benefit Package". */
  @IsOptional() @IsString() @MaxLength(300) visitTitle?: string;
  /** Sent to Jobber as written, and names the inspection the visit is. */
  @IsOptional() @IsString() @MaxLength(4000) visitDetails?: string;
  /** Minutes on site, at most the plan's day on site. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(720) onSiteMinutes?: number;
  @IsOptional() @IsIn(TBP_INSPECTION_TYPES) inspectionType?: TbpInspectionType;
}

/**
 * Which of a quarter's visits to take off their days, or to unpublish: every one
 * from a day on, or the ones named. One of the two.
 */
export class PlanUnscheduleDto {
  /** `YYYY-MM-DD`: every visit on this day or later, from today on. */
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  /** These visits, whatever their day: a quarter is a few hundred. */
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) stopIds?: string[];
}

/** What unscheduling, or unpublishing, from a day on would do, before anybody confirms it. */
export class PlanUnschedulePreviewQueryDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) from!: string;
}

/** The day a plan is to start on, its days moved as they are (`PlanStartService`). */
export class PlanStartDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) startsOn!: string;
  /** Visit on Mondays too. Left out: whatever the plan already says. */
  @IsOptional() @IsBoolean() useMondays?: boolean;
}

/** What starting on a day would do. With no day: the plan's own first, or the next one still to come. */
export class PlanStartPreviewQueryDto {
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) startsOn?: string;
  // A query string has no booleans: only these two words are one, and anything else is refused.
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  useMondays?: boolean;
}

/** A visit clicked on the Days map, to join the day picked in the list. */
export class PlanDayVisitDto {
  @IsUUID('all') stopId!: string;
}

/**
 * The visits of a crowded day the office confirmed moving to its Monday. The
 * day and the Monday are worked out again on the server; these only choose.
 */
export class LateMoveOutMoveDto {
  /** The technician-day the move-out landed on, `YYYY-MM-DD`. */
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @IsUUID('all') technicianId!: string;
  @IsArray()
  @ArrayMaxSize(12)
  @IsUUID('all', { each: true })
  inspectionIds!: string[];
}

/** One row of the office's sheet: the property and the services line written for it. */
export class OfficeDetailsRowDto {
  @IsString() @MaxLength(200) address!: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string | null;
  @IsOptional() @IsString() @MaxLength(20) postalCode?: string | null;
  @IsString() @MaxLength(2000) details!: string;
}

export class OfficeDetailsImportDto {
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => OfficeDetailsRowDto)
  rows!: OfficeDetailsRowDto[];
}
