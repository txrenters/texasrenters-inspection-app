import {
  answerWithChoices,
  bookedFilters,
  asksLockboxQuestions,
  BTM_LOCKBOX_SECTION,
  isBtmLockboxArea,
  unansweredLockboxQuestions,
  lockboxUnansweredMessage,
  checklistKindFor,
  hvacSectionOf,
  hvacUnansweredItems,
  hvacUnansweredMessage,
  checklistTemplateFor,
  choicesInAnswer,
  filterKey,
  installedFilters,
  inspectionComparesToBaseline,
  inspectionEstablishesBaseline,
  STANDARD_LAYOUT_SOURCE,
  inspectionRequiresAreaRecording,
  inspectionRequiresEveryArea,
  keywordsFromLabel,
  NON_ROOM_SOURCES,
  normalizeFilterSize,
  inspectionAssessesFilters,
  jobServices,
  parseVisitDetails,
  REPORTABLE_VISIT_SERVICES,
  reportableServices,
  servicesReportProblems,
  SERVICE_PHOTO_AREA,
  SERVICE_PHOTO_AREA_NAMES,
  servicesNotDoneReason,
  servicesToReschedule,
  technicianJobNotes,
  type BookedFilter,
  type ReportableVisitService,
  type VisitFilterOutcome,
  type VisitServicesReport,
  inspectionIsWorkOrder,
} from '@texasrenters/shared';
import {
  checklistItemsAreOrganizationWide,
  checklistKindWhere,
  checklistSectionWhere,
} from '../common/checklist-kind';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AreaCategory,
  AreaChecklistItemKind,
  AreaEnvironment,
  EvidenceRequestStatus,
  FloorPlanStatus,
  InspectionAreaCompletionStatus,
  InspectionStatus,
  InspectionType,
  JobberOutboundKind,
  MediaProcessingStatus,
  MediaUploadStatus,
  Prisma,
  PropertyAreaStatus,
  RescheduleRequestKind,
  VideoRecordingType,
} from '@prisma/client';
import type { FindingReviewStatus } from '@prisma/client';
import { WorkOrderImportStatus } from '@prisma/client';

import { workOrderDescription } from '../work-orders/work-order-standing';
import { visitPauses } from './visit-clock';

import type { AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { businessDate, businessDayBounds } from '../common/business-day';
import {
  openRescheduleRequest,
  queueRescheduleNote,
  withdrawRescheduleRequests,
} from '../common/reschedule-requests';
import { captureTimeForUpload, sha256OfFile } from '../common/photo-capture-time';
import { DONE_INSPECTION_STATUSES } from '../common/inspection-done';
import { inspectedAreas, inspectedAreaWhere } from '../common/inspected-areas';
import {
  btmLockboxPropertyArea,
  ensureBtmLockboxChecklist,
  includesLockboxArea,
  lockBtmLockboxArea,
} from '../common/btm-lockbox-area';
import { findOrCreateFloorlessArea } from '../common/floorless-area';
import { jobStartTime } from './job-start-time';
import { PrismaService } from '../common/prisma.service';
import { TimeTrackingService } from '../time-tracking/time-tracking.service';
import { CloudflareStreamService } from '../media/cloudflare-stream.service';
import { enqueueJobberCompletion } from '../integrations/jobber/jobber.outbound';
import { visitAccess } from '../admin/property-details-view';
import { BUILDING_POSITION_SELECT, propertyPosition } from '../admin/property-position';
import { tenancyOnFile } from '../admin/tenancy-on-file';
import { AiProviderSettingsService } from '../admin/ai-provider-settings.service';
import { AreaChecklistAiService } from '../admin/area-checklist-ai.service';
import { FloorPlanStorageService } from '../admin/floor-plan-storage.service';
import { TechnicianEventsGateway } from '../realtime/technician-events.gateway';
import { InspectionMediaStorageService } from './inspection-media-storage.service';
import {
  LATE_VIDEO_WAIT_MS,
  MediaProcessingService,
  ROOM_SUMMARY_TITLE,
  ROOM_SUMMARY_WHERE,
} from './media-processing.service';
import type {
  TechnicianAdditionalVideoDto,
  TechnicianCompleteInspectionDto,
  TechnicianCouldNotAccessDto,
  TechnicianCreateAreaDto,
  TechnicianFilterOutcomeDto,
  TechnicianFindingsQueryDto,
  TechnicianInspectionListQueryDto,
  TechnicianJobDaysQueryDto,
  TechnicianMediaUploadDto,
  TechnicianPhotoUploadDto,
  TechnicianRescheduleRequestDto,
  TechnicianSaveServicesDto,
} from './technician.dto';
import {
  jobDay,
  jobDayCounts,
  jobDayWhere,
  jobListOrder,
  MAX_JOB_DAY_RANGE_DAYS,
  technicianJobSearchWhere,
  type JobDayCount,
} from './technician-job-list';
import { LIVE_RECORDING } from '../media/retire-recording';


/** One photograph a checklist points at: the handset's key for it, then the photograph once it lands. */
interface PhotoReference {
  photoKey?: string | null;
  photoId?: string | null;
}

/** A checklist as the phone sends it or as it is stored: both carry photographs alike. */
interface ReportWithPhotos {
  services: { [Service in ReportableVisitService]?: PhotoReference };
  filters?: PhotoReference[];
}

export interface UploadedRoomVideo {
  path: string;
  mimetype: string;
  size: number;
  originalname: string;
}

/**
 * Tells a checklist item's id from its label.
 *
 * Both arrive on the same route segment: the handset sends the id when it has
 * the real list, and the label when it is working from the offline fallback.
 * Tested rather than caught, because `id` is a uuid column — a label reaching
 * it is a database error, not a miss that returns nothing.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A `@db.Date` column as the day it is, for the app to format.
 *
 * Prisma reads a date column as UTC midnight, so the first ten characters are
 * that date wherever the phone happens to be. Sending the whole instant would
 * have a lease ending the evening before in Texas.
 */
const isoDay = (value: Date | null | undefined) => value?.toISOString().slice(0, 10) ?? null;

/**
 * The filter registers as they are stored: normalised, and each said to be
 * booked or found on site.
 *
 * `booked` is decided here rather than taken from the phone, because it is a
 * fact about the visit's Details and not about the answer: a register the
 * coordinator listed cannot become "found on site" by a client sending a flag.
 *
 * A function rather than a method, because `servicesReportFor` is called
 * unbound in the tests and would have no `this`.
 */
function filterOutcomesFor(
  answers: TechnicianFilterOutcomeDto[] | undefined,
  booked: readonly BookedFilter[],
): VisitFilterOutcome[] {
  if (!answers?.length) return [];
  const bookedKeys = new Set(booked.map((filter) => filterKey(filter)));
  const seen = new Set<string>();
  const outcomes: VisitFilterOutcome[] = [];
  for (const answer of answers) {
    const outcome: VisitFilterOutcome = {
      size: normalizeFilterSize(answer.size),
      location: answer.location?.trim() || null,
      slot: answer.slot,
      changed: answer.changed,
      reason: answer.changed ? null : (answer.reason ?? '').trim() || null,
      photoId: answer.changed ? (answer.photoId ?? null) : null,
      // The key the handset gave the photograph, which is what it can offer
      // while the image is still in its upload queue.
      photoKey: answer.changed ? (answer.photoKey ?? null) : null,
      booked: false,
      // Scored on an HVAC job, and kept only when there is something in them,
      // so every other job's answers read exactly as they did.
      ...(answer.isClean != null ? { isClean: answer.isClean } : {}),
      ...(answer.isUndamaged != null ? { isUndamaged: answer.isUndamaged } : {}),
      ...(answer.isWorking != null ? { isWorking: answer.isWorking } : {}),
      ...(answer.comment?.trim() ? { comment: answer.comment.trim() } : {}),
      ...(answer.removed ? { removed: true } : {}),
      ...(answer.actualSize?.trim() && normalizeFilterSize(answer.actualSize) !== normalizeFilterSize(answer.size)
        ? { actualSize: normalizeFilterSize(answer.actualSize) }
        : {}),
    };
    const key = filterKey(outcome);
    // One answer per register: the last one sent wins, which is what a
    // technician correcting a tick expects.
    if (seen.has(key)) outcomes.splice(outcomes.findIndex((entry) => filterKey(entry) === key), 1);
    seen.add(key);
    outcomes.push({ ...outcome, booked: bookedKeys.has(key) });
  }
  return outcomes;
}


const allowedVideoMimeTypes = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/3gpp',
  'video/x-matroska',
]);

const allowedImageMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

function imageExtension(mimeType: string) {
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/heic' || mimeType === 'image/heif') return '.heic';
  return '.jpg';
}

function videoExtension(mimeType: string) {
  if (mimeType === 'video/quicktime') return '.mov';
  if (mimeType === 'video/webm') return '.webm';
  return '.mp4';
}

/**
 * Tenant-scoped object key for a room video, matching the photo convention. The
 * key is independent of `providerMediaId` so the storage backend can change
 * without touching media identity or the client's idempotency key.
 */
function videoStorageKey(
  organizationId: string,
  inspectionId: string,
  areaId: string,
  mimeType: string,
) {
  return `${organizationId}/${inspectionId}/${areaId}/videos/${randomUUID()}${videoExtension(mimeType)}`;
}

/** A unique-constraint failure on the named column, as Prisma reports one. */
function isUniqueViolationOf(error: unknown, column: string) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(target) ? target.includes(column) : String(target ?? '').includes(column);
}

function captureSummaryFromDto(dto: TechnicianMediaUploadDto): Prisma.InputJsonValue {
  return {
    coverageStatus: dto.coverageStatus ?? 'INCOMPLETE',
    sensorConfidence: dto.sensorConfidence ?? 'UNAVAILABLE',
    clockwiseRotationDegrees: dto.clockwiseRotationDegrees ?? 0,
    counterClockwiseRotationDegrees: dto.counterClockwiseRotationDegrees ?? 0,
    startHeadingDegrees: dto.startHeadingDegrees ?? null,
    endHeadingDegrees: dto.endHeadingDegrees ?? null,
    returnedToStart: dto.returnedToStart ?? false,
    sensorSupported: dto.sensorSupported ?? false,
    manualConfirmation: dto.manualConfirmation ?? false,
    evidenceComplete: dto.evidenceComplete ?? false,
    snapshotCount: dto.snapshotCount ?? 0,
    // Read back by media processing, which cuts a still from the video at each
    // offset. Android cannot photograph mid-recording, so this is how a
    // technician gets stills without stopping the walkthrough.
    frameMarkersMs: dto.frameMarkersMs ?? [],
    findingMarkerCount: dto.findingMarkerCount ?? 0,
  };
}

const photoSelect = {
  id: true,
  inspectionAreaId: true,
  findingId: true,
  captureType: true,
  sequenceNumber: true,
  label: true,
  notes: true,
  mimeType: true,
  width: true,
  height: true,
  capturedAt: true,
  captureTimeSource: true,
  capturedBy: { select: { displayName: true } },
} satisfies Prisma.InspectionPhotoSelect;

type TechnicianPhotoRecord = Prisma.InspectionPhotoGetPayload<{ select: typeof photoSelect }>;

