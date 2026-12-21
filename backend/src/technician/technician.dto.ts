import { AreaCategory, AreaEnvironment, PhotoCaptureType } from '@prisma/client';
import {
  FILTER_SIZE_WITH_WORDS_PATTERN,
  MAX_BOOKED_FILTERS,
  MAX_LOCATION_BATCH,
  MAX_RESCHEDULE_REASON,
  MAX_SERVICE_REASON,
  MAX_VISIT_NOTE,
} from '@texasrenters/shared';
import { Transform, Type } from 'class-transformer';
import { JOB_DAY_PATTERN } from './technician-job-list';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  ValidateNested,
  IsEnum,
  IsBoolean,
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
} from 'class-validator';

/**
 * Upper bound on frames one recording may ask the server to cut.
 *
 * Declared here rather than beside its helper: decorators evaluate when the
 * class is defined, so a const declared lower in the file is still in its
 * temporal dead zone by the time `@ArrayMaxSize` reads it.
 */
const MAX_FRAME_MARKERS = 60;

/**
 * Statuses a technician may filter their own list by.
 *
 * CANCELLED is deliberately absent. The list is scoped to `visibleStatuses`
 * (`not: CANCELLED`), and accepting it here would let a client ask for work the
 * unfiltered list refuses to show — turning a filter into a way around the
 * visibility rule.
 *
 * The rest of the enum is present because the handset groups statuses: its
 * "Submitted" chip covers everything handed to the office, which is
 * TECHNICIAN_SUBMITTED, PROCESSING, REVIEW_REQUIRED, UNDER_REVIEW, TBD,
 * FOLLOW_UP_REQUIRED and COMPLETED. The previous list held five of those and
 * could not express TECHNICIAN_SUBMITTED at all, so that chip had no
 * server-side filter available and fell back to slicing 25 records on-device.
 *
 * Declared above the class for the same temporal-dead-zone reason as
 * MAX_FRAME_MARKERS.
 */
export const TECHNICIAN_FILTERABLE_STATUSES = [
  'SCHEDULED',
  'IN_PROGRESS',
  'TECHNICIAN_SUBMITTED',
  'PROCESSING',
  'REVIEW_REQUIRED',
  'UNDER_REVIEW',
  'TBD',
  'FOLLOW_UP_REQUIRED',
  'COMPLETED',
] as const;

export class TechnicianCreateAreaDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;
  @IsEnum(AreaEnvironment) environment!: AreaEnvironment;
  @IsOptional() @IsEnum(AreaCategory) category?: AreaCategory;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) floorName?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/**
 * Corrections to an area the technician added.
 *
 * Every field optional: this is a correction, and sending only the name should
 * not blank the rest. `isRequired` and `inspectionOrder` are deliberately
 * absent — those are scheduling decisions the office makes, not observations
 * from the field.
 */
export class TechnicianUpdateAreaDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;
  @IsOptional() @IsEnum(AreaEnvironment) environment?: AreaEnvironment;
  // Nullable so a category can be cleared, not only changed.
  @IsOptional() @IsEnum(AreaCategory) category?: AreaCategory | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class TechnicianInspectionListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  /**
   * One status, or several as a comma-separated list.
   *
   * Plural because the handset's chips are groups, not statuses — "Submitted"
   * is seven of them. Sending the set lets the server do the filtering, so a
   * chip sees every matching record instead of whichever ones happened to land
   * in the first page.
   *
   * Express also hands back an array for a repeated `?status=A&status=B`, so
   * both spellings are normalised to the same thing rather than one of them
   * silently validating as a string and matching nothing.
   */
  @IsOptional()
  @Transform(({ value }) => {
    const raw: unknown[] = Array.isArray(value) ? value : [value];
    return raw
      .flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : [entry]))
      .map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
      .filter((entry) => entry !== '');
  })
  @IsArray()
  @ArrayMaxSize(TECHNICIAN_FILTERABLE_STATUSES.length)
  @IsIn(TECHNICIAN_FILTERABLE_STATUSES, { each: true })
  status?: string[];
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  search?: string;

  /**
   * Only what is scheduled for today, in Texas.
   *
   * Asked for by a technician using the app in the field: an outstanding
   * inspection from weeks ago sorts above today's round, because the list is
   * ordered by schedule and the oldest comes first. A flag rather than a date
   * range because the server owns what "today" means -- a handset set to
   * another zone would otherwise ask for the wrong day and be given it.
   */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  dueToday?: boolean;

  /**
   * One Texas day, `YYYY-MM-DD` -- the day the Jobs list's calendar is on.
   *
   * A date, where `dueToday` is a flag, because the technician picks it: the
   * day strip and the calendar name the day outright. Strict ISO, so a day that
   * does not exist ("2026-02-31") is a 400 rather than an Invalid Date.
   */
  @IsOptional()
  @Matches(JOB_DAY_PATTERN)
  @IsISO8601({ strict: true })
  scheduledOn?: string;

  /** Everything scheduled before this day: the jobs still open from earlier days. */
  @IsOptional()
  @Matches(JOB_DAY_PATTERN)
  @IsISO8601({ strict: true })
  scheduledBefore?: string;

  /** `recent` for History, newest first; the round's order otherwise. */
  @IsOptional()
  @IsIn(['schedule', 'recent'])
  order?: 'schedule' | 'recent';
}

/** The day strip's dots: how many jobs each day holds, for a range of days. */
export class TechnicianJobDaysQueryDto {
  @Matches(JOB_DAY_PATTERN)
  @IsISO8601({ strict: true })
  from!: string;

  @Matches(JOB_DAY_PATTERN)
  @IsISO8601({ strict: true })
  to!: string;

  /** The same status set the list is showing, so a dot never promises a row that is not there. */
  @IsOptional()
  @Transform(({ value }) => {
    const raw: unknown[] = Array.isArray(value) ? value : [value];
    return raw
      .flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : [entry]))
      .map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
      .filter((entry) => entry !== '');
  })
  @IsArray()
  @ArrayMaxSize(TECHNICIAN_FILTERABLE_STATUSES.length)
  @IsIn(TECHNICIAN_FILTERABLE_STATUSES, { each: true })
  status?: string[];
}

export class TechnicianFindingsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 25;
  @IsOptional()
  @IsIn(['PENDING_REVIEW', 'APPROVED', 'EDITED', 'REJECTED', 'REINSPECTION_REQUESTED'])
  reviewStatus?: string;
  @IsOptional() @IsIn(['ALL', 'DEFECTS', 'SUMMARIES']) kind?: 'ALL' | 'DEFECTS' | 'SUMMARIES';
}

/**
 * Why an area was skipped, when the technician has something to say.
 *
 * The reason used to be mandatory, and skipping meant typing a sentence into a
 * multiline box mid-walkthrough. Field feedback, 2026-09-09: an occupied
 * inspection is walked in about fifteen minutes, and the commonest skip — a
 * bedroom the tenant has locked, a room being used — is fully described by the
 * fact that it was skipped at all.
 *
 * What that box mostly produced was not an audit trail but a toll. A required
 * free-text field that a technician has to clear to move on is answered with
 * whatever clears it, and "n/a" typed forty times a week tells an administrator
 * strictly less than an empty column, because an empty column at least does not
 * look like an answer.
 *
 * Still recorded when given, and still capped. The skip itself remains the
 * durable fact: `completionStatus: SKIPPED` with a `completedAt`, which is what
 * the report and the review screen read.
 */
export class TechnicianReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class TechnicianMediaUploadDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,128}$/)
  idempotencyKey!: string;

  @Type(() => Number) @IsInt() @Min(1) @Max(7200) durationSeconds!: number;

  @IsOptional() @IsString() @MaxLength(60) captureGuidelineVersion?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) captureSessionId?: string;
  @IsOptional() @IsString() @MaxLength(60) capturePolicyVersion?: string;
  @IsOptional()
  @IsIn([
    'COMPLETE',
    'LIKELY_COMPLETE',
    'INCOMPLETE',
    'SENSOR_UNAVAILABLE',
    'LOW_CONFIDENCE',
    'MANUALLY_CONFIRMED',
  ])
  coverageStatus?: string;
  @IsOptional() @IsIn(['HIGH', 'MEDIUM', 'LOW', 'UNAVAILABLE']) sensorConfidence?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(720) clockwiseRotationDegrees?: number;
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(720)
  counterClockwiseRotationDegrees?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(360) startHeadingDegrees?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(360) endHeadingDegrees?: number;
  @IsOptional()
  @Transform(({ value }) => parseMultipartBoolean(value))
  @IsBoolean()
  returnedToStart?: boolean;
  @IsOptional()
  @Transform(({ value }) => parseMultipartBoolean(value))
  @IsBoolean()
  sensorSupported?: boolean;
  @IsOptional()
  @Transform(({ value }) => parseMultipartBoolean(value))
  @IsBoolean()
  manualConfirmation?: boolean;
  @IsOptional()
  @Transform(({ value }) => parseMultipartBoolean(value))
  @IsBoolean()
  evidenceComplete?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(500) snapshotCount?: number;
  /**
   * Video offsets, in milliseconds, where the technician asked for a still.
   *
   * Bounded at both ends: a client cannot make the server run unbounded ffmpeg
   * passes, and a marker past the recording length simply yields no frame.
   */
  @IsOptional()
  @Transform(({ value }) => parseFrameMarkers(value))
  @IsArray()
  @ArrayMaxSize(MAX_FRAME_MARKERS)
  @IsInt({ each: true })
  @Min(0, { each: true })
  frameMarkersMs?: number[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(500) findingMarkerCount?: number;
}

const ADDITIONAL_VIDEO_CATEGORIES = [
  'ADDITIONAL_DAMAGE',
  'APPLIANCE_TEST',
  'PLUMBING',
  'ELECTRICAL',
  'PEST',
  'PET_EVIDENCE',
  'SAFETY',
  'EXTERIOR',
  'FOLLOW_UP',
  'REINSPECTION',
  'OTHER',
];

export class TechnicianAdditionalVideoDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) idempotencyKey!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(7200) durationSeconds!: number;
  @IsString() @MinLength(1) @MaxLength(120) label!: string;
  @IsOptional() @IsIn(ADDITIONAL_VIDEO_CATEGORIES) category?: string;
  @IsOptional() @IsUUID() relatedFindingId?: string;
  @IsOptional() @IsString() @MaxLength(60) captureGuidelineVersion?: string;
}

export class TechnicianPhotoUploadDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) idempotencyKey!: string;
  @IsEnum(PhotoCaptureType) captureType!: PhotoCaptureType;
  @IsOptional() @IsUUID() findingId?: string;
  /**
   * The checklist item this photograph evidences.
   *
   * Optional because plenty of shots document the room generally rather than
   * one item — forcing a choice would push technicians into filing overview
   * photographs under an arbitrary row. Validated server-side against the
   * area's own checklist, so a photo can never be filed under an item that
   * belongs to a different room.
   */
  @IsOptional() @IsUUID() checklistItemId?: string;
  @IsOptional() @IsString() @MaxLength(120) label?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sequenceNumber?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20000) width?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20000) height?: number;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/) recordingSessionId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(7_200_000) videoTimestampMs?: number;
  /**
   * Where the photograph came from.
   *
   * `GALLERY_IMPORT` is one the technician picked out of the phone's library
   * rather than taking on the walk (2026-09-22). It carries no capture time --
   * the app sends one only for a shot timed at the shutter -- so it is stamped
   * with the server's receipt, and the source is what says why.
   */
  @IsOptional()
  @IsIn([
    'NATIVE_STILL_DURING_VIDEO',
    'VIDEO_FRAME_EXTRACTION',
    'SEPARATE_PHOTO_CAPTURE',
    'GALLERY_IMPORT',
  ])
  captureSource?: string;
  /**
   * When the shutter was pressed, by the phone's clock.
   *
   * Optional so builds from before it keep uploading; their photographs are
   * stamped with the server's receipt, labelled as such.
   */
  @IsOptional() @IsISO8601({ strict: true }) capturedAt?: string;
  /** The phone's zone at capture ("America/Chicago"). */
  @IsOptional() @IsString() @MaxLength(64) @Matches(/^[A-Za-z0-9_+\-/]+$/) captureTimeZone?: string;
  /** The phone's offset from UTC at capture, in minutes. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(-840) @Max(840) captureUtcOffsetMinutes?: number;
}

/**
 * Parses the comma-separated marker list sent as a multipart field.
 *
 * Multipart values are always strings, so the array arrives as "1200,4500".
 * Anything unparseable is dropped rather than rejected: a bad marker must not
 * fail an upload that carries the actual room video.
 */