// Propertyware unit names vary ("A", "304", "Unit B"); label consistently.
function formatUnitLabel(name: string) {
  return /^(unit|apt|apartment|suite|ste|#)\b/i.test(name.trim())
    ? name.trim()
    : `Unit ${name.trim()}`;
}

const visibleStatuses = { not: InspectionStatus.CANCELLED } as const;

/** Today in Texas, as a `scheduledAt` range. */
const dayBounds = () => {
  const { start, end } = businessDayBounds();
  return { gte: start, lt: end };
};

/**
 * Statuses that still need the technician on the home screen's queue.
 *
 * Stops at TECHNICIAN_SUBMITTED: once the work is handed over, the inspection
 * belongs to review and should not keep occupying the technician's queue.
 */
const TECHNICIAN_ACTIVE_STATUSES: InspectionStatus[] = [
  InspectionStatus.SCHEDULED,
  InspectionStatus.IN_PROGRESS,
];

const technicianRoomSelect = {
  id: true,
  inspectionId: true,
  propertyAreaId: true,
  completionStatus: true,
  skipReason: true,
  technicianNote: true,
  summaryConfirmedAt: true,
  inspection: { select: { inspectionType: true, baselineInspectionId: true } },
  propertyArea: {
    select: {
      name: true,
      inspectionOrder: true,
      isRequired: true,
      environment: true,
      category: true,
      source: true,
      status: true,
      floor: { select: { name: true } },
      baselineConditions: {
        orderBy: { baselineInspection: { inspectedAt: 'desc' as const } },
        take: 1,
        select: { conditionSummary: true, knownDefects: true },
      },
    },
  },
  /**
   * How many photographs this area holds.
   *
   * On the select rather than a second query: `mapRoom` is called for every
   * area of an inspection, so a per-area count would be an N+1 against the
   * pooler. `_count` rides along with the row.
   *
   * The handset cannot answer this for itself. It reads its own snapshot
   * store, which reports zero after a reinstall or on a replacement
   * handset — telling a technician their evidence is missing at the moment
   * they are deciding whether to submit.
   */
  _count: { select: { photos: true } },
  media: {
    // Not one the office took off (2026-12-15).
    where: LIVE_RECORDING,
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    // `updatedAt` carries the stall bound for `analysisPending`: it is the last
    // time the pipeline touched this recording, so an analysis that died
    // mid-flight stops holding up submission instead of stranding the
    // technician behind a stage that will never finish.
    select: { uploadStatus: true, processingStatus: true, updatedAt: true },
  },
} satisfies Prisma.InspectionAreaSelect;

/**
 * How long a recording may sit mid-analysis before submission stops waiting on
 * it.
 *
 * Analysis normally completes in well under a minute — transcription then
 * findings. This is not a deadline for the pipeline; it is the point at which a
 * technician standing in a unit should no longer be blocked by a stage that has
 * evidently stopped making progress. Deliberately generous, because expiring
 * early would let them submit before a summary that was still coming.
 */
const ANALYSIS_STALL_AFTER_MS = 5 * 60_000;

/**
 * Cloudflare states that mean every byte of a recording arrived and it is
 * sound: being fetched, waiting to encode, encoding, or encoded. Not
 * `pendingupload`, which is a transfer still under way, and not `error`.
 */
const STREAM_STATES_HOLDING_THE_BYTES = new Set(['downloading', 'queued', 'inprogress', 'ready']);

const technicianInspectionSummarySelect = {
  id: true,
  inspectionType: true,
  baselineInspectionId: true,
  baselineInspection: { select: { scheduledAt: true, completedAt: true } },
  scheduledAt: true,
  // The clock window, when the visit came from Jobber. Null for anything
  // scheduled here, which the app renders as a day rather than as midnight.
  scheduledStartAt: true,
  scheduledEndAt: true,
  status: true,
  priority: true,
  internalNotes: true,
  // Only what the office ticked "Show to technician" on: the rest stays with it.
  officeNotes: {
    where: { visibleToTechnician: true },
    orderBy: { createdAt: 'asc' },
    select: { text: true },
  },
  // The job's clock: started when the technician pressed Start, stopped when
  // they submitted. The app counts from the first, the office reads the pair.
  startedAt: true,
  submittedAt: true,
  // Which tenancy the office booked this for, so the job screen can show the
  // file it holds on them.
  propertywareLeaseId: true,
  // The checklist as it stands. Read back by the phone so a technician who
  // reinstalled, or picked up another handset, sees what they already ticked.
  servicesReport: true,
  // What the coordinator wrote on the Jobber visit. A technician only ever
  // receives inspections assigned to them, which is who these are for.
  jobberVisitTitle: true,
  jobberVisitDetails: true,
  // Jobber's number for the job, what the office calls it on the phone (2026-11-06).
  jobberJobNumber: true,
  // The console's own job, when it was booked in one (2026-11-20): its number
  // is shown in place of Jobber's, in the field the phone already reads.
  job: { select: { number: true } },
  // Tells the app to ask the technician to survey the areas rather than treat
  // an empty list as an error.
  allowTechnicianAreaCapture: true,
  // Why the office sent this back. The technician has to be able to read it.
  reopenReason: true,
  propertywareUnit: {
    select: { id: true, name: true, bedrooms: true, bathrooms: true },
  },
  propertywareBuilding: {
    select: {
      id: true,
      name: true,
      addressLine1: true,
      city: true,
      state: true,
      postalCode: true,
      // Where it is, for the one pin on Home's map (2026-12-21). Already
      // geocoded for the routes; reading it here asks no provider anything.
      ...BUILDING_POSITION_SELECT,
    },
  },
  areas: {
    select: {
      id: true,
      completionStatus: true,
      // name and source decide whether the area is the inspection's at all.
      propertyArea: { select: { isRequired: true, name: true, source: true } },
      // Needed to decide whether the type overrides that flag.
      media: {
        where: LIVE_RECORDING,
        orderBy: { createdAt: 'desc' as const },
        take: 1,
        select: { uploadStatus: true },
      },
    },
  },
} satisfies Prisma.InspectionSelect;

const technicianInspectionContextSelect = {
  ...technicianInspectionSummarySelect,
  propertywareBuilding: {
    select: {
      id: true,
      externalId: true,
      externalPortfolioId: true,
      name: true,
      addressLine1: true,
      city: true,
      state: true,
      postalCode: true,
      // As the summary reads them: one job opened is the same job in the list.
      ...BUILDING_POSITION_SELECT,
    },
  },
  areas: {
    orderBy: [
      { propertyArea: { floor: { sortOrder: 'asc' as const } } },
      { propertyArea: { inspectionOrder: 'asc' as const } },
    ],
    take: 100,
    select: technicianRoomSelect,
  },
  _count: {
    // Informational room summaries never count as pending review work.
    select: {
      findings: {
        where: { reviewStatus: 'PENDING_REVIEW', NOT: { ...ROOM_SUMMARY_WHERE } },
      },
    },
  },
} satisfies Prisma.InspectionSelect;

type TechnicianInspectionSummaryRecord = Prisma.InspectionGetPayload<{
  select: typeof technicianInspectionSummarySelect;
}>;
type TechnicianRoomRecord = Prisma.InspectionAreaGetPayload<{
  select: typeof technicianRoomSelect;
}>;

/**
 * The closing block a submission carries, as columns to write.
 *
 * Only the fields the request sent: a phone that has not taken the update, or a
 * visit where they were not asked, leaves whatever the office already wrote.
 */
function closingComments(input: TechnicianCompleteInspectionDto) {
  const written = (value: string | undefined) => (value === undefined ? undefined : value.trim() || null);
  return Object.fromEntries(
    Object.entries({
      nextInspectionAlert: written(input.nextInspectionAlert),
      maintenanceComments: written(input.maintenanceComments),
      generalComments: written(input.generalComments),
    }).filter(([, value]) => value !== undefined),
  ) as { nextInspectionAlert?: string | null; maintenanceComments?: string | null; generalComments?: string | null };
}

@Injectable()
export class TechnicianService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(FloorPlanStorageService) private readonly floorPlanStorage: FloorPlanStorageService,
    @Inject(InspectionMediaStorageService)
    private readonly mediaStorage: InspectionMediaStorageService,
    @Inject(MediaProcessingService)
    private readonly mediaProcessing: MediaProcessingService,
    // Optional so the existing unit tests, which construct this service
    // directly with four doubles, keep working without a realtime stub.
    @Optional()
    @Inject(TechnicianEventsGateway)
    private readonly technicianEvents?: TechnicianEventsGateway,
    // Optional, and appended rather than inserted, for the same reason as the
    // gateway above: the unit tests construct this service directly with a
    // handful of doubles. Absent, area creation falls back to the tables.
    @Optional()
    @Inject(AreaChecklistAiService)
    private readonly checklistAi?: AreaChecklistAiService,
    @Optional()
    @Inject(AiProviderSettingsService)
    private readonly aiSettings?: AiProviderSettingsService,
    // Optional and appended for the same reason as the two above. Absent, a
    // submitted job simply waits for the sweep to read its hours.
    @Optional()
    @Inject(TimeTrackingService)
    private readonly timeTracking?: TimeTrackingService,
    // Optional and appended for the same reason again. Absent, completing an
    // area waits for Cloudflare's webhook as it always did.
    @Optional()
    @Inject(CloudflareStreamService)
    private readonly stream?: CloudflareStreamService,
  ) {}

  private readonly logger = new Logger(TechnicianService.name);

  /**
   * Tells the technician's other devices that an inspection moved.
   *
   * The socket room is keyed per technician, not per device, so every session
   * signed in as this user receives it — including the one that just made the
   * change, which keeps the originating device honest if its optimistic update
   * was wrong.
   *
   * `SYNCED`, not `UPDATED`. It was `UPDATED`, the kind the office uses when it
   * adds an area, and that kind is a notification: every checklist tap, submit
   * and skip pushed "The office added an area to one of your inspections" to
   * the phone that had just made the change. Nobody needs telling what they
   * just did.
   *
   * Until now the only publisher in the codebase was admin assignment, so a
   * technician working on two devices saw nothing of their own activity cross
   * over: a room completed on one stayed "not started" on the other until the
   * sixty-second poll or a manual pull-to-refresh.
   *
   * Deliberately fire-and-forget and never awaited — a realtime hiccup must not
   * fail a write that already committed.
   */
  private notifyInspectionChanged(user: AuthenticatedUser, inspectionId: string) {
    try {
      this.technicianEvents?.publish(user.id, inspectionId, 'SYNCED');
    } catch {
      // Best effort. The client still has its poll and pull-to-refresh.
    }
  }

  async dashboard(user: AuthenticatedUser) {
    // Texas, not UTC. This used to be UTC midnight — 6 or 7 p.m. Texas the
    // previous evening — so from dinner time onwards a technician's "today"
    // already held tomorrow's work.
    const { start: todayStart, end: tomorrowStart } = businessDayBounds();
    const where = {
      organizationId: user.organizationId,
      status: visibleStatuses,
      assignments: { some: { technicianId: user.id, isCurrent: true } },
    } satisfies Prisma.InspectionWhereInput;
    const todayWhere = {
      ...where,
      scheduledAt: { gte: todayStart, lt: tomorrowStart },
    } satisfies Prisma.InspectionWhereInput;
    // The technician's active queue, not just today's date bucket.
    //
    // `assignments` used to be today-only, while the app rendered it under a
    // heading called "Upcoming". An inspection scheduled for tomorrow was
    // therefore invisible the moment it was created, and so was every overdue
    // one — the two cases a technician most needs on the home screen. The
    // window now runs from anything still outstanding in the past through the
    // next week, ordered by schedule so the latest work sorts to the top.
    // No upper bound on the schedule. A week's lookahead silently hid work a
    // technician had genuinely been assigned — an inspection three weeks out
    // was missing from the home screen with nothing to say why, which reads as
    // the assignment having failed. `take` already bounds the query, and
    // ordering by schedule means the soonest work is what fills it.
    const queueWhere = {
      ...where,
      status: { in: TECHNICIAN_ACTIVE_STATUSES },
    } satisfies Prisma.InspectionWhereInput;
    const [statusGroups, todayTotal, queueRecords, recentRecords, pendingUploads] =
      await Promise.all([
        this.prisma.inspection.groupBy({
          by: ['status'],
          where,
          _count: { _all: true },
        }),
        this.prisma.inspection.count({ where: todayWhere }),
        this.prisma.inspection.findMany({
          relationLoadStrategy: 'join',
          where: queueWhere,
          select: technicianInspectionSummarySelect,
          orderBy: { scheduledAt: 'asc' },
          take: 25,
        }),
        this.prisma.inspection.findMany({
          relationLoadStrategy: 'join',
          where,
          select: technicianInspectionSummarySelect,
          orderBy: { scheduledAt: 'asc' },
          take: 5,
        }),
        this.prisma.inspectionMedia.count({
          where: {
            technicianId: user.id,
            ...LIVE_RECORDING,
            uploadStatus: { not: MediaUploadStatus.UPLOADED },
            inspectionArea: {
              inspection: {
                assignments: { some: { technicianId: user.id, isCurrent: true } },
              },
            },
          },
        }),
      ]);
    const count = (statuses: InspectionStatus[]) =>
      statusGroups
        .filter((group) => statuses.includes(group.status))
        .reduce((sum, group) => sum + group._count._all, 0);
    return {
      today: todayTotal,
      inProgress: count([InspectionStatus.IN_PROGRESS]),
      // Submitted is done: COMPLETED alone stayed at zero once nobody finalized.
      completed: count(DONE_INSPECTION_STATUSES),
      pendingUploads,
      assignments: queueRecords.map((record) => this.mapInspection(record, user.id)),
      recent: recentRecords.map((record) => this.mapInspection(record, user.id)),
    };
  }

  async inspections(
    user: AuthenticatedUser,
    query: Pick<
      TechnicianInspectionListQueryDto,
      'page' | 'pageSize' | 'status' | 'search' | 'dueToday' | 'scheduledOn' | 'scheduledBefore' | 'order'
    > = {
      page: 1,
      pageSize: 25,
    },
  ) {
    const where = {
      organizationId: user.organizationId,
      // An explicit filter is always a subset of what the list may show:
      // CANCELLED is not accepted by the DTO, so `in` cannot widen visibility
      // past `visibleStatuses`.
      status: query.status?.length ? { in: query.status as InspectionStatus[] } : visibleStatuses,
      assignments: { some: { technicianId: user.id, isCurrent: true } },
      /**
       * Today's round, when the handset asks for it.
       *
       * Resolved here rather than sent as a date range by the app: "today" is a
       * fact about Texas, and a handset that has travelled — or is simply set
       * to another zone — would otherwise ask for the wrong day and be given
       * it. The server owns the definition; see `business-day.ts`.
       */
      ...(query.dueToday ? { scheduledAt: dayBounds() } : jobDayWhere(query)),
      // Every word somewhere, as an AND beside the narrowing above -- never a
      // top-level OR, which would widen it. See `technicianJobSearchWhere`.
      AND: technicianJobSearchWhere(query.search),
    } satisfies Prisma.InspectionWhereInput;
    const [records, total] = await Promise.all([
      this.prisma.inspection.findMany({
        relationLoadStrategy: 'join',
        where,
        select: technicianInspectionSummarySelect,
        orderBy: jobListOrder(query.order),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.inspection.count({ where }),
    ]);
    return {
      items: records.map((record) => this.mapInspection(record, user.id)),
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  /**
   * How many of this technician's jobs each day holds, for the Jobs list's day
   * strip: a dot under a day with work on it. One grouped query for the whole
   * range, rather than a list request per day.
   */
  async jobDays(user: AuthenticatedUser, query: TechnicianJobDaysQueryDto): Promise<JobDayCount[]> {
    const from = jobDay(query.from);
    const to = jobDay(query.to);
    const days = (to.getTime() - from.getTime()) / 86_400_000;
    if (days < 0 || days > MAX_JOB_DAY_RANGE_DAYS)
      throw new ApplicationError(
        400,
        'JOB_DAY_RANGE_INVALID',
        `Ask for at most ${MAX_JOB_DAY_RANGE_DAYS} days, with from no later than to.`,
      );
    const rows = await this.prisma.inspection.groupBy({
      by: ['scheduledAt', 'status'],
      where: {
        organizationId: user.organizationId,
        status: query.status?.length ? { in: query.status as InspectionStatus[] } : visibleStatuses,
        assignments: { some: { technicianId: user.id, isCurrent: true } },
        scheduledAt: { gte: from, lte: to },
      },
      _count: { _all: true },
    });
    return jobDayCounts(rows);
  }

  async inspection(user: AuthenticatedUser, id: string) {
    const record = await this.assignedInspection(user, id);
    return {
      ...this.mapInspection(record, user.id),
      ...(await this.jobFile(user.organizationId, record)),
      ...(await this.workOrderOf(user.organizationId, record)),
    };
  }

  /**
   * A work order's number and what the maintenance app said the work is, for
   * the phone's own work order screen (the office, 2026-12-21: "we deffirentiate
   * instructions with details"). Its Details are that description, as on the
   * Schedule; the visit's instructions stay the office's own (`visitDetails`).
   *
   * On the single job only, and only for a work order: one query, of the
   * hand-off this app already stores. Nothing for any other kind of visit.
   */
  private async workOrderOf(organizationId: string, record: { id: string; inspectionType: string }) {
    if (!inspectionIsWorkOrder(record.inspectionType)) return {};
    const [handoff, presses] = await Promise.all([
      this.prisma.workOrderImport.findFirst({
        where: { organizationId, inspectionId: record.id, status: WorkOrderImportStatus.PROCESSED },
        orderBy: { lastReceivedAt: 'desc' },
        select: { workOrderNumber: true, payload: true },
      }),
      this.clockPresses(organizationId, record.id),
    ]);
    return {
      workOrder: handoff
        ? { number: handoff.workOrderNumber, description: workOrderDescription(handoff.payload) }
        : null,
      // The visit's pauses, so the phone's timer counts working time only (2026-12-21).
      pauses: visitPauses(presses),
    };
  }

  /** Pause and Resume as they were pressed on one visit, oldest first. A visit has a handful. */
  private clockPresses(organizationId: string, inspectionId: string) {
    return this.prisma.visitClockEvent.findMany({
      where: { organizationId, inspectionId, kind: { in: ['PAUSE', 'RESUME'] } },
      orderBy: [{ at: 'asc' }, { createdAt: 'asc' }],
      take: 500,
      select: { kind: true, at: true },
    });
  }

  /**
   * A press on a work order's visit clock (the office, 2026-12-21: "can we add
   * pause in time?", "can we able to fetch the data of the tech once they
   * start start timing?").
   *
   * PAUSE and RESUME stop and restart the visit's working time, and only on a
   * visit in progress. START and COMPLETE change nothing about the visit --
   * starting and completing are their own requests, as for every job -- and
   * are kept once each, for where the technician was at that moment.
   *
   * A press that changes nothing writes nothing: pausing a paused visit,
   * resuming one that runs, or a second START. The time is the server's. A
   * work order only: an inspection's clock is its start to its submission.
   */
  async visitClock(
    user: AuthenticatedUser,
    id: string,
    input: { kind: 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE'; latitude?: number; longitude?: number; accuracyMeters?: number },
  ) {
    const record = await this.assignedInspection(user, id);
    if (!inspectionIsWorkOrder(record.inspectionType))
      throw new ApplicationError(409, 'VISIT_CLOCK_NOT_A_WORK_ORDER', 'Only a work order visit can be paused.');
    if (record.status !== InspectionStatus.IN_PROGRESS)
      throw new ApplicationError(409, 'VISIT_CLOCK_NOT_RUNNING', 'Only a visit in progress can be paused or resumed.');

    const presses = await this.clockPresses(user.organizationId, record.id);
    const paused = visitPauses(presses).some((pause) => pause.endedAt === null);
    const stamp = input.kind === 'START' || input.kind === 'COMPLETE';
    const changesNothing = stamp
      ? (await this.prisma.visitClockEvent.count({
          where: { organizationId: user.organizationId, inspectionId: record.id, kind: input.kind },
        })) > 0
      : (input.kind === 'PAUSE') === paused;
    if (changesNothing) return { pauses: visitPauses(presses), paused };

    const placed = typeof input.latitude === 'number' && typeof input.longitude === 'number';
    const at = new Date();
    await this.prisma.visitClockEvent.create({
      data: {
        organizationId: user.organizationId,
        inspectionId: record.id,
        technicianId: user.id,
        kind: input.kind,
        at,
        latitude: placed ? input.latitude : null,
        longitude: placed ? input.longitude : null,
        accuracyMeters: placed ? (input.accuracyMeters ?? null) : null,
      },
    });
    const after = stamp ? presses : [...presses, { kind: input.kind, at }];
    return { pauses: visitPauses(after), paused: stamp ? paused : input.kind === 'PAUSE' };
  }

  /**
   * What the office already knows about this job, beyond the visit's own text.
   *
   * A technician at the door was working from the coordinator's Details alone:
   * the filter sizes the office holds on file, the plan the tenant is on and
   * what the last visit flagged were all in the console and nowhere else.
   *
   * On the single job only, never in the list. It is two more queries, and a
   * list of twenty jobs would pay them twenty times over for a card nobody has
   * opened yet.
   */
  private async jobFile(organizationId: string, record: TechnicianInspectionSummaryRecord) {
    const buildingId = record.propertywareBuilding?.id;
    if (!buildingId) return { onFile: null, lastVisit: null };
    const unitId = record.propertywareUnit?.id ?? null;
    const [file, building, previous] = await Promise.all([
      tenancyOnFile(this.prisma, {
        organizationId,
        buildingId,
        unitId,
        leaseId: record.propertywareLeaseId,
      }),
      // The key information and codes, for the technician this job is assigned
      // to -- the same the office writes into the visit in Jobber.
      this.prisma.propertywareBuilding.findFirst({
        where: { id: buildingId, organizationId },
        select: { details: true },
      }),
      /**
       * The last visit here that left the office a note.
       *
       * The same unit where the job names one, the building otherwise: a note
       * about the upstairs unit is not about this one. Only a visit that is
       * done -- submitted counts, since nobody finalizes any more and the note
       * is written at submission -- and only one carrying something to read,
       * so the app never shows an empty "last visit" block.
       */
      this.prisma.inspection.findFirst({
        where: {
          organizationId,
          id: { not: record.id },
          status: { in: DONE_INSPECTION_STATUSES },
          scheduledAt: { lte: record.scheduledAt },
          ...(unitId ? { propertywareUnitId: unitId } : { propertywareBuildingId: buildingId }),
          OR: [{ nextInspectionAlert: { not: null } }, { maintenanceComments: { not: null } }],
        },
        orderBy: { scheduledAt: 'desc' },
        select: {
          scheduledAt: true,
          inspectionType: true,
          nextInspectionAlert: true,
          maintenanceComments: true,
        },
      }),
    ]);

    const onFile = {
      // The lease's names where one lease is certain; the report's contact
      // otherwise, which is the tenancy the plan and filters below belong to.
      tenantNames: file.tenantNames.length
        ? file.tenantNames
        : file.tenancy?.contactName
          ? [file.tenancy.contactName]
          : [],
      tenantPhones: file.tenancy?.contactPhones ?? [],
      tenantEmail: file.tenancy?.contactEmail ?? null,
      access: visitAccess(building?.details),
      plan: file.tenancy?.managementPlan ?? null,
      hvacPlan: file.tenancy?.hvacPlan ?? null,
      benefitPackage: file.tenancy?.tbpEnrollment ?? null,
      // The sizes the office believes are there. Not a replacement for the
      // visit's own list, which is what the coordinator checked this quarter.
      filterSizes: file.tenancy?.hvacFilterSizes ?? [],
      filterLocation: file.tenancy?.hvacFilterLocation ?? null,
      lastFilterDelivery: file.tenancy?.lastFilterDelivery ?? null,
      lastHvacInspection: isoDay(file.tenancy?.lastHvacInspection),
      lastOccupiedInspection: file.tenancy?.lastOccupiedInspection ?? null,
      movedIn: isoDay(file.lease?.moveInDate),
      leaseEnds: isoDay(file.lease?.endDate ?? file.lease?.scheduledMoveOutDate),
    };
    const alert = previous?.nextInspectionAlert?.trim() || null;
    const maintenance = previous?.maintenanceComments?.trim() || null;
    return {
      // Null rather than a card of blanks: nothing on file is a fact worth
      // reading as such, and an empty card only takes up the screen.
      onFile: Object.values(onFile).some((value) => (Array.isArray(value) ? value.length : Boolean(value)))
        ? onFile
        : null,
      lastVisit:
        previous && (alert || maintenance)
          ? {
              scheduledAt: previous.scheduledAt.toISOString(),
              type: previous.inspectionType,
              nextInspectionAlert: alert,
              maintenanceComments: maintenance,
            }
          : null,
    };
  }

  async inspectionContext(user: AuthenticatedUser, id: string) {
    const record = await this.prisma.inspection.findFirst({
      relationLoadStrategy: 'join',
      where: {
        id,
        organizationId: user.organizationId,
        status: visibleStatuses,
        assignments: { some: { technicianId: user.id, isCurrent: true } },
      },
      select: technicianInspectionContextSelect,
    });
    if (!record)
      throw new ApplicationError(
        404,
        'ASSIGNED_INSPECTION_NOT_FOUND',
        'Assigned inspection was not found.',
      );
    const property = this.mapProperty(record.propertywareBuilding, record.propertywareUnit);
    const rooms = inspectedAreas(record.inspectionType, record.areas).map((room) => this.mapRoom(room));
    return {
      inspection: this.mapInspection(record, user.id),
      property,
      rooms,
      pendingReviewCount: record._count.findings,
    };
  }

  /**
   * Start job.
   *
   * The phone saves the start the moment it is pressed and sends it when it
   * can, so this can arrive late, and more than once: again on the next launch
   * when the app was closed before the first reply (the office, 2026-09-29).
   * So the start is the phone's own time (`jobStartTime`), and a job already
   * started answers with itself rather than a refusal -- the second arrival is
   * the same start, not a second one.
   *
   * Compare-and-set on SCHEDULED, so two arriving together cannot both write:
   * the first start is the one the office reads the job's time from.
   */
  async startInspection(user: AuthenticatedUser, id: string, startedAt?: string) {
    const record = await this.assignedInspection(user, id);
    if (record.status === InspectionStatus.IN_PROGRESS) return this.mapInspection(record, user.id);
    if (record.status !== InspectionStatus.SCHEDULED)
      throw new ApplicationError(
        409,
        'INSPECTION_NOT_STARTABLE',
        'Only a scheduled inspection can be started.',
      );
    const { count } = await this.prisma.inspection.updateMany({
      where: { id: record.id, status: InspectionStatus.SCHEDULED },
      data: { status: InspectionStatus.IN_PROGRESS, startedAt: jobStartTime(startedAt, new Date()) },
    });
    const updated = await this.prisma.inspection.findUniqueOrThrow({
      where: { id: record.id },
      select: technicianInspectionSummarySelect,
    });
    if (count) this.notifyInspectionChanged(user, record.id);
    return this.mapInspection(updated, user.id);
  }

  /**
   * The services report to store with a submission, checked against what the visit booked.
   *
   * Only when the app sent one: a phone that has not taken the update submits
   * without, and must still be able to. Once sent it has to be whole -- every
   * booked service answered, a reason for each not done -- because the office
   * reads it as the account of the visit. The same rule gates the phone's
   * submit button, so the two cannot disagree.
   */
  private servicesReportFor(
    inspection: { jobberVisitDetails: string | null; inspectionType: string },
    report: TechnicianCompleteInspectionDto['servicesReport'],
    /** False while the job is still being walked, when the checklist is part-answered. */
    whole = true,
  ): VisitServicesReport | null {
    if (!report) return null;
    const details = parseVisitDetails(inspection.jobberVisitDetails);
    // An HVAC job answers for its filters whether or not the visit booked a
    // change, because that is where they are scored now (Moses, 2026-10-01).
    const booked = jobServices(details, inspection.inspectionType);
    const filters = bookedFilters(details);
    if (whole) {
      const problems = servicesReportProblems(booked, report as VisitServicesReport, filters, {
        assessFilters: inspectionAssessesFilters(inspection.inspectionType),
        // A phone built before a size listed twice became two registers asks
        // one question for both; its technician must still be able to submit.
        acceptOlderPhones: true,
      });
      if (problems.length)
        throw new ApplicationError(422, 'SERVICES_REPORT_INCOMPLETE', problems.join(' '));
    }
    const notes = report.notes?.trim() || null;
    const services: VisitServicesReport['services'] = {};
    for (const service of booked) {
      const outcome = report.services[service];
      // Part-answered while the job runs: a service nobody has ticked yet is
      // left out rather than recorded as not done.
      if (!outcome) continue;
      services[service] = {
        done: outcome.done,
        reason: outcome.done ? null : (outcome.reason ?? '').trim(),
        reschedule: !outcome.done && Boolean(outcome.reschedule),
        // Optional, and kept only for a service that happened: a photograph of
        // a treatment nobody gave would be evidence of the wrong thing.
        ...(outcome.done && (outcome.photoKey || outcome.photoId)
          ? { photoKey: outcome.photoKey ?? null, photoId: outcome.photoId ?? null }
          : {}),
      };
    }
    const answered = filterOutcomesFor(report.filters, filters);
    if (!booked.length && !notes && !answered.length) return null;
    return {
      services,
      /**
       * Present whenever the phone spoke of registers, even to say there are
       * none.
       *
       * `servicesReportProblems` reads a *missing* `filters` as "an older phone
       * that answers the filter change as one service" and returns without
       * checking a single register. Dropping the key for an empty array told it
       * exactly that about a current phone, so a job where no register had been
       * answered passed submission with the filter change ticked done.
       */
      ...(report.filters !== undefined ? { filters: answered } : {}),
      // What the office reads back: one entry per filter installed, a size as
      // often as it went in -- the count is what is invoiced. From the
      // per-register answers where the phone sent them, the old flat list
      // otherwise.
      filtersInstalled: services.filterChange?.done
        ? answered.length
          ? installedFilters({ filters: answered, filtersInstalled: [] })
          : report.filtersInstalled.map(normalizeFilterSize)
        : [],
      notes,
    };
  }

  /**
   * The photographs a checklist points at: this job's own, and filled in once
   * they have arrived.
   *
   * The handset answers with the key it gave the photograph, because the image
   * itself travels in the upload queue and may still be sitting on the device.
   * The upload carries that key as its idempotency key, so the moment it lands
   * the register can point at the photograph — which is what puts it in front
   * of the office and in the report. A register's photograph and a service's
   * optional one are resolved alike.
   *
   * And only this job's: a photograph from another visit — last quarter's
   * filter at the same unit, say — is no evidence of this one, whatever the
   * handset sends. One it does not own is let go, so a register marked changed
   * on the strength of it is refused at submission like one never photographed.
   *
   * Run on what the phone sent, before the checklist is judged whole; on every
   * save and on submission, so a register answered in a basement is resolved by
   * whichever of those happens after the photograph arrives; and as each
   * photograph arrives, for one that lands after the last (`attachLatePhoto`).
   */
  private async resolveJobPhotos<Report extends ReportWithPhotos>(
    inspectionId: string,
    report: Report | undefined,
  ): Promise<Report | undefined> {
    if (!report) return report;
    const entries = [
      ...(report.filters ?? []),
      ...REPORTABLE_VISIT_SERVICES.flatMap((service) => report.services[service] ?? []),
    ];
    if (!entries.some((entry) => entry.photoKey || entry.photoId)) return report;
    const keys = [...new Set(entries.flatMap((entry) => (entry.photoKey ? [entry.photoKey] : [])))];
    const ids = [...new Set(entries.flatMap((entry) => (entry.photoId ? [entry.photoId] : [])))].filter((id) =>
      UUID_PATTERN.test(id),
    );
    const photos =
      keys.length || ids.length
        ? await this.prisma.inspectionPhoto.findMany({
            where: {
              inspectionId,
              OR: [
                ...(keys.length ? [{ idempotencyKey: { in: keys } }] : []),
                ...(ids.length ? [{ id: { in: ids } }] : []),
              ],
            },
            select: { id: true, idempotencyKey: true },
          })
        : [];
    const ours = new Set(photos.map((photo) => photo.id));
    const byKey = new Map(photos.map((photo) => [photo.idempotencyKey, photo.id]));
    const resolve = <Entry extends PhotoReference>(entry: Entry): Entry => {
      if (!entry.photoKey && !entry.photoId) return entry;
      const photoId =
        (entry.photoId && ours.has(entry.photoId) ? entry.photoId : null) ??
        (entry.photoKey ? (byKey.get(entry.photoKey) ?? null) : null);
      return photoId === (entry.photoId ?? null) ? entry : { ...entry, photoId };
    };
    const services: Record<string, PhotoReference | undefined> = { ...report.services };
    for (const service of REPORTABLE_VISIT_SERVICES) {
      const outcome = report.services[service];
      if (outcome) services[service] = resolve(outcome);
    }
    return {
      ...report,
      services,
      ...(report.filters ? { filters: report.filters.map(resolve) } : {}),
    } as Report;
  }

  /**
   * Saves the checklist as it stands, while the job is still being walked.
   *
   * The whole report used to be written once, at submission. The office asked
   * for the checklist at the start of the job instead (2026-09-18), so a phone
   * that dies at noon must not lose a morning of ticks. Checked for shape, not
   * for completeness: what still has to be answered is decided at submission,
   * by the same rule the phone's submit button runs.
   */
  async saveServicesReport(user: AuthenticatedUser, id: string, input: TechnicianSaveServicesDto) {
    const inspection = await this.assignedInspection(user, id);
    if (inspection.status !== InspectionStatus.IN_PROGRESS)
      throw new ApplicationError(
        409,
        'JOB_NOT_IN_PROGRESS',
        'Start the job before answering its checklist.',
      );
    const report = this.servicesReportFor(
      inspection,
      await this.resolveJobPhotos(id, input.servicesReport),
      false,
    );
    const updated = await this.prisma.inspection.update({
      where: { id },
      data: {
        servicesReport: (report ?? null) as unknown as Prisma.InputJsonValue,
        servicesReportedAt: report ? new Date() : null,
      },
      select: technicianInspectionSummarySelect,
    });
    this.notifyInspectionChanged(user, id);
    return { inspection: this.mapInspection(updated, user.id), servicesReport: report };
  }

  /** The AC filters area: what phones on v2.5.75 ask for by this name. */
  filtersArea(user: AuthenticatedUser, id: string) {
    return this.serviceArea(user, id, 'filterChange');
  }

  /**
   * The area a service's photographs belong to, created the first time one is taken.
   *
   * Photographs belong to an area — the column is not nullable — and a filter
   * change or a pest treatment is not a room. So each service gets one area,
   * named as the office names it (`SERVICE_PHOTO_AREA`), made the way an HVAC
   * visit's sections are: `source` SYSTEM and no floor, so nothing counts it as
   * part of a floor plan, and one per building and unit, reused by every later
   * visit there.
   *
   * Lazily, on the first photograph, rather than when the visit is created:
   * there are hundreds of jobs already booked, and none of them would have it.
   */
  async serviceArea(user: AuthenticatedUser, id: string, service: ReportableVisitService) {
    const inspection = await this.assignedInspection(user, id);
    if (inspection.status !== InspectionStatus.IN_PROGRESS)
      throw new ApplicationError(
        409,
        'JOB_NOT_IN_PROGRESS',
        'Start the job before photographing its services.',
      );
    const buildingId = inspection.propertywareBuilding?.id;
    if (!buildingId)
      throw new ApplicationError(
        409,
        'JOB_HAS_NO_PROPERTY',
        'This job has no property to file the photographs under.',
      );
    const building = inspection.propertywareBuilding!;
    return this.prisma.$transaction(async (tx) => {
      // The area's property row, which carries the building's own id — the same
      // upsert `ensureAreaProperty` does when the office creates an inspection,
      // because a building that has never had an area has no Property row yet.
      await tx.property.upsert({
        where: { id: buildingId },
        update: {},
        create: {
          id: buildingId,
          organizationId: user.organizationId,
          name: building.name,
          addressLine1: building.addressLine1 || 'Address not provided',
          city: building.city || 'Not provided',
          state: building.state || 'TX',
          postalCode: building.postalCode || 'Not provided',
        },
      });
      // Under a lock: the first two photographs of a job can arrive together.
      const propertyAreaId = await findOrCreateFloorlessArea(
        tx,
        {
          propertyId: buildingId,
          unitId: inspection.propertywareUnit?.id ?? null,
          name: SERVICE_PHOTO_AREA[service],
        },
        {
          inspectionOrder: 0,
          // Never part of the walk: the checklist asks for these
          // photographs, and the completion gate must not also demand them.
          isRequired: false,
          status: PropertyAreaStatus.APPROVED,
          source: 'SYSTEM',
          environment: AreaEnvironment.INDOOR,
          category: AreaCategory.UTILITY,
          notes: `Created automatically for ${SERVICE_PHOTO_AREA[service]} photographs. Not part of the floor plan.`,
        },
      );
      const area = await tx.inspectionArea.upsert({
        where: { inspectionId_propertyAreaId: { inspectionId: id, propertyAreaId } },
        create: { inspectionId: id, propertyAreaId },
        update: {},
        select: { id: true },
      });
      return { areaId: area.id };
    });
  }

  /**
   * Nobody let the technician in, so the office books the visit again.
   *
   * The office's decision (2026-09-18): a refused entry, a locked gate or an
   * empty house ends the whole job rather than each task separately. Every
   * service the visit booked is recorded as not done, with the technician's
   * reason and marked to reschedule, which is what the Jobber note then says —
   * so a coordinator reads why and rebooks without anyone ringing them.
   *
   * Submitted, not cancelled: the visit was attempted, the attempt is part of
   * the record, and cancelling is the office's decision rather than the
   * technician's. The area gate is deliberately not applied — there is nothing
   * to photograph in a house nobody entered.
   */
  async couldNotAccess(user: AuthenticatedUser, id: string, input: TechnicianCouldNotAccessDto) {
    const inspection = await this.assignedInspection(user, id);
    if (
      inspection.status !== InspectionStatus.IN_PROGRESS &&
      inspection.status !== InspectionStatus.SCHEDULED
    )
      throw new ApplicationError(
        409,
        'JOB_NOT_OPEN',
        'Only a job that is scheduled or in progress can be reported as no access.',
      );
    const reason = input.reason.trim();
    const booked = reportableServices(parseVisitDetails(inspection.jobberVisitDetails));
    const services: VisitServicesReport['services'] = {};
    for (const service of booked) services[service] = { done: false, reason, reschedule: true };
    const report: VisitServicesReport = {
      services,
      filtersInstalled: [],
      notes: `Could not get in: ${reason}`,
    };
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.inspection.update({
        where: { id },
        data: {
          status: InspectionStatus.TECHNICIAN_SUBMITTED,
          // Stamped where it is missing, so the office can see the visit was
          // attempted and when, even though nothing was walked.
          startedAt: inspection.startedAt ?? now,
          submittedAt: now,
          servicesReport: report as unknown as Prisma.InputJsonValue,
          servicesReportedAt: now,
          // What the office reads before rebooking, and what stops this from
          // looking like a visit that simply found nothing.
          completionBlockedReason: `Could not get in: ${reason}`,
          reopenReason: null,
        },
        select: technicianInspectionSummarySelect,
      });
      // The office's queue (2026-10-21): the whole visit, to book again. Not
      // only a line in Jobber's note, which nothing tracked.
      await openRescheduleRequest(tx, {
        organizationId: user.organizationId,
        inspectionId: id,
        kind: RescheduleRequestKind.NO_ACCESS,
        services: booked,
        reason,
        requestedById: user.id,
      });
      // Jobber hears the same account: every service not done, needing a
      // rebooking. The visit is closed there with that note rather than left
      // open for somebody to chase.
      await enqueueJobberCompletion(tx, {
        organizationId: user.organizationId,
        inspectionId: id,
        reportOwnerId: null,
      });
      return row;
    });
    this.notifyInspectionChanged(user, id);
    // The office used to learn of it only from Jobber's note, minutes later.
    void this.technicianEvents?.publishOrganizationNotification(user.organizationId, {
      kind: 'RESCHEDULE_REQUESTED',
      title: 'Could not get in',
      body: [updated.propertywareBuilding?.name ?? updated.propertywareUnit?.name, reason, user.displayName]
        .filter(Boolean)
        .join(' · '),
      inspectionId: id,
    });
    return this.mapInspection(updated, user.id);
  }

  /**
   * The technician asks for their visit on another day, before going: the
   * tenant asked for another day, or the day ran out (2026-10-21).
   *
   * A request, not a move. Jobber is the schedule, and the day is the office's
   * to choose against the plan, the clash rule and the technician's other
   * visits -- so the visit stays where it is, the request goes to the office's
   * queue, and a note goes on the visit's job so a coordinator working in
   * Jobber sees it too. The day suggested is only a suggestion.
   *
   * Only before the job is started: once it is, what was not done is marked
   * on the job, or "Could not get in" ends it, and both ask the same office.
   * A retried send with the same `clientRequestId` answers with the request it
   * already made.
   */
  async requestReschedule(user: AuthenticatedUser, id: string, input: TechnicianRescheduleRequestDto) {
    const select = {
      id: true,
      inspectionId: true,
      requestedById: true,
      kind: true,
      status: true,
      reason: true,
      preferredOn: true,
      createdAt: true,
    } satisfies Prisma.RescheduleRequestSelect;
    const view = (request: Prisma.RescheduleRequestGetPayload<{ select: typeof select }>) => ({
      id: request.id,
      inspectionId: request.inspectionId,
      kind: request.kind,
      status: request.status,
      reason: request.reason,
      preferredOn: request.preferredOn?.toISOString().slice(0, 10) ?? null,
      requestedAt: request.createdAt.toISOString(),
    });
    if (input.clientRequestId) {
      const already = await this.prisma.rescheduleRequest.findUnique({
        where: {
          organizationId_clientRequestId: { organizationId: user.organizationId, clientRequestId: input.clientRequestId },
        },
        select,
      });
      // Only the technician's own request, on this job: the key is the phone's,
      // and answering anyone else's would read a request out by guessing it.
      if (already && (already.inspectionId !== id || already.requestedById !== user.id))
        throw new ApplicationError(409, 'CLIENT_REQUEST_ID_REUSED', 'This request key was already used for another job.');
      if (already) return view(already);
    }
    const inspection = await this.assignedInspection(user, id);
    if (inspection.status !== InspectionStatus.SCHEDULED)
      throw new ApplicationError(
        409,
        'JOB_ALREADY_STARTED',
        'Only a job not yet started can be moved to another day. Mark what was not done, or report that you could not get in.',
      );
    if (input.preferredOn && input.preferredOn <= businessDate())
      throw new ApplicationError(422, 'PREFERRED_DAY_NOT_AHEAD', 'Suggest a day after today.');
    const reason = input.reason.trim();
    const request = await this.prisma.$transaction(async (tx) => {
      const opened = await openRescheduleRequest(tx, {
        organizationId: user.organizationId,
        inspectionId: id,
        kind: RescheduleRequestKind.BEFORE_VISIT,
        services: [],
        reason,
        preferredOn: input.preferredOn ? new Date(`${input.preferredOn}T00:00:00.000Z`) : null,
        requestedById: user.id,
        clientRequestId: input.clientRequestId ?? null,
      });
      if (opened.created || opened.updated) {
        const job = await tx.inspection.findUnique({ where: { id }, select: { jobberJobId: true } });
        await queueRescheduleNote(tx, {
          organizationId: user.organizationId,
          rescheduleRequestId: opened.id,
          kind: JobberOutboundKind.RESCHEDULE_REQUESTED_NOTE,
          jobberJobId: job?.jobberJobId ?? null,
          createdById: user.id,
        });
      }
      return tx.rescheduleRequest.findUniqueOrThrow({ where: { id: opened.id }, select });
    });
    void this.technicianEvents?.publishOrganizationNotification(user.organizationId, {
      kind: 'RESCHEDULE_REQUESTED',
      title: 'Reschedule requested',
      body: [inspection.propertywareBuilding?.name ?? inspection.propertywareUnit?.name, reason, user.displayName]
        .filter(Boolean)
        .join(' · '),
      inspectionId: id,
    });
    return view(request);
  }

  async completeInspection(
    user: AuthenticatedUser,
    id: string,
    input: TechnicianCompleteInspectionDto = {},
  ) {
    const inspection = await this.assignedInspection(user, id);
    if (inspection.status !== InspectionStatus.IN_PROGRESS)
      throw new ApplicationError(
        409,
        'INSPECTION_NOT_COMPLETABLE',
        'Only an inspection in progress can be completed.',
      );
    /**
     * The room videos the phone is still sending (2026-11-14).
     *
     * A room counts as done once its video reaches the server, so a technician
     * used to wait out every upload -- with the app open -- before End job
     * would go through. The phone now names the videos still on their way; a
     * room whose own video is among them counts as done, and the inspection
     * waits for them (`lateVideosUntil`) before it goes to review.
     */
    const sending = await this.videosStillSending(id, input.videosStillSending);
    const sendingRooms = [
      ...new Set(
        sending
          .filter((video) => video.recordingType === VideoRecordingType.PRIMARY_AREA)
          .map((video) => video.inspectionAreaId),
      ),
    ];
    const unfinished: Prisma.InspectionAreaWhereInput = {
      inspectionId: id,
      ...(sendingRooms.length ? { id: { notIn: sendingRooms } } : {}),
      // Same rule as the summary: the type can override the per-area flag.
      ...(inspectionRequiresEveryArea(inspection.inspectionType)
        ? {}
        : { propertyArea: { isRequired: true } }),
      // Not the inspection's areas (`isInspectedArea`): a service's photo
      // area, which nobody walks, used to refuse every move-in and move-out
      // with a filter change.
      ...inspectedAreaWhere(inspection.inspectionType),
      completionStatus: {
        notIn: [InspectionAreaCompletionStatus.COMPLETED, InspectionAreaCompletionStatus.SKIPPED],
      },
    };
    /*
     * A work order has no rooms to finish (the office, 2026-12-21, shown
     * Complete Visit refused on a maintenance visit with "Living Room, Kitchen
     * ... are not finished on the server yet"). A repair walks no rooms and
     * films nothing, so the property's rooms -- attached when the visit was
     * made in this app rather than handed over -- are never a reason to
     * refuse it.
     */
    const incomplete = inspectionIsWorkOrder(inspection.inspectionType)
      ? 0
      : await this.prisma.inspectionArea.count({ where: unfinished });
    if (incomplete > 0) {
      // Named, and with the likeliest reason: on 2026-10-12 Moses pressed End
      // job on a move-out whose last three videos were still sending from his
      // phone, which showed every room done, and was told only "Complete or
      // provide an authorized skip reason for every required room".
      const rooms = await this.prisma.inspectionArea.findMany({
        where: unfinished,
        orderBy: { createdAt: 'asc' },
        take: 20,
        select: { id: true, propertyArea: { select: { name: true } } },
      });
      throw new ApplicationError(
        409,
        'REQUIRED_ROOMS_INCOMPLETE',
        unfinishedRoomsMessage(rooms.map((room) => room.propertyArea.name), incomplete),
        rooms.map((room) => ({ areaId: room.id, name: room.propertyArea.name })),
      );
    }
    // Submitted is done (the office, 2026-10-05; `DONE_INSPECTION_STATUSES`):
    // nobody finalizes any more, so the submission records the completion as
    // well. The status still goes through the AI pipeline to REVIEW_REQUIRED,
    // where the office reviews the findings for the reports -- that review is
    // the office's work, not part of the visit.
    // Its photographs checked first, so one from another job cannot make a
    // register look answered: see `resolveJobPhotos`.
    const servicesReport = this.servicesReportFor(
      inspection,
      await this.resolveJobPhotos(id, input.servicesReport),
    );
    const updated = await this.prisma.$transaction(async (tx) => {
      // Once (2026-11-14): a double tap, or the request replayed after the first
      // went through, finds the inspection submitted already.
      const claimed = await tx.inspection.updateMany({
        where: { id, status: InspectionStatus.IN_PROGRESS },
        data: { status: InspectionStatus.TECHNICIAN_SUBMITTED },
      });
      if (claimed.count === 0)
        throw new ApplicationError(409, 'INSPECTION_NOT_COMPLETABLE', 'Only an inspection in progress can be completed.');
      // A room whose video is still on its way reads as recorded, not as never
      // walked. Only forward: its video may have landed while this ran.
      if (sendingRooms.length)
        await tx.inspectionArea.updateMany({
          where: {
            id: { in: sendingRooms },
            completionStatus: {
              in: [InspectionAreaCompletionStatus.PENDING, InspectionAreaCompletionStatus.RECORDING],
            },
          },
          data: { completionStatus: InspectionAreaCompletionStatus.RECORDED },
        });
      const row = await tx.inspection.update({
        where: { id },
        data: {
          status: InspectionStatus.TECHNICIAN_SUBMITTED,
          submittedAt: new Date(),
          // How long review waits for the videos still on their way.
          ...(sending.length ? { lateVideosUntil: new Date(Date.now() + LATE_VIDEO_WAIT_MS) } : {}),
          /**
           * The visit is complete when the technician submits it.
           *
           * `completedAt` is what a later inspection's move-in link reads
           * (`resolveLifecycleBaseline`), and it was only ever set by a
           * finalize or by Jobber's own completion -- so with nobody
           * finalizing, a move-in walked in the app was never anybody's
           * baseline. Not set by a "could not get in" report, which closes the
           * visit without walking it and must never become a property's move-in.
           */
          completedAt: new Date(),
          // Stored with the submission, in the same transaction that queues the
          // Jobber completion, because the note to Jobber is read from it.
          ...(servicesReport
            ? {
                servicesReport: servicesReport as unknown as Prisma.InputJsonValue,
                servicesReportedAt: new Date(),
              }
            : {}),
          // The report's closing block, where the technician wrote one. Omitted
          // leaves the office's, and an emptied field clears it.
          ...closingComments(input),
          // Cleared on submission: by now the technician has acted on it, and a
          // reason left standing would reappear as an instruction on work they
          // have already redone.
          reopenReason: null,
        },
        select: technicianInspectionSummarySelect,
      });
      /**
       * The services the technician asked to have booked again go to the
       * office's queue (2026-10-21), from the report as it now stands -- sent
       * with the submission or saved during the job.
       *
       * A submission asking for nothing takes back what is still open: a
       * reopened job resubmitted with everything done, or a visit asked off
       * its day and done on it after all.
       */
      const report = row.servicesReport as unknown as VisitServicesReport | null;
      const toRebook = servicesToReschedule(report);
      if (toRebook.length)
        await openRescheduleRequest(tx, {
          organizationId: user.organizationId,
          inspectionId: id,
          kind: RescheduleRequestKind.SERVICES_NOT_DONE,
          services: toRebook,
          reason: servicesNotDoneReason(report, toRebook),
          requestedById: user.id,
        });
      else
        await withdrawRescheduleRequests(tx, {
          organizationId: user.organizationId,
          inspectionId: id,
          why: 'Submitted with nothing left to book again.',
        });
      /**
       * Jobber is told the visit happened, here rather than only at sign-off.
       *
       * This is the moment the work physically finished. Waiting for an
       * administrator to finalize left the visit open in Jobber for as long as
       * review took, which is exactly when somebody would go and set it by hand
       * — the manual step this integration exists to remove. Jobber's own
       * VISIT_COMPLETE means "this visit occurred", not "the report was
       * approved", so this is also the truer reading of it.
       *
       * `reportOwnerId` is the technician, so the visit's note in Jobber carries
       * the report link. It used to be null and left to the finalizer, and with
       * nobody finalizing no report link ever reached Jobber. The link is live:
       * the report it opens prints the findings the office approves, as it
       * approves them.
       *
       * In the same transaction as the submission, for the same reason
       * finalization is: submitted and "Jobber will be told" commit together.
       * A no-op for anything this app scheduled itself.
       */
      await enqueueJobberCompletion(tx, {
        organizationId: user.organizationId,
        inspectionId: id,
        reportOwnerId: user.id,
      });
      return row;
    });
    try {
      // If every recording finished processing before submission, the
      // inspection is immediately ready for human review.
      await this.mediaProcessing.advanceInspection(id);
    } finally {
      // Whatever advancing did, the submission is committed — so the
      // technician's devices and the office both hear about it.
      this.notifyInspectionChanged(user, id);
      // Tell the office. notifyInspectionChanged above addresses the technician's
      // own devices; nothing reached the administrators, so a submitted
      // inspection sat in the queue until somebody happened to reload.
      const property = updated.propertywareBuilding?.name ?? updated.propertywareUnit?.name ?? null;
      /**
       * Read the technician's day from the trail, now that a visit is finished.
       *
       * The day and not the job: the hours are where the phone was, and the
       * moment Submit was pressed is not one of them. This only brings the
       * timesheet up to date a few minutes sooner than the sweep would.
       *
       * Not awaited, and deliberately. This is the last thing between a
       * technician pressing the button and the screen letting go of them, and
       * the office's standing requirement is that the app is instant -- there
       * are properties waiting. The hours are for somebody reading a timesheet
       * later, so they can arrive a second later too.
       *
       * Nothing here can fail the submission: `recomputeDayAutomatically`
       * reports rather than throws, and the sweep reads the day again in case
       * the handset was still flushing its trail when this ran.
       */
      void this.timeTracking?.recomputeDayAutomatically(user.organizationId, user.id);
      void this.technicianEvents?.publishOrganizationNotification(user.organizationId, {
        kind: 'INSPECTION_SUBMITTED',
        title: 'Inspection submitted',
        // Middot, not an em-dash: this string is rendered verbatim in the console
        // toast, the notification bell and the operating system's own alert.
        body: [
          property,
          `Submitted by ${user.displayName}`,
          sending.length ? `${sending.length === 1 ? '1 video' : `${sending.length} videos`} still sending` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        inspectionId: id,
      });
      if (sending.length)
        void this.prisma.auditLog
          .create({
            data: {
              organizationId: user.organizationId,
              actorUserId: user.id,
              action: 'INSPECTION_SUBMITTED_WITH_VIDEOS_SENDING',
              entityType: 'Inspection',
              entityId: id,
              metadata: { rooms: [...new Set(sending.map((video) => video.room))], videos: sending.length },
            },
          })
          .catch(() => undefined);
    }
    return this.mapInspection(updated, user.id);
  }

  /**
   * The videos End job says are still on their way (2026-11-14): each must be a
   * recording of this inspection whose upload was opened -- the phone opens
   * every one before it asks -- and those already here are not waited for. A
   * key the server has never seen is a video it could never take, so End job
   * is refused rather than waiting a day for nothing.
   */
  private async videosStillSending(inspectionId: string, keys: readonly string[] | undefined) {
    const wanted = [...new Set(keys ?? [])];
    if (!wanted.length) return [];
    const rows = await this.prisma.inspectionMedia.findMany({
      where: { inspectionId, providerMediaId: { in: wanted } },
      select: {
        providerMediaId: true,
        inspectionAreaId: true,
        recordingType: true,
        uploadStatus: true,
        readyAt: true,
        processingStatus: true,
        inspectionArea: { select: { propertyArea: { select: { name: true } } } },
      },
    });
    const unknown = wanted.filter((key) => !rows.some((row) => row.providerMediaId === key));
    if (unknown.length)
      throw new ApplicationError(
        422,
        'VIDEOS_NOT_STARTED',
        `${unknown.length === 1 ? 'A video' : `${unknown.length} videos`} on the phone never started sending. Keep the app open with signal for a moment and try again.`,
        unknown.map((key) => ({ key })),
      );
    // Those already here are not waited for: the same test as `undeliveredVideoWhere`.
    return rows
      .filter(
        (row) =>
          row.uploadStatus !== MediaUploadStatus.UPLOADED &&
          row.readyAt === null &&
          row.processingStatus === MediaProcessingStatus.PENDING,
      )
      .map((row) => ({
        inspectionAreaId: row.inspectionAreaId,
        recordingType: row.recordingType,
        room: row.inspectionArea.propertyArea.name,
      }));
  }

  async property(user: AuthenticatedUser, id: string) {
    const property = await this.prisma.propertywareBuilding.findFirst({
      relationLoadStrategy: 'join',
      where: {
        id,
        organizationId: user.organizationId,
        inspections: {
          some: { assignments: { some: { technicianId: user.id, isCurrent: true } } },
        },
      },
      select: {
        id: true,
        externalId: true,
        externalPortfolioId: true,
        name: true,
        addressLine1: true,
        city: true,
        state: true,
        postalCode: true,
        units: {
          where: { isActive: true },
          orderBy: { name: 'asc' },
          take: 1,
          select: { bedrooms: true, bathrooms: true },
        },
      },
    });
    if (!property)
      throw new ApplicationError(404, 'ASSIGNED_PROPERTY_NOT_FOUND', 'Property was not found.');
    return this.mapProperty(property);
  }

  async floorPlan(user: AuthenticatedUser, propertyId: string) {
    await this.assignedProperty(user, propertyId);
    const plan = await this.prisma.propertyFloorPlan.findFirst({
      where: { propertyId, status: FloorPlanStatus.APPROVED },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        status: true,
        createdAt: true,
      },
    });
    return plan
      ? {
          ...plan,
          createdAt: plan.createdAt.toISOString(),
          contentPath: `/api/v1/technician/floor-plans/${plan.id}/content`,
        }
      : null;
  }

  async floorPlanContent(user: AuthenticatedUser, floorPlanId: string) {
    const plan = await this.prisma.propertyFloorPlan.findFirst({
      where: {
        id: floorPlanId,
        status: FloorPlanStatus.APPROVED,
        property: { organizationId: user.organizationId },
      },
    });
    if (!plan) throw new ApplicationError(404, 'FLOOR_PLAN_NOT_FOUND', 'Floor plan was not found.');
    await this.assignedProperty(user, plan.propertyId);
    return {
      bytes: await this.floorPlanStorage.get(plan.storageKey),
      fileName: plan.fileName,
      mimeType: plan.mimeType,
    };
  }

  async rooms(user: AuthenticatedUser, inspectionId: string) {
    const inspection = await this.assignedInspection(user, inspectionId);
    await this.ensureLockboxArea(user, inspection);
    const rooms = await this.prisma.inspectionArea.findMany({
      relationLoadStrategy: 'join',
      where: { inspectionId },
      select: technicianRoomSelect,
      orderBy: [
        { propertyArea: { floor: { sortOrder: 'asc' } } },
        { propertyArea: { inspectionOrder: 'asc' } },
      ],
      take: 100,
    });
    return inspectedAreas(inspection.inspectionType, rooms).map((room) => this.mapRoom(room));
  }

  /**
   * A back-to-market job booked before the sign, supra and lockbox area was
   * built in (Moses, 2026-10-08) gets it the first time the phone opens it.
   *
   * Only one still to be done -- scheduled or in progress. A submitted or
   * finalized inspection keeps exactly the areas it was walked with. Nothing
   * is added where an area already is one, which includes the ones
   * technicians added by hand before this; and the area cannot be removed
   * (`removeArea`), so this never brings back something somebody took out.
   */
  private async ensureLockboxArea(
    user: AuthenticatedUser,
    inspection: {
      id: string;
      inspectionType: string;
      status: string;
      propertywareBuilding: {
        id: string;
        name: string;
        addressLine1: string | null;
        city: string | null;
        state: string | null;
        postalCode: string | null;
      } | null;
      propertywareUnit: { id: string } | null;
    },
  ) {
    if (inspection.inspectionType !== InspectionType.BACK_TO_MARKET) return;
    if (inspection.status !== InspectionStatus.SCHEDULED && inspection.status !== InspectionStatus.IN_PROGRESS)
      return;
    const building = inspection.propertywareBuilding;
    if (!building) return;
    const hasOne = async (client: Prisma.TransactionClient | PrismaService) => {
      const areas = await client.inspectionArea.findMany({
        where: { inspectionId: inspection.id },
        select: { propertyArea: { select: { name: true } } },
      });
      return includesLockboxArea(areas.map((area) => area.propertyArea));
    };
    if (await hasOne(this.prisma)) return;
    const place = { propertyId: building.id, unitId: inspection.propertywareUnit?.id ?? null };
    await this.prisma.$transaction(async (tx) => {
      // The questions and the property row before the area's lock, the order
      // `insertInspection` writes them in: the other way round, an open and a
      // booking at the same house could each hold what the other waits for.
      await ensureBtmLockboxChecklist(tx, user.organizationId);
      // The area's property row, as `serviceArea` writes it.
      await tx.property.upsert({
        where: { id: building.id },
        update: {},
        create: {
          id: building.id,
          organizationId: user.organizationId,
          name: building.name,
          addressLine1: building.addressLine1 || 'Address not provided',
          city: building.city || 'Not provided',
          state: building.state || 'TX',
          postalCode: building.postalCode || 'Not provided',
        },
      });
      // Looked at again under the area's lock. Two opens of the same job at
      // once -- two phones, a retry, a prefetch racing the screen -- both got
      // past the look above, and the second must find what the first added.
      await lockBtmLockboxArea(tx, place);
      if (await hasOne(tx)) return;
      const propertyAreaId = await btmLockboxPropertyArea(tx, place);
      await tx.inspectionArea.upsert({
        where: { inspectionId_propertyAreaId: { inspectionId: inspection.id, propertyAreaId } },
        create: { inspectionId: inspection.id, propertyAreaId },
        update: {},
      });
    });
  }

  /**
   * Technician-created inspection area (missed room, mislabeled room, or an
   * outdoor/exterior target not on the floor plan). It is created as a DRAFT
   * PropertyArea with source TECHNICIAN — evidence can be captured immediately,
   * but an administrator must still approve it. The technician can never
   * self-approve.
   */
  async createArea(user: AuthenticatedUser, inspectionId: string, input: TechnicianCreateAreaDto) {
    const inspection = await this.assignedInspection(user, inspectionId);
    const building = inspection.propertywareBuilding;
    if (!building)
      throw new ApplicationError(
        422,
        'INSPECTION_HAS_NO_PROPERTY',
        'This inspection is not linked to a property, so an area cannot be added.',
      );
    const buildingId = building.id;
    const unitId = inspection.propertywareUnit?.id ?? null;
    const name = input.name.trim();
    const floorName = input.floorName?.trim() || 'Added areas';

    // Issued together, not one after another.
    //
    // None of these four depends on another's result, but they used to run in
    // series. Every statement is a round trip to a remote pooler costing a few
    // hundred milliseconds, so adding one area took ~14s of almost entirely
    // idle waiting — past the app's 15s request timeout. The technician saw a
    // failure for an area that had in fact been created, and retrying then hit
    // the duplicate check below.
    const [, sameName, highest, existingFloor] = await Promise.all([
      // Bridge the Propertyware building to an internal Property row (shared id).
      this.prisma.property.upsert({
        where: { id: buildingId },
        update: {},
        create: {
          id: buildingId,
          organizationId: user.organizationId,
          name: building.name,
          addressLine1: building.addressLine1 || 'Address not provided',
          city: building.city || 'Not provided',
          state: building.state || 'TX',
          postalCode: building.postalCode || 'Not provided',
        },
      }),
      // Every area of that name on that floor, not the first: one may be on
      // this inspection already and another not, and the retry must win.
      this.prisma.propertyArea.findMany({
        where: {
          propertyId: buildingId,
          unitId,
          name: { equals: name, mode: 'insensitive' },
          floor: { name: { equals: floorName, mode: 'insensitive' } },
        },
        // Whether this area is already part of *this* inspection decides
        // between an idempotent retry and the property's own room; the rest
        // decides whether that room can be walked here.
        select: {
          id: true,
          status: true,
          source: true,
          archivedAt: true,
          inspectionAreas: { where: { inspectionId }, select: { id: true }, take: 1 },
        },
        take: 10,
      }),
      this.prisma.propertyArea.aggregate({
        where: { propertyId: buildingId, unitId },
        _max: { inspectionOrder: true },
      }),
      this.prisma.propertyFloor.findFirst({
        where: { propertyId: buildingId, unitId, name: { equals: floorName, mode: 'insensitive' } },
        select: { id: true },
      }),
    ]);

    // A retry after the first attempt timed out mid-flight. The area exists
    // and is already part of this inspection, so return what was created
    // rather than telling the technician their own area is a duplicate — the
    // same idempotency rule room-video upload already follows.
    const alreadyInThisInspection = sameName.find((area) => area.inspectionAreas.length)?.inspectionAreas[0];
    if (alreadyInThisInspection) {
      const existing = await this.prisma.inspectionArea.findUniqueOrThrow({
        where: { id: alreadyInThisInspection.id },
        select: technicianRoomSelect,
      });
      return this.mapRoom(existing);
    }

    /**
     * The property already has this room; this inspection was not given it.
     *
     * 2607 Plymouth Rock, 2026-12-04: the 11-16 move-out added "Bedroom 3" and
     * "Living room". The 12-04 move-in did not list them, and adding them was
     * refused seven times in two minutes as "already exists on that floor" --
     * a room the technician could not see and was standing in. They got past
     * it as "Bed  3" and "LivingRoom", two more rooms on the property, which
     * the next move-out has to pair with the old names.
     *
     * The room the technician named is the property's own, so it is put on
     * this inspection: its checklist comes with it, and a move-in and move-out
     * that walk it share the room rather than two spellings of it. Only a room
     * any visit could walk -- approved, not set aside, not an HVAC subject
     * (`NON_ROOM_SOURCES`). Anything else is still refused, saying why.
     */
    const propertyRoom = sameName.find(
      (area) =>
        area.status === PropertyAreaStatus.APPROVED &&
        !area.archivedAt &&
        !NON_ROOM_SOURCES.includes(area.source),
    );
    if (propertyRoom) {
      const room = await this.prisma.$transaction(async (tx) => {
        // An upsert, so two phones -- or a retry racing the first attempt --
        // adding the same room end with it on the inspection once.
        const inspectionArea = await tx.inspectionArea.upsert({
          where: { inspectionId_propertyAreaId: { inspectionId, propertyAreaId: propertyRoom.id } },
          create: {
            inspectionId,
            propertyAreaId: propertyRoom.id,
            completionStatus: InspectionAreaCompletionStatus.PENDING,
          },
          update: {},
          select: technicianRoomSelect,
        });
        await tx.auditLog.create({
          data: {
            organizationId: user.organizationId,
            actorUserId: user.id,
            action: 'TECHNICIAN_AREA_ADDED',
            entityType: 'PropertyArea',
            entityId: propertyRoom.id,
            metadata: { inspectionId, environment: input.environment, category: input.category ?? null, propertyRoomReused: true },
          },
        });
        return inspectionArea;
      });
      // Named as the property has it, not as it was typed this time.
      this.announceAreaAdded(user, inspectionId, room.propertyAreaId, room.propertyArea.name, floorName, building);
      return this.mapRoom(room);
    }
    if (sameName.length)
      throw new ApplicationError(
        409,
        'DUPLICATE_AREA',
        `This property already has an area called “${name}” on that floor, but the office has not approved it or has set it aside. Give this one a different name, or ask the office.`,
      );

    const nextOrder = (highest._max.inspectionOrder ?? 0) + 1;

    const floor =
      existingFloor ??
      (await this.prisma.propertyFloor.create({
        data: { propertyId: buildingId, unitId, name: floorName, sortOrder: nextOrder },
        select: { id: true },
      }));

    /**
     * The checklist for the area the technician just described.
     *
     * Resolved before the transaction opens, not while it is held — the
     * generator makes a provider call, and a transaction left open across one
     * would be dropped by the pooler long before it returned.
     *
     * The same generator the floor-plan path uses, so an area surveyed on site
     * gets the same quality of list as one extracted from a plan. Without it
     * the list fell back to the tables applied by room *kind*, and a staircase
     * added in the field was still asked about its doors and locks.
     *
     * Never fatal: every failure inside `generate` yields the table list for
     * that area, so a technician with no signal still gets a checklist.
     *
     * ── WHY THE VISIT TYPE DECIDES WHETHER THE MODEL IS ASKED ────────────────
     *
     * Only a ROOM visit reads a per-area list. An occupied visit reads the
     * organization's short list and an HVAC visit the equipment one — both
     * stored once with a null area — and a lockbox visit reads nothing at all.
     * So on any of those the rows written below are for *later* inspections of
     * this property, not for the technician standing in the room.
     *
     * Which makes the provider call pure latency in front of somebody who will
     * never see its output. An occupied inspection is walked in about fifteen
     * minutes; waiting on a model to describe a closet nobody is going to be
     * asked about is exactly the kind of delay that budget cannot absorb. The
     * deterministic table gives the same rows for free, and an administrator
     * can regenerate a better list later from the console.
     */
    const newArea = { name, category: input.category ?? null, environment: input.environment };
    const visitReadsThisList = checklistKindFor(inspection.inspectionType) === 'ROOM';
    const configuration = visitReadsThisList
      ? await this.aiSettings?.resolve(user.organizationId).catch(() => undefined)
      : undefined;
    const generated = visitReadsThisList
      ? await this.checklistAi?.generate([newArea], configuration ?? undefined)
      : undefined;
    const templateItems: string[] = generated?.items[0]?.length
      ? generated.items[0]
      : checklistTemplateFor(newArea);

    const room = await this.prisma.$transaction(async (tx) => {
      const area = await tx.propertyArea.create({
        data: {
          propertyId: buildingId,
          unitId,
          floorId: floor.id,
          name,
          inspectionOrder: nextOrder,
          isRequired: true,
          source: 'TECHNICIAN',
          // Approved on creation. A technician adding an area is standing in
          // it, which is better evidence of the property's layout than an
          // administrator reading a floor plan from an office — and holding it
          // as a draft meant the area they had just walked into was not part of
          // the property until somebody else agreed it existed.
          //
          // This is a human decision made with the best available information,
          // not an automated one: the area still carries `source: TECHNICIAN`
          // and a TECHNICIAN_AREA_ADDED audit entry naming who added it.
          status: PropertyAreaStatus.APPROVED,
          environment: input.environment,
          category: input.category ?? null,
          notes: input.notes?.trim() || null,
          createdById: user.id,
          // The area arrives with the house-standard checklist already on it,
          // nested into this write rather than issued as a second one.
          //
          // It still has to be atomic with the area: a technician adds a room
          // on site and starts recording it seconds later, so an area that
          // briefly exists without its checklist is a state they would walk
          // into. Nesting keeps that guarantee at one round trip. As a separate
          // createMany it made this transaction five trips to a remote pooler
          // instead of four, which pushed it past Prisma's five-second default
          // and rolled the whole area back.
          checklistItems: {
            createMany: {
              data: templateItems.map((label, index) => ({
                organizationId: user.organizationId,
                /**
                 * Stated, not left to the column default.
                 *
                 * These are room questions whatever visit happened to add the
                 * area, and the reader filters on `kind` — so an implicit
                 * default is a silent bet that the default never changes. It is
                 * also the field that decides whether the technician who just
                 * typed this room sees these rows or the organization's list.
                 */
                kind: AreaChecklistItemKind.ROOM,
                label,
                // Derived from the label, exactly as an administrator-authored
                // item is — the matcher does not care where the words came from.
                keywords: keywordsFromLabel(label),
                sortOrder: index,
                createdById: user.id,
              })),
            },
          },
        },
        select: { id: true },
      });
      const inspectionArea = await tx.inspectionArea.create({
        data: {
          inspectionId,
          propertyAreaId: area.id,
          completionStatus: InspectionAreaCompletionStatus.PENDING,
        },
        // Selected here rather than re-read afterwards: the row was just
        // written inside this transaction, so a second round trip to fetch it
        // back bought nothing but latency.
        select: technicianRoomSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'TECHNICIAN_AREA_ADDED',
          entityType: 'PropertyArea',
          entityId: area.id,
          metadata: {
            inspectionId,
            environment: input.environment,
            category: input.category ?? null,
          },
        },
      });
      return inspectionArea;
    });

    this.announceAreaAdded(user, inspectionId, room.propertyAreaId, name, floorName, building);
    return this.mapRoom(room);
  }

  /** An area a technician put on an inspection, new or the property's own: told to both sides. */
  private announceAreaAdded(
    user: AuthenticatedUser,
    inspectionId: string,
    areaId: string,
    areaName: string,
    floorName: string,
    building: { name: string | null; addressLine1: string | null },
  ) {
    this.notifyInspectionChanged(user, inspectionId);
    // Separately to the organization, because this is the one thing a
    // technician does that the office needs to see as it happens: a property
    // with no floor plan has no areas until someone standing in it adds them,
    // and until now the only way to notice was to reload the page.
    //
    // Best effort, like the technician notification above — the area is already
    // committed, and a realtime failure must not turn a saved area into an
    // error on the handset.
    try {
      this.technicianEvents?.publishAreaAdded(user.organizationId, {
        inspectionId,
        areaId,
        areaName,
        floorName,
        propertyName: building.name ?? building.addressLine1 ?? null,
        technicianName: user.displayName,
      });
    } catch {
      // Deliberately silent; the admin list still refreshes on its own.
    }
  }

  /**
   * The administrator-authored coverage checklist for an assigned area.
   *
   * Scoped through `assignedRoom`, so a technician can only read the checklist
   * of an area they are actually assigned to. Archived items are excluded: a
   * removed item should stop appearing for new work, while inspections that
   * already recorded coverage against it keep their record.
   *
   * An empty list is a normal answer — most areas have no checklist yet, and
   * the app falls back to a generated one rather than showing nothing.
   */
  async roomChecklist(user: AuthenticatedUser, roomId: string) {
    const room = await this.assignedRoom(user, roomId);
    // The sign, supra and lockbox questions exist before they are asked for,
    // including for an area a technician named that by hand on a visit the
    // organization's rows predate. Both are required to submit the area, so
    // an empty list here would leave it impossible to finish.
    if (asksLockboxQuestions(room.inspection.inspectionType, room.propertyArea.name))
      await ensureBtmLockboxChecklist(this.prisma, user.organizationId);
    const [items, responses] = await Promise.all([
      this.prisma.areaChecklistItem.findMany({
        // Filtered by kind, not just by area. An area carries both sets once it
        // is marked as having a unit, and asking the wrong one is the original
        // fault: a technician servicing an air conditioner was handed the room
        // checklist written for the move-in, so the job read "Floor and
        // coverings" while they were standing at a condenser.
        where: {
          /**
           * The HVAC list belongs to the organization, not to an area.
           *
           * An HVAC visit inspects the property's system as one subject and
           * asks the same questions everywhere, so its items are stored once
           * per organization rather than copied onto every property. An
           * occupied visit is organization-wide for a stronger reason still:
           * "Room condition" is the same question in a kitchen and in a
           * hallway. Only the room list is per area.
           */
          ...(checklistItemsAreOrganizationWide(checklistKindFor(room.inspection.inspectionType))
            ? { organizationId: user.organizationId, propertyAreaId: null }
            : { propertyAreaId: room.propertyAreaId }),
          archivedAt: null,
          // A visit whose evidence is the answer asks nothing, and an empty
          // `in` matches no rows — the same result as skipping the query,
          // without the caller having to handle a different shape back.
          ...checklistKindWhere(checklistKindFor(room.inspection.inspectionType)),
          // An HVAC section asks its own section of the list, found by name.
          ...checklistSectionWhere(checklistKindFor(room.inspection.inspectionType), room.propertyArea.name),
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          label: true,
          keywords: true,
          section: true,
          responseType: true,
          unit: true,
          choices: true,
        },
      }),
      this.prisma.inspectionAreaChecklistResponse.findMany({
        where: { inspectionAreaId: roomId },
        select: {
          checklistItemId: true,
          isClean: true,
          isUndamaged: true,
          isWorking: true,
          comment: true,
          numericValue: true,
          textValue: true,
          recordedAt: true,
        },
      }),
    ]);
    const byItem = new Map(responses.map((response) => [response.checklistItemId, response]));
    // Each item carries its own assessment so the app never has to join two
    // lists, and an unassessed item is plainly unassessed rather than absent.
    return items.map((item) => {
      const response = byItem.get(item.id);
      return {
        ...item,
        isClean: response?.isClean ?? null,
        isUndamaged: response?.isUndamaged ?? null,
        isWorking: response?.isWorking ?? null,
        comment: response?.comment ?? null,
        // Decimal over the wire is a string; a number is what a form field
        // wants, and these are all small measurements.
        numericValue: response?.numericValue == null ? null : Number(response.numericValue),
        textValue: response?.textValue ?? null,
        recordedAt: response?.recordedAt?.toISOString() ?? null,
      };
    });
  }

  /**
   * Records how one checklist item was found during this inspection.
   *
   * Three axes plus a comment, mirroring the printed report the office issues.
   * Each is optional and **nullable**: leaving an axis unanswered is a real
   * answer — the existing reports leave rows blank, and storing `false` for
   * "not assessed" would invent a defect nobody observed. Passing `null`
   * clears an axis back to unassessed.
   *
   * Upserts on (area, item), so re-scoring corrects the record rather than
   * stacking a second opinion the report would have to choose between.
   */
  async recordRoomChecklistItem(
    user: AuthenticatedUser,
    roomId: string,
    itemId: string,
    input: {
      isClean?: boolean | null;
      isUndamaged?: boolean | null;
      isWorking?: boolean | null;
      comment?: string | null;
      numericValue?: number | null;
      textValue?: string | null;
      videoTimestampSeconds?: number | null;
    },
  ) {
    const room = await this.assignedRoom(user, roomId);

    // `finalizedAt`, not status alone — the same rule that governs photo
    // deletion. An administrator can reopen a finalized inspection, and a
    // status-only check would reopen the assessments behind a report that has
    // already been closed and possibly shared.
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: room.inspectionId },
      select: { status: true, finalizedAt: true },
    });
    if (
      inspection?.finalizedAt ||
      inspection?.status === InspectionStatus.COMPLETED ||
      inspection?.status === InspectionStatus.CANCELLED
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'The checklist cannot be changed after the inspection is finalized.',
      );

    /**
     * The item has to belong to *this* area, or to the organization.
     *
     * Without the first, a technician could score an item from another property
     * entirely and the report would show an assessment against a room nobody
     * inspected.
     *
     * The second half is not optional: the HVAC and occupied checklists are
     * stored once per organization with a null area, because they ask the same
     * questions of every system, and of every room, in the portfolio.
     * `roomChecklist` was taught that and this was not, so an HVAC technician
     * could see all sixty items and record none of them — every write answered
     * 404.
     */
    const kind = checklistKindFor(room.inspection.inspectionType);
    const scope = checklistItemsAreOrganizationWide(kind)
      ? {
          organizationId: user.organizationId,
          propertyAreaId: null,
          // An HVAC section answers its own items, not the Attic's in the Filters.
          ...checklistSectionWhere(kind, room.propertyArea.name),
        }
      : { propertyAreaId: room.propertyAreaId };
    /**
     * An answer given offline names the item by its label, not its id.
     *
     * The handset falls back to a generated checklist for an area whose real
     * one it has never fetched — a technician who reaches a property with no
     * signal and opens a room for the first time — and that fallback uses the
     * label as the id, deliberately, so a locally ticked item keeps its meaning
     * if the real items arrive mid-walkthrough.
     *
     * Answering one then sent `PUT .../checklist/Room%20condition`. Nothing
     * here could match it: `id` is a uuid column, so the lookup did not merely
     * miss, it failed. And because the write is queued when the network is
     * gone, the answer was held on the device and then rejected on every replay
     * until it ran out of attempts — lost quietly, which is the one outcome the
     * queue exists to prevent.
     *
     * Resolving by label is not a second identity invented here. The database
     * already treats it as one: `(propertyAreaId, kind, label)` is unique, and
     * so is `(organizationId, kind, label)` where the area is null. This looks
     * up the same row by the other key it already has.
     *
     * `kind` is part of the match, so a label shared between an occupied
     * question and a room item cannot cross over.
     */
    const identity = UUID_PATTERN.test(itemId)
      ? { id: itemId }
      : // A visit with no checklist has no label to resolve either — NONE is
        // not a member of the stored enum, and a lockbox job genuinely has
        // nothing to score.
        kind === 'NONE'
        ? null
        : { label: itemId, kind: kind as AreaChecklistItemKind };
    const item = identity
      ? await this.prisma.areaChecklistItem.findFirst({
          where: { ...identity, archivedAt: null, ...scope },
          select: { id: true, responseType: true, choices: true, section: true },
        })
      : null;
    if (!item)
      throw new ApplicationError(
        404,
        'CHECKLIST_ITEM_NOT_FOUND',
        'That checklist item does not belong to this area.',
      );

    /**
     * A choice has to be one of the offered ones -- each of them, where several
     * can be ticked.
     *
     * Cheap to check and expensive to skip: the value is printed on the report
     * verbatim, so anything accepted here is something a reader will later
     * believe. Every other field is free-form by design and is not policed.
     *
     * The occupied condition questions are checkboxes since 2026-09-15 ("Clean,
     * Needs attention"), stored in the order the question offers them; every
     * other choice is still exactly one option -- the sign, supra and lockbox
     * questions too, which share the occupied list in their own section: a
     * lockbox is not "Yes, No".
     */
    const answered = input.textValue?.trim() || null;
    const ticksSeveral = item.responseType === 'CHOICE' && kind === 'OCCUPIED' && !item.section;
    const picked =
      item.responseType === 'CHOICE' && answered
        ? ticksSeveral
          ? choicesInAnswer(answered)
          : [answered]
        : [];
    if (picked.some((choice) => !item.choices.includes(choice)))
      throw new ApplicationError(
        422,
        'CHECKLIST_CHOICE_INVALID',
        'That is not one of the options for this checklist item.',
        [{ offered: item.choices }],
      );
    const textValue = ticksSeveral ? answerWithChoices(picked, item.choices) : answered;

    const comment = input.comment?.trim() || null;
    const values = {
      isClean: input.isClean ?? null,
      isUndamaged: input.isUndamaged ?? null,
      isWorking: input.isWorking ?? null,
      comment,
      // Undefined and null both mean "not answered" here, the same as the three
      // flags above: sending null clears a reading rather than storing a zero,
      // and a measured 0 degrees is still a number and survives.
      numericValue: input.numericValue ?? null,
      textValue,
      videoTimestampSeconds: input.videoTimestampSeconds ?? null,
    };
    const response = await this.prisma.inspectionAreaChecklistResponse.upsert({
      where: {
        // `item.id`, never the parameter: an answer that arrived by label has
        // to land on the same row a later answer by id would, or the report
        // shows the same question answered twice.
        inspectionAreaId_checklistItemId: { inspectionAreaId: roomId, checklistItemId: item.id },
      },
      create: {
        organizationId: user.organizationId,
        inspectionAreaId: roomId,
        checklistItemId: item.id,
        recordedById: user.id,
        ...values,
      },
      // The technician's answer, including one over the AI's narration pre-fill.
      update: { recordedById: user.id, recordedAt: new Date(), source: 'PERSON', ...values },
      select: {
        checklistItemId: true,
        isClean: true,
        isUndamaged: true,
        isWorking: true,
        comment: true,
        numericValue: true,
        textValue: true,
        recordedAt: true,
        videoTimestampSeconds: true,
      },
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return {
      ...response,
      // Prisma hands back a Decimal, which serialises as a string. The client
      // put a number in and gets a number back.
      numericValue: response.numericValue == null ? null : Number(response.numericValue),
      recordedAt: response.recordedAt.toISOString(),
    };
  }

  /**
   * What the office has asked this technician to go back and capture.
   *
   * Open requests only. A resolved or withdrawn request is history the field
   * does not need, and showing it would leave a technician unsure whether it is
   * still outstanding.
   *
   * The checklist item labels are resolved here rather than sent as ids: the
   * request says "Walls and ceilings", not a uuid the app would have to join
   * against a list it may not have loaded.
   */
  /**
   * Every open evidence request across the technician's current assignments.
   *
   * The per-inspection route below answers "what does this inspection still
   * want"; this answers "is anyone waiting on me", which is the question a
   * technician has when they are not already inside an inspection. Without it
   * an outstanding request is invisible until they happen to open the right
   * area, and the request exists precisely because the office needs them to go
   * somewhere they were not otherwise going.
   *
   * Scoped by the assignment, not by the inspection id: `isCurrent` matters, so
   * a reassigned inspection stops appearing for the previous technician the
   * moment it moves.
   */
  async openEvidenceRequests(user: AuthenticatedUser) {
    const requests = await this.prisma.areaEvidenceRequest.findMany({
      where: {
        status: EvidenceRequestStatus.OPEN,
        inspection: {
          assignments: { some: { technicianId: user.id, isCurrent: true } },
          /**
           * Every job but a cancelled one, a completed job included (the
           * office, 2026-12-12). A request no longer sends the job back, so
           * the job it is about is usually submitted or completed, and this
           * list is the only place the technician meets it. It used to leave
           * completed jobs out, when asking reopened them.
           */
          status: visibleStatuses,
        },
      },
      // Oldest first: the one that has been waiting longest is the one to do.
      orderBy: { requestedAt: 'asc' },
      select: {
        id: true,
        inspectionId: true,
        inspectionAreaId: true,
        note: true,
        requestedAt: true,
        inspectionArea: { select: { propertyArea: { select: { name: true } } } },
        inspection: {
          select: {
            propertywareBuilding: { select: { name: true } },
            propertywareUnit: { select: { name: true } },
          },
        },
      },
    });
    return requests.map((request) => ({
      id: request.id,
      inspectionId: request.inspectionId,
      roomId: request.inspectionAreaId,
      roomName: request.inspectionArea.propertyArea.name,
      // The property, because this list is read outside any one inspection and
      // an area name alone does not say which building to drive to.
      propertyName: request.inspection.propertywareBuilding?.name ?? 'Property',
      unitName: request.inspection.propertywareUnit?.name ?? null,
      note: request.note,
      requestedAt: request.requestedAt.toISOString(),
    }));
  }

  async evidenceRequests(user: AuthenticatedUser, inspectionId: string) {
    await this.assignedInspection(user, inspectionId);
    const requests = await this.prisma.areaEvidenceRequest.findMany({
      where: { inspectionId, status: EvidenceRequestStatus.OPEN },
      orderBy: { requestedAt: 'asc' },
      select: {
        id: true,
        inspectionAreaId: true,
        checklistItemIds: true,
        note: true,
        requestedAt: true,
        inspectionArea: { select: { propertyArea: { select: { name: true } } } },
      },
    });
    const itemIds = [...new Set(requests.flatMap((request) => request.checklistItemIds))];
    const labels = itemIds.length
      ? new Map(
          (
            await this.prisma.areaChecklistItem.findMany({
              where: { id: { in: itemIds } },
              select: { id: true, label: true },
            })
          ).map((item) => [item.id, item.label]),
        )
      : new Map<string, string>();
    return requests.map((request) => ({
      id: request.id,
      roomId: request.inspectionAreaId,
      roomName: request.inspectionArea.propertyArea.name,
      note: request.note,
      requestedAt: request.requestedAt.toISOString(),
      // An empty list means the whole area, which the app words differently.
      items: request.checklistItemIds
        .map((id) => labels.get(id))
        .filter((label): label is string => Boolean(label)),
    }));
  }

  /**
   * Marks a request satisfied.
   *
   * The technician's own call, not inferred from a new upload arriving: only
   * they know whether what they just captured is what was actually asked for,
   * and auto-resolving on any new evidence would quietly close requests that
   * were never addressed.
   */
  async resolveEvidenceRequest(user: AuthenticatedUser, requestId: string) {
    const request = await this.prisma.areaEvidenceRequest.findFirst({
      where: {
        id: requestId,
        status: EvidenceRequestStatus.OPEN,
        inspection: {
          organizationId: user.organizationId,
          assignments: { some: { technicianId: user.id, isCurrent: true } },
        },
      },
      select: { id: true, inspectionId: true },
    });
    if (!request)
      throw new ApplicationError(
        404,
        'EVIDENCE_REQUEST_NOT_FOUND',
        'That request was not found, or is no longer open.',
      );
    await this.prisma.areaEvidenceRequest.update({
      where: { id: requestId },
      data: {
        status: EvidenceRequestStatus.RESOLVED,
        resolvedById: user.id,
        resolvedAt: new Date(),
      },
    });
    // On the job's history beside the office's asking: on a job already
    // submitted, this is the only trace of when its late evidence was called done.
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action: 'INSPECTION_EVIDENCE_REQUEST_RESOLVED',
        entityType: 'Inspection',
        entityId: request.inspectionId,
        metadata: { requestId },
      },
    });
    this.notifyInspectionChanged(user, request.inspectionId);
    return { id: requestId, status: 'RESOLVED' as const };
  }

  /**
   * Corrects an area the technician added themselves.
   *
   * Scoped to `source: TECHNICIAN` and their own `createdById`, which is the
   * whole point of the rule: a technician fixing a name they just mistyped is a
   * different act from rewriting the property's layout. Areas that came from a
   * floor plan are the office's catalog record and are reused by every future
   * inspection of that property, so renaming one here would silently change
   * work nobody in this inspection is responsible for.
   *
   * Name, environment, category and notes only. `isRequired` and
   * `inspectionOrder` are scheduling decisions the office makes, not
   * observations from the field.
   */
  async updateArea(
    user: AuthenticatedUser,
    roomId: string,
    input: {
      name?: string;
      environment?: AreaEnvironment;
      category?: AreaCategory | null;
      notes?: string;
    },
  ) {
    const room = await this.assignedRoom(user, roomId);

    // `finalizedAt`, not status alone — the same rule that governs photo
    // deletion and checklist scoring. A reopen must not reopen the naming of
    // areas behind a report that has already been closed and possibly shared.
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: room.inspectionId },
      select: { status: true, finalizedAt: true },
    });
    if (
      inspection?.finalizedAt ||
      inspection?.status === InspectionStatus.COMPLETED ||
      inspection?.status === InspectionStatus.CANCELLED
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'Areas cannot be changed after the inspection is finalized.',
      );

    const area = await this.prisma.propertyArea.findFirst({
      where: { id: room.propertyAreaId, source: 'TECHNICIAN', createdById: user.id },
      select: { id: true },
    });
    if (!area)
      throw new ApplicationError(
        403,
        'AREA_NOT_EDITABLE',
        'Only an area you added can be changed here. Ask the office to change the others.',
      );

    const name = input.name?.trim();
    await this.prisma.propertyArea.update({
      where: { id: area.id },
      data: {
        ...(name ? { name } : {}),
        ...(input.environment ? { environment: input.environment } : {}),
        // Explicit null clears the category; absent leaves it alone.
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.notes !== undefined ? { notes: input.notes.trim() || null } : {}),
      },
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action: 'TECHNICIAN_AREA_UPDATED',
        entityType: 'PropertyArea',
        entityId: area.id,
        metadata: { inspectionId: room.inspectionId, name: name ?? null },
      },
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return this.mapRoom(await this.assignedRoom(user, roomId));
  }

  /**
   * Takes an area off this inspection, at the request of the person standing
   * in the property.
   *
   * The symmetric half of `createArea`. That method approves a
   * technician-added area on sight, reasoning that somebody standing in a room
   * is better evidence of the layout than an administrator reading a plan in an
   * office. The same is true of a room that is not there: a standard-template
   * layout offers Bedroom 3 to every property, and on a two-bedroom house that
   * is a room the technician would otherwise skip on every visit for ever.
   *
   * Every inspection type, deliberately — a move-out is as capable of listing a
   * room the property does not have as an occupied visit is.
   *
   * ── WHAT THIS WILL NOT DO ────────────────────────────────────────────────
   *
   * Remove an area holding anything. A recording, a photograph, a finding or a
   * scored checklist item all mean somebody has already recorded evidence
   * against this room, and deleting it would destroy that work — including the
   * technician's own. Skipping exists for "cannot inspect this"; removal is for
   * "this is not a room here", and the two must not be reachable from the same
   * mistake.
   *
   * Nor does it touch a layout somebody surveyed. The property's `PropertyArea`
   * survives unless it is a `STANDARD_TEMPLATE` guess that nothing else refers
   * to any more — in which case it is archived, because otherwise the same
   * invented room returns on the next visit and the technician removes it
   * again. An imported or extracted layout is a record; this is a correction to
   * this walkthrough, and the office keeps the last word on the plan.
   */
  async removeArea(user: AuthenticatedUser, roomId: string) {
    const room = await this.assignedRoom(user, roomId);

    // `finalizedAt`, not status alone — the same rule as renaming an area and
    // deleting a photo. A reopen must not reopen the shape of an inspection
    // behind a report that has been closed and possibly shared.
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: room.inspectionId },
      select: { status: true, finalizedAt: true, inspectionType: true },
    });
    if (
      inspection?.finalizedAt ||
      inspection?.status === InspectionStatus.COMPLETED ||
      inspection?.status === InspectionStatus.CANCELLED
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'Areas cannot be changed after the inspection is finalized.',
      );

    // Every back-to-market visit ends here (Moses, 2026-10-08). Skipping it,
    // with a reason, stays possible; taking it off the visit does not.
    if (inspection?.inspectionType === InspectionType.BACK_TO_MARKET && isBtmLockboxArea(room.propertyArea.name))
      throw new ApplicationError(
        409,
        'LOCKBOX_AREA_REQUIRED',
        'The sign, supra and lockbox area is part of every back-to-market inspection. Skip it with a reason instead.',
      );

    /**
     * Findings are counted by `propertyAreaId`, not `inspectionAreaId`.
     *
     * `InspectionFinding` has no link to the inspection *area* — it points at
     * the property area and the inspection separately. Counting the wrong one
     * would report zero for a room full of findings and delete it.
     */
    const [recordings, photographs, findings, answers] = await Promise.all([
      this.prisma.inspectionMedia.count({ where: { inspectionAreaId: roomId } }),
      this.prisma.inspectionPhoto.count({ where: { inspectionAreaId: roomId } }),
      this.prisma.inspectionFinding.count({
        where: { inspectionId: room.inspectionId, propertyAreaId: room.propertyAreaId },
      }),
      this.prisma.inspectionAreaChecklistResponse.count({ where: { inspectionAreaId: roomId } }),
    ]);
    if (recordings || photographs || findings || answers)
      throw new ApplicationError(
        409,
        'AREA_HAS_EVIDENCE',
        'This area already has evidence recorded against it. Skip it instead, or ask the office to remove it.',
      );

    const areaName = room.propertyArea.name;
    await this.prisma.$transaction(async (tx) => {
      // Status history and upload sessions restrict rather than cascade, so
      // they are cleared explicitly — the same order the report import uses
      // when it drops a room a report did not mention.
      await tx.inspectionAreaStatusHistory.deleteMany({ where: { inspectionAreaId: roomId } });
      await tx.mediaUploadSession.deleteMany({ where: { inspectionAreaId: roomId } });
      await tx.inspectionArea.delete({ where: { id: roomId } });

      /**
       * Archive the guess, once nothing points at it.
       *
       * Only a `STANDARD_TEMPLATE` row, and only when no other inspection still
       * holds it — `AREA_IN_USE` exists to stop a layout being pulled out from
       * under a visit somebody is walking. Archived rather than deleted so the
       * office can see what was corrected and put it back.
       */
      const remaining = await tx.inspectionArea.count({
        where: { propertyAreaId: room.propertyAreaId },
      });
      if (!remaining)
        await tx.propertyArea.updateMany({
          where: {
            id: room.propertyAreaId,
            source: STANDARD_LAYOUT_SOURCE,
            archivedAt: null,
          },
          data: { archivedAt: new Date() },
        });

      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'TECHNICIAN_AREA_REMOVED',
          entityType: 'InspectionArea',
          entityId: roomId,
          metadata: {
            inspectionId: room.inspectionId,
            propertyAreaId: room.propertyAreaId,
            name: areaName,
            /**
             * A move-in and a move-out are compared area by area, and an area
             * missing from one end drops out of the comparison silently. The
             * removal is still allowed — the technician is the one who can see
             * the room — but the record has to say the comparison changed, the
             * same flag the admin add-areas route writes.
             */
            comparisonAffected: inspectionRequiresEveryArea(inspection?.inspectionType),
          },
        },
      });
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return { id: roomId, removed: true, name: areaName };
  }

  async room(user: AuthenticatedUser, id: string) {
    const room = await this.assignedRoom(user, id);
    return this.mapRoom(room);
  }

  async updateRoomNote(user: AuthenticatedUser, id: string, note: string) {
    await this.assignedRoom(user, id);
    const room = await this.prisma.inspectionArea.update({
      where: { id },
      data: { technicianNote: note.trim() || null },
      select: technicianRoomSelect,
    });
    return this.mapRoom(room);
  }

  /**
   * The technician's attestation that the AI's narrative summary for this area
   * matches the walkthrough they performed.
   *
   * This is **not** finding review. A technician cannot approve, reject or edit
   * an AI finding — that is an administrator decision, enforced here by writing
   * only to the area's own confirmation columns and never touching
   * `InspectionFinding.reviewStatus`/`reviewedById`. The claim recorded is the
   * weaker one the technician is actually positioned to make: they were in the
   * room, and this describes it.
   *
   * Refuses when no summary exists yet: confirming nothing is not a statement
   * about anything, and a stored confirmation that predates the summary would
   * later read as though a human had vouched for text they never saw.
   *
   * Idempotent — re-confirming keeps the original timestamp, so the record
   * continues to say when the technician actually read it.
   */
  async confirmRoomSummary(user: AuthenticatedUser, id: string) {
    const existing = await this.assignedRoom(user, id);

    const summary = await this.prisma.inspectionFinding.findFirst({
      where: {
        inspectionId: existing.inspectionId,
        propertyAreaId: existing.propertyAreaId,
        ...ROOM_SUMMARY_WHERE,
      },
      select: { id: true },
    });
    if (!summary)
      throw new ApplicationError(
        409,
        'ROOM_SUMMARY_NOT_READY',
        'This area has no AI summary to confirm yet.',
      );

    if (existing.summaryConfirmedAt) return this.mapRoom(existing);

    const room = await this.prisma.inspectionArea.update({
      where: { id },
      data: { summaryConfirmedAt: new Date(), summaryConfirmedById: user.id },
      select: technicianRoomSelect,
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action: 'TECHNICIAN_SUMMARY_CONFIRMED',
        entityType: 'InspectionArea',
        entityId: id,
        metadata: { inspectionId: existing.inspectionId, findingId: summary.id },
      },
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return this.mapRoom(room);
  }

  async skipRoom(user: AuthenticatedUser, id: string, reason?: string) {
    await this.assignedRoom(user, id);
    const room = await this.prisma.inspectionArea.update({
      where: { id },
      data: {
        completionStatus: InspectionAreaCompletionStatus.SKIPPED,
        // Null rather than an empty string when nothing was written. A reader
        // has to be able to tell "no reason given" from "a reason that is
        // blank", and every consumer already handles the null: the column has
        // always been nullable, and completing a room clears it the same way.
        skipReason: reason?.trim() || null,
        completedAt: new Date(),
      },
      select: technicianRoomSelect,
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return this.mapRoom(room);
  }

  async completeRoom(user: AuthenticatedUser, id: string) {
    const existing = await this.assignedRoom(user, id);
    await this.assertHvacSectionAnswered(user, existing);
    await this.assertLockboxAnswered(user, existing);
    let hasRecording = existing.media.some(
      (item) => item.uploadStatus === MediaUploadStatus.UPLOADED,
    );
    /**
     * An occupied area may be finished with a photograph instead of a video.
     *
     * The rule is `inspectionRequiresAreaRecording`, shared with the handset's
     * completion gate. It has to be, because it was previously stated only on
     * the handset: #148 taught the gate that an occupied area needs a
     * photograph *or* a recording, and this method went on demanding an
     * uploaded video for every type. The two disagreed in the worst direction —
     * Mark Complete looked enabled, and the request behind it answered 409. A
     * technician has no way to read that as anything but a broken app.
     *
     * Evidence is still required either way. The photograph count is only
     * queried when the type allows one, so a move-out costs exactly the
     * round trips it did before.
     */
    const photoCount =
      hasRecording || inspectionRequiresAreaRecording(existing.inspection.inspectionType)
        ? 0
        : await this.prisma.inspectionPhoto.count({ where: { inspectionAreaId: id } });
    // Asked only on the way to a refusal, so an area that already qualifies
    // costs exactly the round trips it did before.
    if (!hasRecording && photoCount === 0) hasRecording = await this.confirmAreaRecording(id);
    if (!hasRecording && photoCount === 0)
      throw inspectionRequiresAreaRecording(existing.inspection.inspectionType)
        ? new ApplicationError(
            409,
            'ROOM_VIDEO_REQUIRED',
            'A confirmed uploaded video is required before completing this room.',
          )
        : // Named separately because the fix is different: on an occupied area
          // the technician does not need to go back and film, only to take a
          // photograph — or to skip the room, which is the honest answer when
          // there was nothing to capture.
          new ApplicationError(
            409,
            'ROOM_EVIDENCE_REQUIRED',
            'Photograph this room or record a walkthrough before completing it. Skip it if there was nothing to capture.',
          );
    const room = await this.prisma.inspectionArea.update({
      where: { id },
      data: {
        completionStatus: InspectionAreaCompletionStatus.COMPLETED,
        completedAt: new Date(),
        skipReason: null,
      },
      select: technicianRoomSelect,
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return this.mapRoom(room);
  }

  /**
   * Whether the area holds a recording that has arrived, asking Cloudflare when
   * our own row has not heard yet.
   *
   * A recording is marked uploaded by Cloudflare's webhook, and Cloudflare sends
   * that only once its encode is finished -- minutes after the phone sent the
   * last byte of a long walkthrough. Every Submit Evidence in that window was
   * refused "a confirmed uploaded video is required" (the error log, 2026-10-01:
   * one technician five times in half an hour), for a video that was already
   * safely there. Cloudflare holding the bytes is the confirmation the rule asks
   * for, and the webhook takes it the same way (`applyWebhook`); only the upload
   * is recorded here, so the webhook still stamps readiness and starts the
   * analysis when it comes.
   *
   * Every recording of the area, not only the newest: `technicianRoomSelect`
   * reads one, so a walkthrough already uploaded was refused as missing while a
   * newer additional clip was still on its way.
   */
  private async confirmAreaRecording(areaId: string): Promise<boolean> {
    const recordings = await this.prisma.inspectionMedia.findMany({
      where: { inspectionAreaId: areaId, ...LIVE_RECORDING },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, uploadStatus: true, streamUid: true },
    });
    if (recordings.some((recording) => recording.uploadStatus === MediaUploadStatus.UPLOADED))
      return true;
    if (!this.stream) return false;
    for (const recording of recordings) {
      if (!recording.streamUid || recording.uploadStatus === MediaUploadStatus.FAILED) continue;
      // Unconfigured, unreachable or unknown all leave the answer as it was.
      const video = await this.stream.getVideo(recording.streamUid).catch(() => null);
      if (!video || !STREAM_STATES_HOLDING_THE_BYTES.has(video.state)) continue;
      await this.prisma.inspectionMedia.update({
        where: { id: recording.id },
        data: { uploadStatus: MediaUploadStatus.UPLOADED, uploadedAt: new Date() },
      });
      this.logger.log({
        event: 'room_recording_confirmed_with_stream',
        mediaId: recording.id,
        streamUid: recording.streamUid,
        state: video.state,
      });
      return true;
    }
    return false;
  }

  /**
   * Change Evidence: a submitted area back to work, as though it had not been
   * submitted (the office, 2026-09-30: "it's as if the first time we are doing
   * the inspection").
   *
   * PENDING, not a status of its own. Nothing else about the area changes --
   * its evidence stays until new evidence replaces it (`replaceRoomEvidence`) --
   * and the technician submits it again as ever. Only while the job is being
   * worked: a job already submitted, or finalized, is the office's to reopen,
   * and its evidence is frozen (`finalizedAt`). An area that is not completed
   * is answered as it is, so a replayed reopen is harmless.
   */
  async reopenRoom(user: AuthenticatedUser, id: string) {
    const existing = await this.assignedRoom(user, id);
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: existing.inspectionId },
      select: { status: true, finalizedAt: true },
    });
    if (inspection?.status !== InspectionStatus.IN_PROGRESS || inspection.finalizedAt)
      throw new ApplicationError(
        409,
        'AREA_NOT_REOPENABLE',
        'This job has been submitted, so its areas can no longer be changed. Ask the office to reopen it.',
      );
    if (existing.completionStatus !== InspectionAreaCompletionStatus.COMPLETED) return this.mapRoom(existing);

    const room = await this.prisma.inspectionArea.update({
      where: { id },
      data: { completionStatus: InspectionAreaCompletionStatus.PENDING, completedAt: null },
      select: technicianRoomSelect,
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action: 'TECHNICIAN_AREA_REOPENED',
        entityType: 'InspectionArea',
        entityId: id,
        metadata: { inspectionId: existing.inspectionId },
      },
    });
    this.notifyInspectionChanged(user, room.inspectionId);
    return this.mapRoom(room);
  }

  /**
   * A changed area's old photographs, removed now that new evidence replaces
   * them (the office, 2026-09-30: "the old evidence should be removed and be
   * replace with the new ones").
   *
   * The handset names them -- the area's photographs as they stood when Change
   * Evidence was pressed, by its own key and by the server's id -- and sends
   * this when the first new photograph is taken or picked. Only this area's,
   * only the technician's own (the same rule as deleting one), and never once
   * the inspection is finalized: its evidence is frozen. Idempotent: a
   * photograph already gone is simply not found again. Audited, because it
   * destroys evidence.
   */
  async replaceRoomEvidence(
    user: AuthenticatedUser,
    id: string,
    input: { photoKeys?: string[]; photoIds?: string[] },
  ) {
    const room = await this.assignedRoom(user, id);
    const inspection = await this.prisma.inspection.findUnique({
      where: { id: room.inspectionId },
      select: { status: true, finalizedAt: true },
    });
    if (
      inspection?.finalizedAt ||
      inspection?.status === InspectionStatus.COMPLETED ||
      inspection?.status === InspectionStatus.CANCELLED
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'Photos cannot be replaced after the inspection is finalized.',
      );
    const keys = [...new Set(input.photoKeys ?? [])];
    const ids = [...new Set(input.photoIds ?? [])].filter((photoId) => UUID_PATTERN.test(photoId));
    if (!keys.length && !ids.length) return { deleted: 0 };

    const photos = await this.prisma.inspectionPhoto.findMany({
      where: {
        inspectionAreaId: id,
        capturedById: user.id,
        OR: [
          ...(keys.length ? [{ idempotencyKey: { in: keys } }] : []),
          ...(ids.length ? [{ id: { in: ids } }] : []),
        ],
      },
      select: { id: true, storageKey: true },
    });
    if (!photos.length) return { deleted: 0 };

    await this.prisma.$transaction(async (tx) => {
      await tx.inspectionPhoto.deleteMany({ where: { id: { in: photos.map((photo) => photo.id) } } });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'TECHNICIAN_AREA_EVIDENCE_REPLACED',
          entityType: 'InspectionArea',
          entityId: id,
          metadata: { inspectionId: room.inspectionId, deletedPhotoIds: photos.map((photo) => photo.id) },
        },
      });
    });
    // After the rows: a stored object with no row is waste, a row with no object is a broken report.
    await Promise.all(photos.map((photo) => this.mediaStorage.delete(photo.storageKey).catch(() => undefined)));
    this.notifyInspectionChanged(user, room.inspectionId);
    return { deleted: photos.length };
  }

  /**
   * An HVAC section is finished with every item scored, or said why not.
   *
   * The office's rule for its HVAC report (2026-09-16): each row Clean,
   * Undamaged and Working, or a comment where the property does not have the
   * thing -- the report's own "Dont have". Readings are never required. The
   * same shared rule gates the handset's Mark Complete, so the two cannot
   * disagree about one area.
   *
   * Only for an area that is one of the report's sections. The single "HVAC
   * System" area of an older inspection keeps finishing as it did.
   */
  private async assertHvacSectionAnswered(
    user: AuthenticatedUser,
    room: { id: string; inspection: { inspectionType: string }; propertyArea: { name: string } },
  ) {
    const section = room.inspection.inspectionType === InspectionType.HVAC ? hvacSectionOf(room.propertyArea.name) : null;
    if (!section) return;
    const [items, responses] = await Promise.all([
      this.prisma.areaChecklistItem.findMany({
        where: {
          organizationId: user.organizationId,
          propertyAreaId: null,
          kind: AreaChecklistItemKind.AIR_CONDITIONING,
          section,
          archivedAt: null,
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, label: true, responseType: true },
      }),
      this.prisma.inspectionAreaChecklistResponse.findMany({
        where: { inspectionAreaId: room.id },
        select: { checklistItemId: true, isClean: true, isUndamaged: true, isWorking: true, comment: true },
      }),
    ]);
    const byItem = new Map(responses.map((response) => [response.checklistItemId, response]));
    const unanswered = hvacUnansweredItems(items, (item) => byItem.get(item.id));
    if (unanswered.length)
      throw new ApplicationError(
        409,
        'HVAC_CHECKLIST_INCOMPLETE',
        hvacUnansweredMessage(unanswered.map((item) => item.label)),
        [{ unanswered: unanswered.map((item) => item.label) }],
      );
  }

  /**
   * The sign, supra and lockbox area is finished with both its questions
   * answered (the office, 2026-10-08) -- the notes stay optional. The same
   * shared rule gates the handset's Submit, so the two cannot disagree.
   */
  private async assertLockboxAnswered(user: AuthenticatedUser, room: {
    id: string;
    inspection: { inspectionType: string };
    propertyArea: { name: string };
  }) {
    if (!asksLockboxQuestions(room.inspection.inspectionType, room.propertyArea.name)) return;
    const [questions, responses] = await Promise.all([
      this.prisma.areaChecklistItem.count({
        where: {
          organizationId: user.organizationId,
          propertyAreaId: null,
          kind: AreaChecklistItemKind.OCCUPIED,
          section: BTM_LOCKBOX_SECTION,
          archivedAt: null,
        },
      }),
      this.prisma.inspectionAreaChecklistResponse.findMany({
        where: {
          inspectionAreaId: room.id,
          checklistItem: { kind: AreaChecklistItemKind.OCCUPIED, section: BTM_LOCKBOX_SECTION },
        },
        select: { textValue: true, checklistItem: { select: { label: true } } },
      }),
    ]);
    // Nothing was ever asked here -- no rows for this organization yet -- so
    // nothing can be owed. Refusing would leave the area impossible to finish.
    if (!questions) return;
    const unanswered = unansweredLockboxQuestions(
      responses.map((response) => ({ label: response.checklistItem.label, textValue: response.textValue })),
    );
    if (unanswered.length)
      throw new ApplicationError(
        409,
        'LOCKBOX_QUESTIONS_UNANSWERED',
        lockboxUnansweredMessage(unanswered),
        [{ unanswered }],
      );
  }

  async media(user: AuthenticatedUser, roomId: string) {
    await this.assignedRoom(user, roomId);
    return this.prisma.inspectionMedia.findMany({
      where: { inspectionAreaId: roomId, technicianId: user.id, ...LIVE_RECORDING },
      // Primary walkthrough first, then additional labeled clips.
      orderBy: [{ recordingType: 'asc' }, { createdAt: 'desc' }],
      take: 100,
      select: {
        id: true,
        inspectionId: true,
        inspectionAreaId: true,
        durationSeconds: true,
        recordingType: true,
        label: true,
        category: true,
        createdAt: true,
      },
    });
  }

  async uploadRoomMedia(
    user: AuthenticatedUser,
    roomId: string,
    dto: TechnicianMediaUploadDto,
    file?: UploadedRoomVideo,
  ) {
    try {
      if (!file)
        throw new ApplicationError(400, 'ROOM_VIDEO_FILE_REQUIRED', 'A video file is required.');
      if (!allowedVideoMimeTypes.has(file.mimetype))
        throw new ApplicationError(
          415,
          'ROOM_VIDEO_TYPE_UNSUPPORTED',
          'Only room-video recordings (mp4, mov, webm) can be uploaded.',
        );
      const area = await this.prisma.inspectionArea.findFirst({
        relationLoadStrategy: 'join',
        where: {
          id: roomId,
          inspection: {
            organizationId: user.organizationId,
            status: visibleStatuses,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
        select: {
          id: true,
          inspectionId: true,
          completionStatus: true,
          inspection: {
            select: {
              organizationId: true,
              propertyId: true,
              propertywareBuilding: { select: { addressLine1: true } },
            },
          },
          propertyArea: { select: { name: true } },
          media: {
            select: { id: true, providerMediaId: true, storageKey: true, recordingType: true },
          },
        },
      });
      if (!area)
        throw new ApplicationError(404, 'ASSIGNED_ROOM_NOT_FOUND', 'Assigned room was not found.');

      // Retried uploads reuse the client-generated idempotency key, so a
      // duplicate registration returns the already-stored media unchanged.
      const providerMediaId = `local-${dto.idempotencyKey}`;
      const existing = area.media.find((item) => item.providerMediaId === providerMediaId);
      if (existing) {
        const record = await this.prisma.inspectionMedia.findUniqueOrThrow({
          where: { id: existing.id },
        });
        return this.mapUploadedMedia(record, area);
      }
      if (area.completionStatus === InspectionAreaCompletionStatus.COMPLETED)
        throw new ApplicationError(
          409,
          'ROOM_ALREADY_COMPLETED',
          'This room is completed. Its video can no longer be replaced.',
        );

      const storageKey = videoStorageKey(
        area.inspection.organizationId,
        area.inspectionId,
        area.id,
        file.mimetype,
      );
      await this.mediaStorage.putFromFile(storageKey, file.path, file.mimetype);
      // Only the previous PRIMARY video is replaced; additional videos are kept.
      const replaced = area.media
        .filter((item) => item.recordingType === VideoRecordingType.PRIMARY_AREA)
        // Stream-backed recordings carry no bucket object, so there is nothing
        // here to delete for them.
        .map((item) => item.storageKey)
        .filter((key): key is string => Boolean(key));
      let record;
      try {
        record = await this.prisma.$transaction(async (tx) => {
          // Exactly one PRIMARY video per room: a new walkthrough replaces the
          // earlier primary one, but never the additional labeled videos.
          await tx.inspectionMedia.deleteMany({
            where: { inspectionAreaId: area.id, recordingType: VideoRecordingType.PRIMARY_AREA },
          });
          const created = await tx.inspectionMedia.create({
            data: {
              organizationId: area.inspection.organizationId,
              propertyId: area.inspection.propertyId,
              inspectionId: area.inspectionId,
              inspectionAreaId: area.id,
              technicianId: user.id,
              provider: this.mediaStorage.providerName(),
              providerMediaId,
              storageKey,
              mimeType: file.mimetype,
              durationSeconds: dto.durationSeconds,
              recordingType: VideoRecordingType.PRIMARY_AREA,
              captureGuidelineVersion: dto.captureGuidelineVersion ?? null,
              captureSessionId: dto.captureSessionId ?? null,
              capturePolicyVersion: dto.capturePolicyVersion ?? null,
              captureSummary: dto.captureSessionId ? captureSummaryFromDto(dto) : undefined,
              uploadStatus: MediaUploadStatus.UPLOADED,
              processingStatus: MediaProcessingStatus.PENDING,
            },
          });
          // A fresh recording also un-skips a previously skipped room.
          await tx.inspectionArea.update({
            where: { id: area.id },
            data: {
              completionStatus: InspectionAreaCompletionStatus.COMPLETED,
              completedAt: new Date(),
              skipReason: null,
            },
          });
          return created;
        });
      } catch (error) {
        await this.mediaStorage.delete(storageKey).catch(() => undefined);
        throw error;
      }
      for (const key of replaced) await this.mediaStorage.delete(key).catch(() => undefined);
      // Kick off transcription + AI analysis without delaying the upload response.
      this.mediaProcessing.queue(record.id, user.organizationId);
      this.notifyInspectionChanged(user, area.inspectionId);
      return this.mapUploadedMedia(record, area);
    } finally {
      if (file) await rm(file.path, { force: true }).catch(() => undefined);
    }
  }

  /**
   * An additional labeled video for an area (extra damage, appliance test, pest
   * or pet evidence, etc.). It never replaces the primary walkthrough and does
   * not complete the area, but it is transcribed/analyzed independently and is
   * part of the inspection's evidence. Idempotent by the client's key.
   */
  async uploadAdditionalVideo(
    user: AuthenticatedUser,
    roomId: string,
    dto: TechnicianAdditionalVideoDto,
    file?: UploadedRoomVideo,
  ) {
    try {
      if (!file)
        throw new ApplicationError(400, 'ROOM_VIDEO_FILE_REQUIRED', 'A video file is required.');
      if (!allowedVideoMimeTypes.has(file.mimetype))
        throw new ApplicationError(
          415,
          'ROOM_VIDEO_TYPE_UNSUPPORTED',
          'Only room-video recordings (mp4, mov, webm) can be uploaded.',
        );
      const area = await this.prisma.inspectionArea.findFirst({
        where: {
          id: roomId,
          inspection: {
            organizationId: user.organizationId,
            status: visibleStatuses,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
        select: {
          id: true,
          inspectionId: true,
          propertyAreaId: true,
          inspection: {
            select: {
              organizationId: true,
              propertyId: true,
              finalizedAt: true,
              propertywareBuilding: { select: { addressLine1: true } },
            },
          },
          propertyArea: { select: { name: true } },
        },
      });
      if (!area)
        throw new ApplicationError(404, 'ASSIGNED_ROOM_NOT_FOUND', 'Assigned room was not found.');

      const providerMediaId = `local-${dto.idempotencyKey}`;
      const existing = await this.prisma.inspectionMedia.findUnique({
        where: { providerMediaId },
        select: { id: true },
      });
      if (existing) {
        const stored = await this.prisma.inspectionMedia.findUniqueOrThrow({
          where: { id: existing.id },
        });
        return this.mapUploadedMedia(stored, area);
      }

      if (dto.relatedFindingId) {
        const finding = await this.prisma.inspectionFinding.findFirst({
          where: {
            id: dto.relatedFindingId,
            inspectionId: area.inspectionId,
            propertyAreaId: area.propertyAreaId,
          },
          select: { id: true },
        });
        if (!finding)
          throw new ApplicationError(
            422,
            'FINDING_NOT_IN_AREA',
            'The related finding does not belong to this area.',
          );
      }

      const storageKey = videoStorageKey(
        area.inspection.organizationId,
        area.inspectionId,
        area.id,
        file.mimetype,
      );
      await this.mediaStorage.putFromFile(storageKey, file.path, file.mimetype);
      let record;
      try {
        record = await this.prisma.inspectionMedia.create({
          data: {
            organizationId: area.inspection.organizationId,
            propertyId: area.inspection.propertyId,
            inspectionId: area.inspectionId,
            inspectionAreaId: area.id,
            technicianId: user.id,
            provider: this.mediaStorage.providerName(),
            providerMediaId,
            storageKey,
            mimeType: file.mimetype,
            durationSeconds: dto.durationSeconds,
            recordingType: VideoRecordingType.ADDITIONAL_ISSUE,
            label: dto.label.trim(),
            category: dto.category ?? null,
            relatedFindingId: dto.relatedFindingId ?? null,
            captureGuidelineVersion: dto.captureGuidelineVersion ?? null,
            uploadStatus: MediaUploadStatus.UPLOADED,
            processingStatus: MediaProcessingStatus.PENDING,
          },
        });
      } catch (error) {
        await this.mediaStorage.delete(storageKey).catch(() => undefined);
        throw error;
      }
      if (area.inspection.finalizedAt)
        await this.noteLateEvidence(user, 'VIDEO_ARRIVED_AFTER_FINALIZING', area.inspectionId, {
          inspectionMediaId: record.id,
          inspectionAreaId: area.id,
          areaName: area.propertyArea?.name ?? null,
          label: record.label,
          finalizedAt: area.inspection.finalizedAt.toISOString(),
        });
      // Transcribe/analyze independently; the area's completion is unaffected.
      this.mediaProcessing.queue(record.id, user.organizationId);
      this.notifyInspectionChanged(user, area.inspectionId);
      return this.mapUploadedMedia(record, area);
    } finally {
      if (file) await rm(file.path, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Photo evidence for an area. Unlike the single primary video, an area may
   * hold many photos across capture types; photos never enter the video
   * transcription/AI pipeline. Idempotent by the client's key.
   */
  async uploadPhoto(
    user: AuthenticatedUser,
    roomId: string,
    dto: TechnicianPhotoUploadDto,
    file?: UploadedRoomVideo,
  ) {
    try {
      if (!file)
        throw new ApplicationError(400, 'PHOTO_FILE_REQUIRED', 'A photo file is required.');
      if (!allowedImageMimeTypes.has(file.mimetype))
        throw new ApplicationError(
          415,
          'PHOTO_TYPE_UNSUPPORTED',
          'Only photos (jpeg, png, webp, heic) can be uploaded.',
        );
      const area = await this.prisma.inspectionArea.findFirst({
        where: {
          id: roomId,
          inspection: {
            organizationId: user.organizationId,
            status: visibleStatuses,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
        select: {
          id: true,
          inspectionId: true,
          propertyAreaId: true,
          // Decides where a tagged checklist item is stored, below; and no
          // photograph of it can have been taken before it existed.
          inspection: { select: { inspectionType: true, createdAt: true, finalizedAt: true } },
          // A job's service area holds photographs its checklist points at.
          propertyArea: { select: { name: true } },
        },
      });
      if (!area)
        throw new ApplicationError(404, 'ASSIGNED_ROOM_NOT_FOUND', 'Assigned room was not found.');
      const attachToChecklist = () =>
        SERVICE_PHOTO_AREA_NAMES.has(area.propertyArea?.name ?? '')
          ? this.attachLatePhoto(user, area.inspectionId, dto.idempotencyKey)
          : Promise.resolve();

      /**
       * The item has to belong to *this* area.
       *
       * Same rule as scoring a checklist item: without it a photograph could be
       * filed under an item from another property, and the report would print
       * that evidence under a row nobody inspected.
       *
       * Archived items are still accepted. The checklist can change mid-
       * inspection, and refusing evidence because an administrator tidied the
       * list would lose a photograph the technician had already taken.
       */
      if (dto.checklistItemId) {
        const item = await this.prisma.areaChecklistItem.findFirst({
          where: {
            id: dto.checklistItemId,
            // Or to the organization — the same null-area rule the scoring
            // route needs, for the same reason. Without it a photograph
            // evidencing an HVAC or occupied item is refused outright.
            ...(checklistItemsAreOrganizationWide(checklistKindFor(area.inspection.inspectionType))
              ? { organizationId: user.organizationId, propertyAreaId: null }
              : { propertyAreaId: area.propertyAreaId }),
          },
          select: { id: true },
        });
        if (!item)
          throw new ApplicationError(
            404,
            'CHECKLIST_ITEM_NOT_FOUND',
            'That checklist item does not belong to this area.',
          );
      }

      // Retried uploads reuse the client key and return the stored photo.
      const stored = await this.photoStoredUnder(dto.idempotencyKey, area.id);
      if (stored) {
        // A retry after a lost response may be the first chance to attach it.
        await attachToChecklist();
        return stored;
      }

      if (dto.findingId) {
        const finding = await this.prisma.inspectionFinding.findFirst({
          where: {
            id: dto.findingId,
            inspectionId: area.inspectionId,
            propertyAreaId: area.propertyAreaId,
          },
          select: { id: true },
        });
        if (!finding)
          throw new ApplicationError(
            422,
            'FINDING_NOT_IN_AREA',
            'The related finding does not belong to this area.',
          );
      }

      const id = randomUUID();
      const storageKey = `${user.organizationId}/${area.inspectionId}/${area.id}/photos/${id}${imageExtension(file.mimetype)}`;
      // Fingerprinted before it is stored: the hash has to describe the file as
      // it arrived, which is the claim a court would be asked to rely on.
      const sha256 = await sha256OfFile(file.path);
      const captureTime = captureTimeForUpload({
        claimed: dto.capturedAt,
        receivedAt: new Date(),
        earliest: area.inspection.createdAt,
        // A still cut from a recording is timed from the recording, not the
        // shutter; the app works that moment out and sends it as the capture.
        fromRecording: dto.captureSource === 'VIDEO_FRAME_EXTRACTION',
      });
      await this.mediaStorage.putFromFile(storageKey, file.path, file.mimetype);
      let record: TechnicianPhotoRecord;
      try {
        record = await this.prisma.inspectionPhoto.create({
          data: {
            id,
            organizationId: user.organizationId,
            inspectionId: area.inspectionId,
            inspectionAreaId: area.id,
            findingId: dto.findingId ?? null,
            checklistItemId: dto.checklistItemId ?? null,
            capturedById: user.id,
            provider: 'local',
            storageKey,
            captureType: dto.captureType,
            sequenceNumber: dto.sequenceNumber ?? 0,
            label: dto.label?.trim() || null,
            notes: dto.notes?.trim() || null,
            mimeType: file.mimetype,
            width: dto.width ?? null,
            height: dto.height ?? null,
            sizeBytes: file.size,
            idempotencyKey: dto.idempotencyKey,
            sha256,
            capturedAt: captureTime.capturedAt,
            captureTimeSource: captureTime.captureTimeSource,
            deviceCapturedAt: captureTime.deviceCapturedAt,
            captureTimeZone: dto.captureTimeZone ?? null,
            captureUtcOffsetMinutes: dto.captureUtcOffsetMinutes ?? null,
            metadata:
              dto.recordingSessionId || dto.videoTimestampMs !== undefined || dto.captureSource
                ? {
                    recordingSessionId: dto.recordingSessionId,
                    videoTimestampMs: dto.videoTimestampMs,
                    captureSource: dto.captureSource,
                  }
                : undefined,
          },
          select: photoSelect,
        });
      } catch (error) {
        await this.mediaStorage.delete(storageKey).catch(() => undefined);
        // A retry that raced the upload it repeats. On a weak signal the phone
        // gave up on a first attempt that then finished (69 seconds, 2026-09-16),
        // and both passed the check above. That one is the photo: this copy's
        // file goes, and the retry gets the photo back as any later retry would,
        // rather than a 500 for evidence that is saved.
        if (isUniqueViolationOf(error, 'idempotencyKey')) {
          const saved = await this.photoStoredUnder(dto.idempotencyKey, area.id);
          if (saved) return saved;
        }
        throw error;
      }
      if (area.inspection.finalizedAt)
        await this.noteLateEvidence(user, 'PHOTO_ARRIVED_AFTER_FINALIZING', area.inspectionId, {
          inspectionPhotoId: id,
          inspectionAreaId: area.id,
          areaName: area.propertyArea?.name ?? null,
          captureType: dto.captureType,
          sha256,
          capturedAt: captureTime.capturedAt.toISOString(),
          finalizedAt: area.inspection.finalizedAt.toISOString(),
        });
      await attachToChecklist();
      return this.mapPhoto(record);
    } finally {
      if (file) await rm(file.path, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Evidence that reached a finalized inspection, written where the office
   * reads what happened to it (the project review, 2026-12-18).
   *
   * It is never refused: a photograph taken on the visit and still queued on
   * the phone when the office finalized is evidence of that visit, and
   * refusing it strands it on the handset. But it used to join a closed
   * report -- one that may already have been shared -- with nothing anywhere
   * saying it had not been there when the report was signed off. Now the
   * inspection's Recent activity says so, with the area and, for a
   * photograph, the fingerprint of the file as it arrived.
   *
   * Best effort, after the evidence is stored: a note that cannot be written
   * is logged, and never the reason a photograph is lost.
   */
  private async noteLateEvidence(
    user: AuthenticatedUser,
    action: 'PHOTO_ARRIVED_AFTER_FINALIZING' | 'VIDEO_ARRIVED_AFTER_FINALIZING',
    inspectionId: string,
    metadata: Prisma.InputJsonObject,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action,
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: { ...metadata, afterFinalization: true },
        },
      });
    } catch (error) {
      this.logger.error({ event: 'late_evidence_note_failed', action, inspectionId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Points the job's checklist at a photograph that arrived after its answer.
   *
   * Saves and the submission resolve a photograph by the key the handset gave
   * it (`resolveJobPhotos`), but a job can be submitted with photographs
   * still queued — the review screen says so — and nothing is saved after
   * that. Without this, a filter photographed in a cupboard with no signal
   * read "still uploading" in the console for good.
   *
   * Compare-and-set on `servicesReportedAt`, which every save moves: a save
   * that lands in between is never overwritten, and the next pass resolves
   * what that save wrote instead. Best effort — the photograph is stored
   * either way, and a save still to come resolves it too.
   */
  private async attachLatePhoto(user: AuthenticatedUser, inspectionId: string, photoKey: string) {
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const inspection = await this.prisma.inspection.findUnique({
          where: { id: inspectionId },
          select: { servicesReport: true, servicesReportedAt: true },
        });
        const report = (inspection?.servicesReport ?? null) as VisitServicesReport | null;
        if (!report || !inspection?.servicesReportedAt) return;
        const waiting = [...(report.filters ?? []), ...Object.values(report.services ?? {})].some(
          (entry) => entry?.photoKey === photoKey && !entry.photoId,
        );
        if (!waiting) return;
        const resolved = await this.resolveJobPhotos(inspectionId, report);
        const { count } = await this.prisma.inspection.updateMany({
          where: { id: inspectionId, servicesReportedAt: inspection.servicesReportedAt },
          data: { servicesReport: resolved as unknown as Prisma.InputJsonValue },
        });
        if (count) {
          this.notifyInspectionChanged(user, inspectionId);
          return;
        }
      }
    } catch {
      // Best effort, as above: never fail an upload that is already stored.
    }
  }

  /**
   * The photo already stored under an upload's key, or null.
   *
   * A key already used for another area is refused: returning that photo would
   * file it as this room's evidence.
   */
  private async photoStoredUnder(idempotencyKey: string, areaId: string) {
    const existing = await this.prisma.inspectionPhoto.findUnique({
      where: { idempotencyKey },
      select: { id: true, inspectionAreaId: true },
    });
    if (!existing) return null;
    if (existing.inspectionAreaId !== areaId)
      throw new ApplicationError(
        409,
        'PHOTO_KEY_CONFLICT',
        'This photo key was already used for another area.',
      );
    return this.mapPhoto(
      await this.prisma.inspectionPhoto.findUniqueOrThrow({
        where: { id: existing.id },
        select: photoSelect,
      }),
    );
  }

  async listPhotos(user: AuthenticatedUser, roomId: string) {
    await this.assignedRoom(user, roomId);
    const photos = await this.prisma.inspectionPhoto.findMany({
      where: { inspectionAreaId: roomId },
      orderBy: [{ captureType: 'asc' }, { sequenceNumber: 'asc' }, { createdAt: 'asc' }],
      take: 200,
      select: photoSelect,
    });
    return photos.map((photo) => this.mapPhoto(photo));
  }

  async deletePhoto(user: AuthenticatedUser, photoId: string) {
    const photo = await this.prisma.inspectionPhoto.findFirst({
      where: {
        id: photoId,
        capturedById: user.id,
        inspectionArea: {
          inspection: {
            organizationId: user.organizationId,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
      },
      select: {
        id: true,
        storageKey: true,
        inspectionId: true,
        inspectionAreaId: true,
        captureType: true,
        capturedAt: true,
        sha256: true,
        findingId: true,
        checklistItemId: true,
        metadata: true,
        inspectionArea: {
          select: {
            inspection: { select: { status: true, finalizedAt: true } },
            propertyArea: { select: { name: true } },
          },
        },
      },
    });
    if (!photo) throw new ApplicationError(404, 'PHOTO_NOT_FOUND', 'Photo was not found.');
    // Evidence is only deletable before the inspection is finalized.
    //
    // `finalizedAt` and not status alone: an administrator can reopen a
    // finalized inspection to IN_PROGRESS, and a status-only check would hand
    // the technician back the ability to hard-delete a photo — and its object
    // in storage — out of a report that has already been closed and may have
    // been shared. Once finalized, the evidence stays, reopen or not.
    const { status, finalizedAt } = photo.inspectionArea.inspection;
    if (
      status === InspectionStatus.COMPLETED ||
      status === InspectionStatus.CANCELLED ||
      finalizedAt
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'Photos cannot be deleted after the inspection is finalized.',
      );
    // The row and its file are gone for good after this, so what was deleted,
    // by whom and from which area is written down with it -- in one
    // transaction: there is no deletion without its record (the project
    // review, 2026-12-18: evidence could be removed with no trace at all).
    const source =
      photo.metadata && typeof photo.metadata === 'object' && !Array.isArray(photo.metadata)
        ? photo.metadata.captureSource
        : undefined;
    await this.prisma.$transaction([
      this.prisma.inspectionPhoto.delete({ where: { id: photoId } }),
      this.prisma.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'PHOTO_DELETED_BY_TECHNICIAN',
          entityType: 'Inspection',
          entityId: photo.inspectionId,
          metadata: {
            inspectionPhotoId: photo.id,
            inspectionAreaId: photo.inspectionAreaId,
            areaName: photo.inspectionArea.propertyArea?.name ?? null,
            captureType: photo.captureType,
            capturedAt: photo.capturedAt.toISOString(),
            sha256: photo.sha256,
            findingId: photo.findingId,
            checklistItemId: photo.checklistItemId,
            captureSource: typeof source === 'string' ? source : null,
          },
        },
      }),
    ]);
    await this.mediaStorage.delete(photo.storageKey).catch(() => undefined);
    return { deleted: true };
  }

  async photoContent(user: AuthenticatedUser, photoId: string) {
    const photo = await this.prisma.inspectionPhoto.findFirst({
      where: {
        id: photoId,
        inspectionArea: {
          inspection: {
            organizationId: user.organizationId,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
      },
      select: { id: true, storageKey: true, mimeType: true },
    });
    if (!photo) throw new ApplicationError(404, 'PHOTO_NOT_FOUND', 'Photo was not found.');
    return {
      bytes: await this.mediaStorage.get(photo.storageKey),
      mimeType: photo.mimeType,
      fileName: `photo-${photo.id}`,
    };
  }

  private mapPhoto(record: TechnicianPhotoRecord) {
    return {
      id: record.id,
      roomId: record.inspectionAreaId,
      findingId: record.findingId,
      captureType: record.captureType,
      sequenceNumber: record.sequenceNumber,
      label: record.label,
      notes: record.notes,
      mimeType: record.mimeType,
      width: record.width,
      height: record.height,
      capturedByName: record.capturedBy?.displayName ?? null,
      capturedAt: record.capturedAt.toISOString(),
      captureTimeSource: record.captureTimeSource,
      contentPath: `/api/v1/technician/photos/${record.id}/content`,
    };
  }

  private mapUploadedMedia(
    record: {
      id: string;
      inspectionId: string;
      inspectionAreaId: string;
      durationSeconds: number;
      uploadStatus: MediaUploadStatus;
      processingStatus: MediaProcessingStatus;
      createdAt: Date;
      recordingType?: VideoRecordingType;
      label?: string | null;
    },
    area: {
      inspection: { propertywareBuilding: { addressLine1: string | null } | null };
      propertyArea: { name: string };
    },
  ) {
    return {
      id: record.id,
      mediaId: record.id,
      inspectionId: record.inspectionId,
      roomId: record.inspectionAreaId,
      propertyAddress: area.inspection.propertywareBuilding?.addressLine1 ?? 'Assigned property',
      roomName: area.propertyArea.name,
      durationSeconds: record.durationSeconds,
      estimatedSizeMb: 0,
      recordingType: record.recordingType ?? VideoRecordingType.PRIMARY_AREA,
      label: record.label ?? null,
      status: this.mapUploadStatus(record.uploadStatus),
      progress: record.uploadStatus === MediaUploadStatus.UPLOADED ? 1 : 0,
      processingStatus: this.mapProcessingStatus(record.processingStatus),
      processingProgress: record.processingStatus === MediaProcessingStatus.READY ? 1 : 0,
      createdAt: record.createdAt,
    };
  }

  async uploads(user: AuthenticatedUser) {
    const records = await this.prisma.inspectionMedia.findMany({
      relationLoadStrategy: 'join',
      where: {
        technicianId: user.id,
        inspectionArea: {
          inspection: { assignments: { some: { technicianId: user.id, isCurrent: true } } },
        },
      },
      select: {
        id: true,
        inspectionId: true,
        inspectionAreaId: true,
        durationSeconds: true,
        uploadStatus: true,
        processingStatus: true,
        createdAt: true,
        inspectionArea: {
          select: {
            propertyArea: { select: { name: true } },
            inspection: {
              select: {
                propertywareBuilding: { select: { addressLine1: true } },
                propertywareUnit: { select: { name: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return records.map((record) => ({
      id: record.id,
      mediaId: record.id,
      inspectionId: record.inspectionId,
      roomId: record.inspectionAreaId,
      propertyAddress: [
        record.inspectionArea.inspection.propertywareBuilding?.addressLine1 ?? 'Assigned property',
        record.inspectionArea.inspection.propertywareUnit?.name
          ? formatUnitLabel(record.inspectionArea.inspection.propertywareUnit.name)
          : null,
      ]
        .filter(Boolean)
        .join(' · '),
      roomName: record.inspectionArea.propertyArea.name,
      durationSeconds: record.durationSeconds,
      estimatedSizeMb: 0,
      status: this.mapUploadStatus(record.uploadStatus),
      progress: record.uploadStatus === MediaUploadStatus.UPLOADED ? 1 : 0,
      processingStatus: this.mapProcessingStatus(record.processingStatus),
      processingProgress: record.processingStatus === MediaProcessingStatus.READY ? 1 : 0,
      createdAt: record.createdAt,
    }));
  }

  async findings(user: AuthenticatedUser, inspectionId: string, query: TechnicianFindingsQueryDto) {
    await this.assignedInspection(user, inspectionId);
    const where = {
      inspectionId,
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus as FindingReviewStatus } : {}),
      ...(query.kind === 'SUMMARIES'
        ? { ...ROOM_SUMMARY_WHERE }
        : query.kind === 'DEFECTS'
          ? { NOT: { ...ROOM_SUMMARY_WHERE } }
          : {}),
    } satisfies Prisma.InspectionFindingWhereInput;
    const [records, total] = await Promise.all([
      this.prisma.inspectionFinding.findMany({
        relationLoadStrategy: 'join',
        where,
        select: {
          id: true,
          inspectionId: true,
          propertyAreaId: true,
          title: true,
          category: true,
          severity: true,
          comparisonResult: true,
          confidence: true,
          videoTimestampStart: true,
          videoTimestampEnd: true,
          baselineCondition: true,
          description: true,
          recommendedReview: true,
          reviewStatus: true,
          propertyArea: { select: { name: true } },
          reviews: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { reason: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.inspectionFinding.count({ where }),
    ]);
    return {
      items: records.map((record) => ({
        id: record.id,
        inspectionId: record.inspectionId,
        roomId: record.propertyAreaId,
        roomName: record.propertyArea.name,
        title: record.title,
        category: record.category,
        severity: record.severity,
        comparisonResult: record.comparisonResult,
        confidence: record.confidence,
        videoTimestampStart: record.videoTimestampStart,
        videoTimestampEnd: record.videoTimestampEnd,
        baselineCondition: record.baselineCondition,
        observation: record.description,
        aiSummary: record.description,
        recommendedReview: record.recommendedReview,
        reviewStatus: record.reviewStatus,
        reviewerNotes: record.reviews[0]?.reason,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  async report(user: AuthenticatedUser, inspectionId: string) {
    const record = await this.prisma.inspection.findFirst({
      relationLoadStrategy: 'join',
      where: {
        id: inspectionId,
        organizationId: user.organizationId,
        status: visibleStatuses,
        assignments: { some: { technicianId: user.id, isCurrent: true } },
      },
      select: technicianInspectionContextSelect,
    });
    if (!record)
      throw new ApplicationError(
        404,
        'ASSIGNED_INSPECTION_NOT_FOUND',
        'Assigned inspection was not found.',
      );
    const findings = await this.prisma.inspectionFinding.findMany({
      where: { inspectionId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        propertyAreaId: true,
        findingType: true,
        title: true,
        category: true,
        severity: true,
        comparisonResult: true,
        confidence: true,
        description: true,
        recommendedReview: true,
        reviewStatus: true,
      },
    });
    const isSummary = (finding: (typeof findings)[number]) =>
      finding.findingType === 'NO_CHANGE' && finding.title === ROOM_SUMMARY_TITLE;
    // Photo counts per area. The mobile review screen previously counted the
    // device's own snapshot store, which reports zero after a reinstall or on a
    // replacement handset — telling a technician their evidence is missing at
    // the exact moment they are deciding whether to submit.
    const photoCounts = await this.prisma.inspectionPhoto.groupBy({
      by: ['inspectionAreaId'],
      where: { inspectionArea: { inspectionId } },
      _count: { _all: true },
    });
    const photoCountByArea = new Map(
      photoCounts.map((row) => [row.inspectionAreaId, row._count._all]),
    );

    const rooms = inspectedAreas(record.inspectionType, record.areas).map((area) => {
      const room = this.mapRoom(area);
      const roomFindings = findings.filter(
        (finding) => finding.propertyAreaId === area.propertyAreaId,
      );
      const summary = roomFindings.find(isSummary);
      const defects = roomFindings.filter((finding) => !isSummary(finding));
      return {
        ...room,
        photoCount: photoCountByArea.get(area.id) ?? 0,
        summary: summary?.description ?? null,
        findings: defects.map((finding) => ({
          id: finding.id,
          findingType: finding.findingType,
          title: finding.title,
          category: finding.category,
          severity: finding.severity,
          comparisonResult: finding.comparisonResult,
          confidence: finding.confidence,
          description: finding.description,
          recommendedReview: finding.recommendedReview,
          reviewStatus: finding.reviewStatus,
        })),
      };
    });
    // Must stay in step with the mobile submit gate. RECORDING_SAVED is not
    // finished — the bytes are still on the phone — and UPLOADED is, because
    // Cloudflare has them. Counting a saved recording as done reported progress
    // the office could not actually review.
    const finished = rooms.filter((room) =>
      ['COMPLETED', 'SKIPPED', 'UPLOADED'].includes(room.completionStatus),
    );
    return {
      inspection: this.mapInspection(record, user.id),
      property: this.mapProperty(record.propertywareBuilding, record.propertywareUnit),
      generatedAt: new Date().toISOString(),
      rooms,
      totals: {
        rooms: rooms.length,
        finishedRooms: finished.length,
        summaries: rooms.filter((room) => room.summary).length,
        // Only areas that actually have a summary can be awaiting confirmation.
        // Counting summary-less areas would produce an outstanding item the
        // technician has no way to clear — the gate must stay satisfiable.
        unconfirmedSummaries: rooms.filter((room) => room.summary && !room.summaryConfirmedAt)
          .length,
        // Areas whose summary has not arrived yet. Distinct from the count
        // above: nothing is awaiting the technician here, the pipeline is.
        areasAwaitingAnalysis: rooms.filter((room) => room.analysisPending).length,
        defectFindings: rooms.reduce((sum, room) => sum + room.findings.length, 0),
        photos: rooms.reduce((sum, room) => sum + room.photoCount, 0),
        pendingReviewCount: record._count.findings,
      },
    };
  }

  private assignedInspection(user: AuthenticatedUser, id: string) {
    return this.prisma.inspection
      .findFirst({
        relationLoadStrategy: 'join',
        where: {
          id,
          organizationId: user.organizationId,
          status: visibleStatuses,
          assignments: { some: { technicianId: user.id, isCurrent: true } },
        },
        select: technicianInspectionSummarySelect,
      })
      .then((record) => {
        if (!record)
          throw new ApplicationError(
            404,
            'ASSIGNED_INSPECTION_NOT_FOUND',
            'Assigned inspection was not found.',
          );
        return record;
      });
  }

  private assignedProperty(user: AuthenticatedUser, id: string) {
    return this.prisma.propertywareBuilding
      .findFirst({
        relationLoadStrategy: 'join',
        where: {
          id,
          organizationId: user.organizationId,
          inspections: {
            some: { assignments: { some: { technicianId: user.id, isCurrent: true } } },
          },
        },
        select: { id: true },
      })
      .then((record) => {
        if (!record)
          throw new ApplicationError(404, 'ASSIGNED_PROPERTY_NOT_FOUND', 'Property was not found.');
        return record;
      });
  }

  private assignedRoom(user: AuthenticatedUser, id: string) {
    return this.prisma.inspectionArea
      .findFirst({
        where: {
          id,
          inspection: {
            organizationId: user.organizationId,
            // As every other job read here: a cancelled job's rooms take no more answers.
            status: visibleStatuses,
            assignments: { some: { technicianId: user.id, isCurrent: true } },
          },
        },
        select: technicianRoomSelect,
      })
      .then((record) => {
        if (!record)
          throw new ApplicationError(
            404,
            'ASSIGNED_ROOM_NOT_FOUND',
            'Assigned room was not found.',
          );
        return record;
      });
  }

  private mapInspection(record: TechnicianInspectionSummaryRecord, technicianId: string) {
    // On a move-in or move-out every attached area counts, whatever the
    // property flagged optional — the two are compared area by area, and one
    // missing from either end drops out of the comparison without a trace.
    const everyAreaCounts = inspectionRequiresEveryArea(record.inspectionType);
    const areas = inspectedAreas(record.inspectionType, record.areas);
    const requiredAreas = areas.filter(
      (area) => everyAreaCounts || area.propertyArea.isRequired,
    );
    const completedAreas = requiredAreas.filter(
      (area) =>
        area.completionStatus === InspectionAreaCompletionStatus.COMPLETED ||
        area.completionStatus === InspectionAreaCompletionStatus.SKIPPED,
    );
    return {
      id: record.id,
      externalInspectionId: record.id,
      propertyId: record.propertywareBuilding?.id ?? '',
      type: record.inspectionType,
      baselineInspectionId: record.baselineInspectionId,
      baselineScheduledAt: record.baselineInspection?.scheduledAt.toISOString(),
      scheduledAt: record.scheduledAt.toISOString(),
      // Undefined rather than null when absent, matching the other optional
      // fields here: the app tests for presence to decide whether a visit has a
      // time at all, and "no time" must not read as midnight.
      scheduledStartAt: record.scheduledStartAt?.toISOString(),
      scheduledEndAt: record.scheduledEndAt?.toISOString(),
      // When the technician pressed Start, and when they submitted. The app
      // counts the job from the first and stops at the second.
      startedAt: record.startedAt?.toISOString(),
      submittedAt: record.submittedAt?.toISOString(),
      assignedUserId: technicianId,
      status: this.mapInspectionStatus(record.status),
      priority: record.priority,
      unitId: record.propertywareUnit?.id ?? null,
      unitName: record.propertywareUnit?.name ?? null,
      roomIds: areas.map((area) => area.id),
      allowTechnicianAreaCapture: record.allowTechnicianAreaCapture,
      // Undefined rather than empty string: the app shows the banner only when
      // there is something to read.
      reopenReason: record.reopenReason ?? undefined,
      // Optional-chained for the test doubles that stand in for this read without it.
      propertyNotes: technicianJobNotes(record.internalNotes, record.officeNotes ?? []),
      // What has been answered so far. Null on a job nobody has ticked yet.
      servicesReport: (record.servicesReport ?? null) as VisitServicesReport | null,
      // Null for anything booked here, so the app can tell "no Jobber visit"
      // from a response built before the field existed.
      visitTitle: record.jobberVisitTitle ?? null,
      visitDetails: record.jobberVisitDetails ?? null,
      // Optional-chained for the test doubles that stand in for this read without it.
      jobNumber: record.job?.number ?? record.jobberJobNumber ?? null,
      property: this.mapPropertySummary(record.propertywareBuilding, record.propertywareUnit?.name),
      progress: {
        completed: completedAreas.length,
        total: requiredAreas.length,
        hasFailedUpload: areas.some(
          (area) => area.media[0]?.uploadStatus === MediaUploadStatus.FAILED,
        ),
      },
    };
  }

  private mapRoom(record: TechnicianRoomRecord) {
    /**
     * A move-in baseline is a tenancy-chain idea, so a visit outside the chain
     * gets no baseline block at all.
     *
     * This used to be `type !== MOVE_IN`, which made HVAC a comparison visit by
     * omission: it went looking for a baseline, found none, and told the
     * technician "No move-in baseline is available" on every area. That reads as
     * a gap in the record rather than what it is — a question that does not
     * apply to servicing an air conditioner.
     */
    const establishesBaseline = inspectionEstablishesBaseline(record.inspection.inspectionType);
    const usesBaseline =
      establishesBaseline || inspectionComparesToBaseline(record.inspection.inspectionType);
    const baseline = establishesBaseline ? undefined : record.propertyArea.baselineConditions[0];
    const latestMedia = record.media[0];
    return {
      id: record.id,
      inspectionId: record.inspectionId,
      propertyAreaId: record.propertyAreaId,
      name: record.propertyArea.name,
      floorName: record.propertyArea.floor?.name ?? 'Property',
      order: record.propertyArea.inspectionOrder,
      isRequired: record.propertyArea.isRequired,
      // What the handset cannot count for itself after a reinstall, and what
      // lets a photographed area stop reporting "Not started".
      // `?? 0` rather than a bare read: the select always provides `_count`,
      // but a mapper that throws on a row somebody built differently turns a
      // missing count into a 500. Absent means no photographs, which is the
      // behaviour this field replaces anyway.
      photoCount: record._count?.photos ?? 0,
      environment: record.propertyArea.environment,
      category: record.propertyArea.category ?? null,
      source: record.propertyArea.source,
      areaStatus: record.propertyArea.status,
      inspectionType: record.inspection.inspectionType,
      // Omitted entirely rather than sent empty: absent means "this visit does
      // not deal in baselines", which is a different statement from
      // NOT_AVAILABLE, and the app hides the block instead of rendering a
      // warning about a record nobody expected to exist.
      baseline: usesBaseline
        ? {
            summary: establishesBaseline
              ? 'This move-in inspection establishes the initial condition for future comparisons.'
              : (baseline?.conditionSummary ??
                (record.inspection.baselineInspectionId
                  ? 'The completed move-in inspection is linked as the comparison baseline.'
                  : 'No move-in baseline is available.')),
            condition: baseline
              ? 'DOCUMENTED'
              : record.inspection.baselineInspectionId
                ? 'LIMITED'
                : 'NOT_AVAILABLE',
            existingDefects: Array.isArray(baseline?.knownDefects)
              ? baseline.knownDefects.filter((item): item is string => typeof item === 'string')
              : [],
            evidenceCount: 0,
          }
        : undefined,
      completionStatus: this.mapRoomStatus(record.completionStatus),
      uploadStatus: latestMedia ? this.mapUploadStatus(latestMedia.uploadStatus) : 'PENDING',
      processingStatus: latestMedia
        ? this.mapProcessingStatus(latestMedia.processingStatus)
        : 'NOT_STARTED',
      note: record.technicianNote ?? undefined,
      skipReason: record.skipReason ?? undefined,
      summaryConfirmedAt: record.summaryConfirmedAt?.toISOString() ?? undefined,
      /**
       * A summary is still on its way for this area.
       *
       * Exists because `processingStatus` cannot express it: PENDING and "no
       * recording at all" both map to NOT_STARTED, so the client could not tell
       * an empty area from one whose analysis is seconds from producing a
       * summary. That ambiguity is what let a technician submit inside the
       * ~20-second window between an upload landing and its findings arriving,
       * skipping the confirmation step entirely.
       *
       * Bounded by ANALYSIS_STALL_AFTER_MS so a pipeline that dies mid-run
       * releases the gate rather than holding it forever.
       */
      analysisPending: latestMedia
        ? (latestMedia.processingStatus === MediaProcessingStatus.PENDING ||
            latestMedia.processingStatus === MediaProcessingStatus.PROCESSING) &&
          Date.now() - latestMedia.updatedAt.getTime() < ANALYSIS_STALL_AFTER_MS
        : false,
    };
  }

  private mapPropertySummary(
    property: TechnicianInspectionSummaryRecord['propertywareBuilding'],
    unitName?: string | null,
  ) {
    const baseAddress = property?.addressLine1 ?? property?.name ?? 'Assigned property';
    // The same place the day's route puts the stop at.
    const at = propertyPosition(property);
    return {
      id: property?.id ?? '',
      address: unitName ? `${baseAddress} · ${formatUnitLabel(unitName)}` : baseAddress,
      cityStateZip: [property?.city, property?.state, property?.postalCode]
        .filter(Boolean)
        .join(', '),
      imageTone: 'navy' as const,
      // Null for a property nobody has placed on a map yet; the phone then
      // draws no pin rather than one in the wrong place.
      latitude: at?.latitude ?? null,
      longitude: at?.longitude ?? null,
    };
  }

  private mapProperty(
    property: {
      id: string;
      externalId: string;
      /** Null for buildings Propertyware holds without a portfolio. */
      externalPortfolioId: string | null;
      name: string;
      addressLine1: string | null;
      city: string | null;
      state: string | null;
      postalCode: string | null;
      units?: Array<{ bedrooms: number | null; bathrooms: number | null }>;
    } | null,
    // The inspection's actual unit. Without it (standalone property reads)
    // bedroom/bathroom counts fall back to the building's first active unit.
    unit?: { name: string; bedrooms: number | null; bathrooms: number | null } | null,
  ) {
    if (!property)
      throw new ApplicationError(404, 'ASSIGNED_PROPERTY_NOT_FOUND', 'Property was not found.');
    const unitInfo = unit ?? property.units?.[0] ?? null;
    const baseAddress = property.addressLine1 ?? property.name;
    return {
      id: property.id,
      externalPropertyId: property.externalId,
      externalOwnerId: '',
      externalPortfolioId: property.externalPortfolioId ?? '',
      name: property.name,
      address: unit?.name ? `${baseAddress} · ${formatUnitLabel(unit.name)}` : baseAddress,
      unitName: unit?.name ?? null,
      cityStateZip: [property.city, property.state, property.postalCode].filter(Boolean).join(', '),
      bedrooms: unitInfo?.bedrooms ?? 0,
      bathrooms: unitInfo?.bathrooms ?? 0,
      floors: [],
      accessInstructions: '',
      notes: '',
      imageTone: 'navy' as const,
    };
  }

  private mapInspectionStatus(status: InspectionStatus) {
    if (status === InspectionStatus.SCHEDULED) return 'SCHEDULED';
    if (status === InspectionStatus.IN_PROGRESS) return 'IN_PROGRESS';
    if (status === InspectionStatus.TECHNICIAN_SUBMITTED) return 'TECHNICIAN_SUBMITTED';
    if (status === InspectionStatus.PROCESSING) return 'PROCESSING';
    if (status === InspectionStatus.REVIEW_REQUIRED) return 'REVIEW_REQUIRED';
    if (status === InspectionStatus.UNDER_REVIEW) return 'UNDER_REVIEW';
    if (status === InspectionStatus.TBD) return 'TBD';
    if (status === InspectionStatus.FOLLOW_UP_REQUIRED) return 'FOLLOW_UP_REQUIRED';
    if (status === InspectionStatus.COMPLETED) return 'COMPLETED';
    if (status === InspectionStatus.CANCELLED) return 'CANCELLED';
    throw new ApplicationError(500, 'INVALID_INSPECTION_STATUS', 'Invalid inspection status.');
  }
  /**
   * The area's progress, in the vocabulary the handset speaks.
   *
   * UPLOADED used to fall through to NOT_STARTED, along with every other state
   * the mapper did not name — so an area whose walkthrough had reached
   * Cloudflare reported itself untouched, and the Review screen refused to
   * submit an inspection that was in fact finished. Each state now maps to
   * something distinct, and FAILED says so rather than pretending nothing
   * happened.
   */
  private mapRoomStatus(status: InspectionAreaCompletionStatus) {
    if (status === InspectionAreaCompletionStatus.SKIPPED) return 'SKIPPED';
    if (status === InspectionAreaCompletionStatus.COMPLETED) return 'COMPLETED';
    if (status === InspectionAreaCompletionStatus.UPLOADED) return 'UPLOADED';
    if (status === InspectionAreaCompletionStatus.RECORDED) return 'RECORDING_SAVED';
    if (status === InspectionAreaCompletionStatus.FAILED) return 'FAILED';
    // PENDING and RECORDING: nothing has left the device yet.
    return 'NOT_STARTED';
  }
  private mapUploadStatus(status: MediaUploadStatus) {
    if (status === MediaUploadStatus.UPLOADING) return 'UPLOADING';
    if (status === MediaUploadStatus.UPLOADED) return 'COMPLETED';
    if (status === MediaUploadStatus.FAILED) return 'FAILED';
    return 'PENDING';
  }
  private mapProcessingStatus(status: MediaProcessingStatus) {
    if (status === MediaProcessingStatus.PROCESSING) return 'VIDEO_PROCESSING';
    if (status === MediaProcessingStatus.READY) return 'READY_FOR_REVIEW';
    if (status === MediaProcessingStatus.FAILED) return 'FAILED';
    return 'NOT_STARTED';
  }
}

/**
 * What End job says when rooms are not finished on the server: which ones, and
 * the likeliest reason.
 *
 * A move-out or move-in room is completed when its video reaches the server,
 * so a technician who has walked every room is refused while the last videos
 * are still sending -- and the phone, which marks a room submitted on the tap,
 * showed them all done (2026-10-12). Saying the videos may still be sending is
 * what tells them to wait rather than walk the house again.
 */
export function unfinishedRoomsMessage(names: readonly string[], total = names.length): string {
  const shown = names.slice(0, 4);
  const more = total - shown.length;
  const list =
    more > 0
      ? `${shown.join(', ')} and ${more} more`
      : shown.length > 1
        ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
        : (shown[0] ?? 'A room');
  const one = total === 1;
  return (
    `${list} ${one ? 'is' : 'are'} not finished on the server yet. ` +
    `If you have recorded ${one ? 'it, its video is' : 'them, their videos are'} still sending from your phone: ` +
    `keep the app open with signal and end the job again in a few minutes. ` +
    `Otherwise record or skip ${one ? 'it' : 'them'}.`
  );
}