function parseFrameMarkers(value: unknown) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return value;
  const parsed = value
    .split(',')
    .map((entry) => Number.parseInt(entry.trim(), 10))
    .filter((entry) => Number.isInteger(entry) && entry >= 0);
  return [...new Set(parsed)].sort((left, right) => left - right).slice(0, MAX_FRAME_MARKERS);
}

function parseMultipartBoolean(value: unknown) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
}

/**
 * One checklist item's assessment, as the printed report scores it.
 *
 * **Replace semantics.** The route is a PUT and this payload is the complete
 * assessment for that item: an omitted axis is stored as unassessed, not left
 * at its previous value. That keeps the stored row and the submitted form the
 * same thing, so a technician who clears a checkbox sees it cleared.
 *
 * Each axis is a nullable tri-state — true, false, or unassessed. The office's
 * existing reports leave rows blank, and "not assessed" is a different claim
 * from "No"; coercing the two would invent a defect nobody observed.
 */
export class ChecklistAssessmentDto {
  /**
   * Seconds into the area's recording when this was answered.
   *
   * Bounded rather than merely non-negative: a client sending a millisecond
   * value by mistake would otherwise store a timestamp days into a recording
   * that is minutes long, and the reviewer's seek would land nowhere.
   */
  @IsOptional() @IsInt() @Min(0) @Max(86_400) videoTimestampSeconds?: number | null;
  @IsOptional() @IsBoolean() isClean?: boolean | null;
  @IsOptional() @IsBoolean() isUndamaged?: boolean | null;
  @IsOptional() @IsBoolean() isWorking?: boolean | null;
  @IsOptional() @IsString() @MaxLength(2000) comment?: string | null;
  /**
   * A measurement, for a READING item.
   *
   * Bounded because these are temperatures and pressures, not arbitrary
   * numbers, and the column is DECIMAL(10,2). Negative is allowed on purpose:
   * an outdoor temperature can be below zero, and a technician recording it
   * should not have to argue with the form.
   */
  @IsOptional() @IsNumber() @Min(-1_000) @Max(100_000) numericValue?: number | null;
  /** Free text for a TEXT item, or the chosen option for a CHOICE one. */
  @IsOptional() @IsString() @MaxLength(500) textValue?: string | null;
}

export class TechnicianNoteDto {
  @IsString() @MaxLength(2000) note!: string;
}

export class MobilePushDeviceDto {
  @IsString()
  @Matches(/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/)
  expoPushToken!: string;

  @IsIn(['ios', 'android'])
  platform!: 'ios' | 'android';
}

export class RemoveMobilePushDeviceDto {
  @IsString()
  @Matches(/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/)
  expoPushToken!: string;
}

/**
 * One position report from a handset.
 *
 * The bounds here are the shape of a coordinate, not the judgement about
 * whether it is worth storing — that lives in `rejectLocationFix`, which the
 * device applies before queueing so it never spends signal on a fix the server
 * will refuse. This layer only makes sure the numbers are numbers.
 */
/**
 * A press on a work order's visit clock (2026-12-21). The time is the server's;
 * the place is the phone's last fix when it has one, and is left out otherwise.
 */
export class TechnicianVisitClockDto {
  @IsIn(['START', 'PAUSE', 'RESUME', 'COMPLETE']) kind!: 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE';
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) accuracyMeters?: number;
}

export class TechnicianLocationFixDto {
  /**
   * The handset's id for this fix. Bounded, because it is used as a uniqueness
   * key and an unbounded string from a device is an unbounded index entry.
   */
  @IsOptional() @IsString() @MaxLength(64) deviceFixId?: string;
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
  /** The handset's clock at the moment of the fix, not when it was sent. */
  @IsISO8601() recordedAt!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) accuracyMeters?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) batteryPercent?: number;
  /**
   * Course over ground, 0-360 clockwise from true north.
   *
   * 360 is accepted as well as 0 because devices report both for north, and
   * refusing one of them would drop the heading on a fix that is otherwise
   * perfectly good.
   */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(360) headingDegrees?: number;
  /**
   * Ground speed in metres per second. Not an integer: walking pace is under
   * 1.5 m/s, and rounding it would quantise the whole useful range to nothing.
   */
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1000) speedMetersPerSecond?: number;
}

/**
 * A batch of fixes, which is how they always arrive.
 *
 * A handset out of signal for an hour has a great deal to say at once, and
 * asking it to send them one at a time is how a queue never drains. Bounded so
 * one request cannot ask for an unbounded write.
 */
export class TechnicianLocationBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LOCATION_BATCH)
  @ValidateNested({ each: true })
  @Type(() => TechnicianLocationFixDto)
  fixes!: TechnicianLocationFixDto[];
}

const TRACKING_PERMISSIONS = ['GRANTED', 'DENIED', 'UNDETERMINED', 'UNKNOWN'] as const;

/**
 * How the phone is recording location, in its own words. See
 * `TechnicianTrackingStatus` in shared for what each field means.
 *
 * Every string is bounded and every enum closed: this is shown to the office
 * as written, and a phone is not a trusted source of free text.
 */
export class TechnicianLocationStatusDto {
  @IsIn(['BACKGROUND', 'FOREGROUND_ONLY', 'OFF'])
  recording!: 'BACKGROUND' | 'FOREGROUND_ONLY' | 'OFF';

  @IsOptional()
  @IsIn(['PAUSED', 'FOREGROUND_DENIED', 'UNAVAILABLE', 'UNSUPPORTED', 'OFF_HOURS'])
  stoppedBecause?: 'PAUSED' | 'FOREGROUND_DENIED' | 'UNAVAILABLE' | 'UNSUPPORTED' | 'OFF_HOURS' | null;

  @IsIn(TRACKING_PERMISSIONS)
  foregroundPermission!: (typeof TRACKING_PERMISSIONS)[number];

  @IsIn(TRACKING_PERMISSIONS)
  backgroundPermission!: (typeof TRACKING_PERMISSIONS)[number];

  @IsOptional() @IsBoolean() servicesEnabled?: boolean | null;

  @IsIn(['ios', 'android', 'other']) platform!: 'ios' | 'android' | 'other';

  @IsOptional() @IsString() @MaxLength(40) appVersion?: string | null;

  @IsOptional() @IsString() @MaxLength(64) updateId?: string | null;

  @IsOptional() @IsString() @MaxLength(20) appState?: string | null;

  @IsOptional() @IsISO8601() lastFixAt?: string | null;

  @Type(() => Number) @IsInt() @Min(0) @Max(100_000) queuedFixes!: number;
}

/**
 * A technician's home, as they would write it on an envelope.
 *
 * One line rather than street, city and postcode fields: a technician types
 * this once on a phone, and Google resolves free text as well as structured
 * input. Bounded because it is geocoded, and an unbounded string sent to a paid
 * API is an unbounded bill.
 */
export class TechnicianHomeDto {
  @IsString() @MaxLength(200) address!: string;
}

/** One booked service, as the technician reports it at submission. */
export class TechnicianServiceOutcomeDto {
  @IsBoolean() done!: boolean;
  /** Why it was not done. The service requires one whenever `done` is false. */
  @IsOptional() @IsString() @MaxLength(MAX_SERVICE_REASON) reason?: string | null;
  /** The office should book this service again. */
  @IsOptional() @IsBoolean() reschedule?: boolean;
  /**
   * An optional photograph of the service, as the handset keyed it. Resolved to
   * `photoId` once its upload lands, like a filter register's.
   */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/u) photoKey?: string | null;
  @IsOptional() @IsUUID() photoId?: string | null;
}

export class TechnicianServiceOutcomesDto {
  @IsOptional() @ValidateNested() @Type(() => TechnicianServiceOutcomeDto)
  filterChange?: TechnicianServiceOutcomeDto;
  @IsOptional() @ValidateNested() @Type(() => TechnicianServiceOutcomeDto)
  pestControl?: TechnicianServiceOutcomeDto;
  @IsOptional() @ValidateNested() @Type(() => TechnicianServiceOutcomeDto)
  fleaTreatment?: TechnicianServiceOutcomeDto;
}

/**
 * One filter register, as the technician answers for it during the job.
 *
 * A photograph of each register, showing the size printed on the filter (the
 * office, 2026-09-18). `photoId` is a photograph already uploaded into the
 * job's AC filters area, so this carries a reference and never an image.
 */
export class TechnicianFilterOutcomeDto {
  /**
   * The listed size, or the one a technician found on site -- which may carry
   * words with it: "20x25x4 AprilAire" (Moses, 2026-10-16).
   */
  @IsString() @Matches(FILTER_SIZE_WITH_WORDS_PATTERN) size!: string;
  @IsOptional() @IsString() @MaxLength(120) location?: string | null;
  @IsInt() @Min(1) @Max(MAX_BOOKED_FILTERS) slot!: number;
  @IsBoolean() changed!: boolean;
  /** Why it was not changed. The service requires one whenever `changed` is false. */
  @IsOptional() @IsString() @MaxLength(MAX_SERVICE_REASON) reason?: string | null;
  @IsOptional() @IsUUID() photoId?: string | null;
  /**
   * The key the handset gave the photograph, which is the idempotency key its
   * upload carries. Sent while the image itself is still in the upload queue,
   * and resolved to `photoId` here once it has arrived.
   */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/u) photoKey?: string | null;
  /** Listed by the visit's Details, rather than found on site. */
  @IsOptional() @IsBoolean() booked?: boolean;
  /**
   * How the filter was found, on an HVAC job: the questions its inspection's
   * Filters section asked, scored here now (Moses, 2026-10-01).
   */
  @IsOptional() @IsBoolean() isClean?: boolean | null;
  @IsOptional() @IsBoolean() isUndamaged?: boolean | null;
  @IsOptional() @IsBoolean() isWorking?: boolean | null;
  @IsOptional() @IsString() @MaxLength(MAX_SERVICE_REASON) comment?: string | null;
  /** A listed filter that is not at the property. */
  @IsOptional() @IsBoolean() removed?: boolean;
  /** The size actually there, when it is not the one listed, with any words that go with it. */
  @IsOptional() @IsString() @Matches(FILTER_SIZE_WITH_WORDS_PATTERN) actualSize?: string | null;
}

/** `VisitServicesReport` in shared, as it arrives. */
export class TechnicianServicesReportDto {
  @ValidateNested() @Type(() => TechnicianServiceOutcomesDto) services!: TechnicianServiceOutcomesDto;
  /**
   * Each filter register answered for. Optional, because a phone built before
   * the office asked for a photograph of each still submits the old shape.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_BOOKED_FILTERS)
  @ValidateNested({ each: true })
  @Type(() => TechnicianFilterOutcomeDto)
  filters?: TechnicianFilterOutcomeDto[];
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(FILTER_SIZE_WITH_WORDS_PATTERN, { each: true })
  filtersInstalled!: string[];
  @IsOptional() @IsString() @MaxLength(MAX_VISIT_NOTE) notes?: string | null;
}

/**
 * The checklist as it stands, saved while the job is still being walked.
 *
 * The whole report used to be written once, at submission. Asked at the start
 * of the job instead (the office, 2026-09-18), a phone that dies at noon would
 * lose a morning of ticks — so each answer is saved as it is made, and this is
 * the same shape as the submission's, checked for shape and not for
 * completeness. What still has to be answered is decided at submission.
 */
export class TechnicianSaveServicesDto {
  @ValidateNested() @Type(() => TechnicianServicesReportDto)
  servicesReport!: TechnicianServicesReportDto;
}

/**
 * Nobody let the technician in, so the whole job has to be booked again.
 *
 * The office's decision (2026-09-18): a refused entry is not a task-by-task
 * answer but the end of the visit. The reason is required — it is what the
 * office reads in Jobber before rebooking.
 */
export class TechnicianCouldNotAccessDto {
  @IsString() @MinLength(3) @MaxLength(MAX_SERVICE_REASON) reason!: string;
}

/**
 * A job not yet started, asked onto another day (2026-10-21). A request to the
 * office, which picks the day: nothing moves until it does.
 */
export class TechnicianRescheduleRequestDto {
  @IsString() @MinLength(3) @MaxLength(MAX_RESCHEDULE_REASON) reason!: string;
  /** The day the technician suggests, `YYYY-MM-DD` in Texas. Only a suggestion. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) preferredOn?: string;
  /** The phone's key for this request, so a retried send makes no second one. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,128}$/u) clientRequestId?: string;
}

/**
 * The photographs a changed area's new evidence replaces (the office,
 * 2026-09-30): the area's photographs as they stood when Change Evidence was
 * pressed, by the key the handset gave each and by the id the server did.
 */
export class TechnicianReplaceEvidenceDto {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(128, { each: true })
  photoKeys?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true })
  photoIds?: string[];
}

/**
 * Starting a job: when Start job was pressed, by the phone's clock.
 *
 * Empty from a phone built before it was sent, and then the server's own time
 * is the start, as it always was. See `jobStartTime` for how far it is trusted.
 */
export class TechnicianStartInspectionDto {
  @IsOptional() @IsISO8601({ strict: true }) startedAt?: string;
}

/**
 * Submitting an inspection.
 *
 * Empty for every app built before the services report, and it stays valid
 * that way: a phone that has not taken the update must still be able to submit.
 */
export class TechnicianCompleteInspectionDto {
  @IsOptional() @ValidateNested() @Type(() => TechnicianServicesReportDto)
  servicesReport?: TechnicianServicesReportDto;

  /**
   * The report's closing block, as the technician writes it before submitting.
   *
   * The office's HVAC report ends on these three, filled in by whoever did the
   * visit (the office, 2026-09-16); the office can still change them in the
   * console before it signs the report off. Omitted leaves what is there, the
   * same limits as the console's own form.
   */
  @IsOptional() @IsString() @MaxLength(1000) nextInspectionAlert?: string;
  @IsOptional() @IsString() @MaxLength(4000) maintenanceComments?: string;
  @IsOptional() @IsString() @MaxLength(4000) generalComments?: string;

  /**
   * The room videos the phone is still sending as End job is pressed
   * (2026-11-14): the upload key of each (`idempotencyKey` when its upload was
   * opened). A room whose video is among them counts as done, and the
   * inspection waits for them before it goes to review. Sent only when there
   * are some, so a server without it is not given a field it would refuse.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(200, { each: true })
  videosStillSending?: string[];
}
