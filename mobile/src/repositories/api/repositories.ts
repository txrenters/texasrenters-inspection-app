import * as LegacyFileSystem from 'expo-file-system/legacy';

import {
  getSession,
  requestPasswordReset,
  SessionUnavailableError,
  signIn,
  signOut,
} from '../../auth/session';
import { environment } from '../../config/environment';
import { pushDeviceStorage } from '../../realtime/push-device-storage';
import type {
  ChecklistAssessment,
  Inspection,
  InspectionStatus,
  LocalMedia,
  PhotoCaptureType,
  RoomCompletionStatus,
  UploadItem,
} from '../../domain/models';
import { useDemoStore } from '../../stores/demo.store';
import {
  ApiConnectionError,
  ApiRefusalError,
  cachedApiRecord,
  SessionExpiredError,
  storeApiRecord,
  updateApiRecord,
  updateExistingApiRecord,
} from '../../storage/offline-record-cache';
import type {
  AddAreaInput,
  AuthRepository,
  CatalogRepository,
  FindingKind,
  FindingRepository,
  FloorPlanRepository,
  HomeRepository,
  InspectionListFilters,
  InspectionPage,
  InspectionRepository,
  MapSessionOptions,
  MapTileSession,
  MediaRepository,
  PropertyRepository,
  TechnicianDayRoute,
  UpdateAreaInput,
  UploadRepository,
} from '../contracts';
import { INSPECTION_PAGE_SIZE } from '../contracts';
import {
  QueuedOfflineError,
  RecordingStillUploadingError,
  completionWaitsForRecording,
  dropQueuedWrite,
  jobStartEntryId,
  drainOfflineWrites,
  queueOnConnectionFailure,
  savedChecklistAnswers,
  savedJobStarts,
  savedRoomStates,
  savedServicesReports,
  sendSavedFirst,
  withRoomStatesSaved,
} from './offline-writes';
import { technicianRouteSchema } from './technician-route-schema';
import { mapAttributionSchema, navigationLegSchema } from './navigation-schema';
import { reportError } from '../../lib/error-log';
import { noteUploading } from '../../lib/session-breadcrumb';
import { reportVideoProblem, reportVideosNeverStarted, VIDEO_STUCK_AFTER_ATTEMPTS } from '../../lib/work-reports';
import { STALLED_MESSAGE } from '../../media/background-upload';
import { isCaptureActive } from '../../media/capture-activity';
import { createUploadSlots, platformStartsTransfersNow, SLOT_STALLED_AFTER_MS, uploadPlan } from '../../media/upload-slots';
import { videoGate } from '../../media/video-hold';
import { nativeWholeFileSender } from '../../media/whole-file-upload';
import { releaseUploadedRecording } from '../../media/local-recordings';
import { waitingTakes } from '../../media/unsent-takes';
import { flushRoomSnapshotsNow } from '../../media/room-snapshot-flush';
import { roomRecordingStillUploading } from '../../media/room-recording-upload';
import { STILL_SENDING } from '../../media/videos-still-sending';
import {
  runStreamUpload,
  sessionRefusalRetryable,
  StreamSessionError,
  type StreamUploadSession,
} from '../../media/stream-upload-runner';
import { streamCaptureOf, type StreamCapture } from '../../media/stream-capture';
import type { VideoPlaybackResponse } from '../../media/playback-source';
import type { ClosingComments } from '../../utils/closing-comments';
import { isInspectedArea, resolveApiUrl } from '@texasrenters/shared';
import type {
  InspectionType,
  NavigationLeg,
  ReportableVisitService,
  VisitServicesReport,
} from '@texasrenters/shared';

import { z } from 'zod';

/**
 * A string the API may send as `null`, `undefined`, or omit entirely.
 *
 * These are all nullable columns, and Prisma serialises them as `null` — which
 * `nullableString` rejects, because optional means *absent*, not null.
 * A rejection fails the whole response, so one null reviewer note blanked the
 * entire findings list rather than that one field.
 *
 * Normalised to `undefined` so every consumer keeps the type it already had.
 */
const nullableString = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);

const propertySchema = z.object({
  id: z.string(),
  externalPropertyId: z.string(),
  externalOwnerId: z.string(),
  externalPortfolioId: z.string(),
  name: z.string(),
  address: z.string(),
  unitName: z.string().nullable().optional(),
  cityStateZip: z.string(),
  bedrooms: z.number(),
  bathrooms: z.number(),
  floors: z.array(z.string()),
  accessInstructions: z.string(),
  notes: z.string(),
  imageTone: z.enum(['teal', 'navy', 'sand', 'sage']),
});
/**
 * What the office holds on the tenancy a job was booked for.
 *
 * Every field nullable: the tenant report records a building rather than a
 * unit, so a duplex often resolves to nothing at all, and a job is not broken
 * for want of it.
 */
const jobFileSchema = z.object({
  tenantNames: z.array(z.string()).default([]),
  tenantPhones: z.array(z.string()).default([]),
  tenantEmail: nullableString,
  access: z.array(z.object({ label: z.string(), value: z.string() })).default([]),
  plan: nullableString,
  hvacPlan: nullableString,
  benefitPackage: nullableString,
  filterSizes: z.array(z.string()).default([]),
  filterLocation: nullableString,
  lastFilterDelivery: nullableString,
  lastHvacInspection: nullableString,
  lastOccupiedInspection: nullableString,
  movedIn: nullableString,
  leaseEnds: nullableString,
});

/** What the last visit here left the office to pass on. */
const lastVisitSchema = z.object({
  scheduledAt: z.string(),
  type: z.string(),
  nextInspectionAlert: nullableString,
  maintenanceComments: nullableString,
});

/** What the API answers when the checklist is saved mid-job. */
const filtersAreaSchema = z.object({ areaId: z.string() });

/**
 * The checklist as the server holds it.
 *
 * Nulls are kept rather than normalised to undefined, unlike the strings
 * elsewhere here: this is round-tripped back to the API on the next tick and on
 * submission, and `reason: null` is how "done, so nothing to explain" is
 * written. Permissive about the service keys for the usual reason — the office
 * adding a service must not make a whole job unreadable on the phone.
 */
/**
 * `photoKey` is not optional decoration: it is the whole answer in a basement.
 *
 * Zod strips what a schema does not name, and neither of these named it. So a
 * technician photographed a filter, the row showed it, the save came back, and
 * the key the handset had given the photograph was quietly cut out of the
 * server's own reply on the way in. `photoId` is still null while the image
 * sits in the upload queue, so the row fell back to "Not done yet" with the
 * counter above it still saying the register was done -- reported as "when I
 * take a picture on the AC filter change there's no indicator that we have
 * added a photo" (2026-09-23).
 *
 * The loss was not only on screen. The next tick round-trips this report
 * straight back to the API, so the second save told the server the register had
 * no photograph either, and the link to the image was destroyed for good --
 * leaving a register that could never be submitted and a photograph belonging
 * to nothing.
 */
const serviceOutcomeSchema = z.object({
  done: z.boolean(),
  reason: z.string().nullable().default(null),
  reschedule: z.boolean().default(false),
  photoKey: z.string().nullable().default(null),
  photoId: z.string().nullable().default(null),
});

const filterOutcomeSchema = z.object({
  size: z.string(),
  location: z.string().nullable().default(null),
  slot: z.number().int().min(1),
  changed: z.boolean(),
  reason: z.string().nullable().default(null),
  photoId: z.string().nullable().default(null),
  photoKey: z.string().nullable().default(null),
  booked: z.boolean().default(false),
  // An HVAC job's scores and corrections (Moses, 2026-10-01). Named here or
  // the parse of every save's reply strips them, and the next save sends the
  // loss back (`mobile-zod-strips-unnamed-fields`).
  isClean: z.boolean().nullable().optional(),
  isUndamaged: z.boolean().nullable().optional(),
  isWorking: z.boolean().nullable().optional(),
  comment: z.string().nullable().optional(),
  removed: z.boolean().optional(),
  actualSize: z.string().nullable().optional(),
});

const servicesReportSchema = z.object({
  services: z.record(z.string(), serviceOutcomeSchema).default({}),
  filters: z.array(filterOutcomeSchema).optional(),
  filtersInstalled: z.array(z.string()).default([]),
  notes: z.string().nullable().default(null),
});

const inspectionSchema = z.object({
  id: z.string(),
  externalInspectionId: z.string(),
  propertyId: z.string(),
  unitId: z.string().nullable().optional(),
  unitName: z.string().nullable().optional(),
  // Permissive, like `completionStatus` on the room schema below and for the
  // same reason: a strict list rejects the *whole* payload when the office
  // adds a kind of visit, so every technician's inspection list breaks on a
  // change that has nothing to do with them. The screens label what they know
  // and fall back to the raw value for anything else.
  type: z.string().transform((value) => value as InspectionType),
  baselineInspectionId: z.string().nullable().optional(),
  baselineScheduledAt: nullableString,
  scheduledAt: z.string(),
  // Optional: only visits that came from Jobber carry a clock time, and an
  // older backend does not send these fields at all.
  scheduledStartAt: nullableString,
  scheduledEndAt: nullableString,
  // The job's clock: absent until the technician presses Start, and absent
  // again for a cached job written before the field existed.
  startedAt: nullableString,
  submittedAt: nullableString,
  assignedUserId: z.string(),
  // Permissive for the same reason as captureType, and it had already broken:
  // this enum listed six statuses while the server has ten. TECHNICIAN_SUBMITTED,
  // UNDER_REVIEW, TBD and FOLLOW_UP_REQUIRED were all missing, and the list is
  // scoped to "not CANCELLED" — so one submitted inspection failed the parse for
  // the *entire* list, not one row. That is the screen a technician uses to find
  // their work, and the "Submitted" chip exists precisely to show those records.
  //
  // An unrecognised status now reaches inspectionStatusPresentation, which
  // already renders it as "Unknown" rather than implying the work is finished.
  status: z.string().transform((value) => value as InspectionStatus),
  priority: z.enum(['STANDARD', 'HIGH']),
  roomIds: z.array(z.string()),
  // Defaulted rather than required: a cached inspection written before this
  // field existed must still parse, or the whole record is discarded.
  allowTechnicianAreaCapture: z.boolean().default(false),
  // Why the office sent this back. Optional: most inspections were never
  // reopened, and an absent reason is not an error.
  reopenReason: z.string().optional(),
  propertyNotes: z.string(),
  // The Jobber visit's title and Details. Optional, so a cached inspection from
  // before these existed still parses; nullable, for one booked here.
  visitTitle: z.string().nullable().optional(),
  visitDetails: z.string().nullable().optional(),
  // Jobber's job number (2026-11-06). Optional like the two above, for a cached
  // job from before it existed; named here, or the parse would drop it.
  jobNumber: z.string().nullable().optional(),
  // Only the single job carries these; the list never does, because reading
  // them costs two queries a row. Optional for exactly that reason, as well as
  // for a job cached before they existed.
  onFile: jobFileSchema.nullish().transform((value) => value ?? undefined),
  lastVisit: lastVisitSchema.nullish().transform((value) => value ?? undefined),
  // A work order's number and description (2026-12-21): on the single job, for
  // a maintenance or pest control visit. Absent from an older server.
  workOrder: z
    .object({ number: z.number().nullable(), description: z.string().nullable() })
    .nullish()
    .transform((value) => value ?? undefined),
  // A work order visit's pauses (2026-12-21). Absent from an older server and on every other kind of visit.
  pauses: z
    .array(z.object({ startedAt: z.string(), endedAt: z.string().nullable() }))
    .nullish()
    .transform((value) => value ?? undefined),
  // What the technician has ticked so far. Absent on a job with nothing ticked,
  // and on a job cached before the checklist moved to the front.
  servicesReport: servicesReportSchema.nullish().transform((value) => value ?? undefined),
  property: propertySchema.pick({ id: true, address: true, cityStateZip: true, imageTone: true }).extend({
    // Where the property is, for Home's map (2026-12-21). Absent from a server
    // older than that and null for a property nobody has placed: both are no pin.
    latitude: z.number().nullish().transform((value) => value ?? undefined),
    longitude: z.number().nullish().transform((value) => value ?? undefined),
  }),
  progress: z.object({
    completed: z.number(),
    total: z.number(),
    hasFailedUpload: z.boolean(),
  }),
  updatedAt: nullableString,
});
/** What the API answers when the checklist is saved: the job, as it now stands. */
const savedServicesSchema = z.object({ inspection: inspectionSchema });

/**
 * A page of inspections, `total` included.
 *
 * The old schema was `z.object({ items })`, which parsed the envelope and threw
 * the count away — so the header could only count rows in hand. Carrying it
 * changes the cached shape, which is why CACHE_SCHEMA_VERSION moved with this.
 */
export const inspectionPageSchema = z.object({
  items: z.array(inspectionSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
  totalPages: z.number(),
});
const jobDaysSchema = z.array(
  z.object({ day: z.string(), total: z.number(), open: z.number() }),
);

// Exported for the offline round-trip test: rooms are cached and re-parsed
// from their own stored output, so this shape has to survive the trip.
export const roomSchema = z.object({
  id: z.string(),
  inspectionId: z.string(),
  propertyAreaId: z.string(),
  name: z.string(),
  floorName: z.string(),
  order: z.number(),
  isRequired: z.boolean(),
  // Permissive for the same reason as `type` on the summary above: a new
  // inspection type must never cost a technician their area list.
  inspectionType: z.string().transform((value) => value as InspectionType),
  /**
   * Optional, because a visit outside the tenancy chain has no baseline to
   * send. The server omits the block entirely for an HVAC inspection — absent
   * means "this visit does not deal in baselines", which is a different
   * statement from a baseline whose condition is NOT_AVAILABLE.
   *
   * Required here was the last piece of the contract that had not been told.
   * The domain model already declared it optional and every screen already
   * guarded on it, so the only thing rejecting an HVAC inspection was this
   * line — and it rejected the whole room list rather than one field, so a
   * technician opening the app got a parse error instead of their work.
   */
  baseline: z
    .object({
      summary: z.string(),
      condition: z.enum(['DOCUMENTED', 'LIMITED', 'NOT_AVAILABLE']),
      existingDefects: z.array(z.string()),
      evidenceCount: z.number(),
    })
    .optional(),
  // Permissive for the same reason as `status` above: this enum just grew two
  // members the server can send, and a strict list here would have rejected
  // the whole area rather than one field. The screens fall back to
  // NOT_STARTED for anything they do not recognise.
  completionStatus: z.string().transform((value) => value as RoomCompletionStatus),
  uploadStatus: z.enum(['PENDING', 'UPLOADING', 'PAUSED', 'FAILED', 'COMPLETED']),
  processingStatus: z.enum([
    'NOT_STARTED',
    'VIDEO_PROCESSING',
    'TRANSCRIBING',
    'ANALYZING',
    'COMPARING_BASELINE',
    'PREPARING_FINDINGS',
    'READY_FOR_REVIEW',
    'FAILED',
  ]),
  /**
   * Server-side photo count, defaulted for a cached room written before the
   * field existed — a missing count must not discard the whole record.
   */
  photoCount: z.number().default(0),
  note: nullableString,
  skipReason: nullableString,
  // Optional, not defaulted: a room cached before this field existed was never
  // confirmed, and absent is exactly that. Round-trips cleanly because the
  // mapper drops it rather than writing null.
  summaryConfirmedAt: nullableString,
  // Defaulted false rather than optional: this one gates submission, and a room
  // from an older backend that cannot report it is not "maybe still analyzing",
  // it is a room nothing is waiting on. Absent must not block.
  analysisPending: z.boolean().default(false),
  // Defaults keep older cached rooms (pre-Phase-2) parseable.
  environment: z.enum(['INDOOR', 'OUTDOOR', 'SEMI_OUTDOOR']).default('INDOOR'),
  category: z.string().nullable().optional(),
  source: z.string().default('AI_FLOOR_PLAN'),
  areaStatus: z.enum(['DRAFT', 'APPROVED', 'REJECTED']).default('APPROVED'),
  updatedAt: nullableString,
});
// Exported for the offline round-trip tests: these schemas are re-parsed
// against their own cached output, so their shape has to be verifiable.
export const findingSchema = z.object({
  id: z.string(),
  inspectionId: z.string(),
  roomId: z.string(),
  roomName: z.string(),
  title: z.string(),
  category: z.string(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  comparisonResult: z.enum([
    'POSSIBLE_NEW_DAMAGE',
    'EXISTING_CONDITION',
    'NO_MATERIAL_CHANGE',
    'NORMAL_WEAR',
    'OWNER_MAINTENANCE',
    'MISSING_EVIDENCE',
    'INSUFFICIENT_DATA',
  ]),
  confidence: z.number(),
  videoTimestampStart: z.number(),
  videoTimestampEnd: z.number(),
  baselineCondition: z.string(),
  observation: z.string(),
  aiSummary: z.string(),
  recommendedReview: z.string(),
  reviewStatus: z.enum([
    'PENDING_REVIEW',
    'APPROVED',
    'EDITED',
    'REJECTED',
    'REINSPECTION_REQUESTED',
  ]),
  reviewerNotes: nullableString,
  updatedAt: nullableString,
});
export const roomPhotoSchema = z
  .object({
    id: z.string(),
    roomId: z.string(),
    findingId: z.string().nullish(),
    // Permissive: the server's PhotoCaptureType enum has grown over time, and a
    // photo with an unrecognised type must still be counted as evidence rather
    // than failing the whole request.
    captureType: z.string(),
    sequenceNumber: z.number().nullish(),
    label: z.string().nullish(),
    capturedAt: z.string(),
    contentPath: z.string(),
  })
  // Normalising inside the schema, not at the call site, so what gets written
  // to the offline cache is already the final shape and survives a round trip
  // back through this same parser.
  .transform((photo) => ({
    ...photo,
    findingId: photo.findingId ?? null,
    captureType: photo.captureType as PhotoCaptureType,
    sequenceNumber: photo.sequenceNumber ?? null,
    label: photo.label ?? null,
  }));
/**
 * A checklist item and how this inspection found it.
 *
 * The three axes are **nullable tri-states**, not booleans: null means nobody
 * assessed that axis, which is a different claim from "No". The printed report
 * leaves such cells blank, so defaulting them to false here would publish a
 * defect the technician never observed.
 */
export const checklistSchema = z.array(
  z.object({
    id: z.string(),
    label: z.string(),
    keywords: z.array(z.string()).default([]),
    // Defaulted null so a response from a backend that predates assessments
    // still parses — as unassessed, which is exactly what it is.
    isClean: z.boolean().nullable().default(null),
    isUndamaged: z.boolean().nullable().default(null),
    isWorking: z.boolean().nullable().default(null),
    comment: z.string().nullable().default(null),
    // The HVAC form asks for measurements, free text and single choices, none
    // of which a tick can express. Defaulted so a room checklist — which is all
    // ticks — still parses unchanged, and so does a backend predating them.
    section: z.string().nullable().default(null),
    responseType: z.enum(['STATUS', 'READING', 'TEXT', 'CHOICE']).default('STATUS'),
    unit: z.string().nullable().default(null),
    choices: z.array(z.string()).default([]),
    numericValue: z.number().nullable().default(null),
    textValue: z.string().nullable().default(null),
    recordedAt: z.string().nullable().default(null),
  }),
);

/**
 * What the office has asked this technician to go back and capture.
 *
 * `items` empty means the whole area — the server resolves checklist item ids
 * to labels before sending, so the app never has to join against a list it may
 * not have loaded.
 */
export const openEvidenceRequestSchema = z.array(
  z.object({
    id: z.string(),
    inspectionId: z.string(),
    roomId: z.string(),
    roomName: z.string(),
    propertyName: z.string(),
    unitName: z.string().nullable(),
    note: z.string(),
    requestedAt: z.string(),
  }),
);

export const evidenceRequestSchema = z.array(
  z.object({
    id: z.string(),
    roomId: z.string(),
    roomName: z.string(),
    note: z.string(),
    requestedAt: z.string(),
    items: z.array(z.string()).default([]),
  }),
);

const uploadSchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  inspectionId: z.string(),
  roomId: z.string(),
  propertyAddress: z.string(),
  roomName: z.string(),
  durationSeconds: z.number(),
  estimatedSizeMb: z.number(),
  status: z.enum(['PENDING', 'UPLOADING', 'PAUSED', 'FAILED', 'COMPLETED']),
  progress: z.number(),
  processingStatus: roomSchema.shape.processingStatus,
  processingProgress: z.number(),
  createdAt: z.string(),
});
const floorPlanSchema = z
  .object({
    id: z.string(),
    fileName: z.string(),
    mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
    sizeBytes: z.number().int().nonnegative(),
    status: z.literal('APPROVED'),
    createdAt: z.string(),
    contentPath: z.string().startsWith('/api/v1/technician/floor-plans/'),
  })
  .nullable();
const profileSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  roles: z.array(z.string()),
  mustChangePassword: z.boolean(),
});
const inspectionContextSchema = z.object({
  inspection: inspectionSchema,
  property: propertySchema,
  rooms: z.array(roomSchema),
  pendingReviewCount: z.number(),
});
/** How long asking the backend for an upload session may go unanswered. */
const UPLOAD_SESSION_TIMEOUT_MS = 60_000;
/**
 * Ask the backend to reserve a direct-to-Cloudflare upload.
 *
 * Returns null when the deployment has no Stream credentials, which the runner
 * reads as "keep using the multipart path" rather than as a failure. Everything
 * else throws, because a technician standing in a unit needs the upload retried,
 * not silently downgraded.
 */
async function createStreamUploadSession(input: {
  baseUrl: string;
  accessToken: string;
  inspectionAreaId: string;
  recordingType: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  durationSeconds: number;
  localQueueId: string;
  idempotencyKey: string;
  /** When the take ended. Without it the server dates the recording, and its photos, to now. */
  recordedAt?: string;
  capture?: StreamCapture;
}): Promise<StreamUploadSession | null> {
  const { baseUrl, accessToken, ...body } = input;
  const url = resolveApiUrl(baseUrl, '/api/v1/inspection-videos/upload-session');
  let response = await askForUploadSession(url, accessToken, body);
  /**
   * The capture is never a condition of the upload. A backend from before it
   * was sent refuses the field outright, and a summary it finds out of range
   * would refuse the whole request -- either way the walkthrough would never go
   * up. Asked once more without it: the video matters more than its summary.
   */
  if (response.status === 400 && body.capture)
    response = await askForUploadSession(url, accessToken, { ...body, capture: undefined });
  if (response.status === 503) return null;
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { message?: string } | null;
    // Says whether asking again can help, so a refusal that will never change
    // -- the inspection already submitted, the room reassigned -- shows the
    // technician why instead of retrying silently every minute.
    throw new StreamSessionError(
      detail?.message ??
        `The upload could not be started (${response.status} from ${new URL(url).host}).`,
      sessionRefusalRetryable(response.status),
      response.status,
    );
  }
  return (await response.json()) as StreamUploadSession;
}

async function askForUploadSession(url: string, accessToken: string, body: object) {
  // Never left open on a stalled connection: the upload queue waits on this
  // one recording at a time, so a request that never answered held every
  // recording behind it (see `CHUNK_TIMEOUT_MS`). An abort lands in the catch
  // below and is retried like any lost connection.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_SESSION_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    /**
     * The only fetch in the upload path that had no catch, so React Native's
     * bare "Network request failed" reached the queue verbatim and was shown
     * on every retry. That string names no host, no stage and no cause, which
     * makes a queue stuck against a wrong or unreachable API indistinguishable
     * from one stuck against Cloudflare — the two have completely different
     * fixes.
     *
     * Reported as an ApiConnectionError so the queue treats it as transient and
     * keeps the recording, and so the offline cache path recognises it.
     */
    const cause = error instanceof Error ? error.message : String(error);
    // `transport`: this is the fetch itself rejecting, so nothing was answered
    // and nothing arrived. A status from this endpoint is the caller's to read.
    throw new ApiConnectionError(
      `Could not reach ${new URL(url).host} to start the upload (${cause}). ` +
        'The recording is safe on this device and will retry.',
      'transport',
    );
  } finally {
    clearTimeout(timer);
  }
}

const reportSchema = z.object({
  inspection: inspectionSchema,
  property: propertySchema,
  generatedAt: z.string(),
  rooms: z.array(
    roomSchema.extend({
      // Defaulted so a client running against an older backend still parses.
      photoCount: z.number().default(0),
      summary: z.string().nullable(),
      findings: z.array(
        z.object({
          id: z.string(),
          findingType: z.enum([
            'POSSIBLE_NEW_DAMAGE',
            'EXISTING_CONDITION',
            'MAINTENANCE',
            'NO_CHANGE',
          ]),
          title: z.string(),
          category: z.string(),
          severity: findingSchema.shape.severity,
          comparisonResult: z.string(),
          confidence: z.number(),
          description: z.string(),
          recommendedReview: z.string(),
          reviewStatus: findingSchema.shape.reviewStatus,
        }),
      ),
    }),
  ),
  totals: z.object({
    rooms: z.number(),
    finishedRooms: z.number(),
    summaries: z.number(),
    defectFindings: z.number(),
    photos: z.number().default(0),
    pendingReviewCount: z.number(),
  }),
});
const dashboardSchema = z.object({
  today: z.number(),
  inProgress: z.number(),
  completed: z.number(),
  pendingUploads: z.number(),
  assignments: z.array(inspectionSchema),
  recent: z.array(inspectionSchema),
});

export async function requestJson(
  path: string,
  options: RequestInit = {},
  // Off only for a caller that could not save a renewed session -- the
  // location task on a locked iPhone. See `getSession`.
  { renewSession = true }: { renewSession?: boolean } = {},
): Promise<unknown> {
  if (!environment.apiBaseUrl)
    throw new Error('The TexasRenters API URL is not configured for this app build.');
  // Refreshes in place when the token is close to expiry. This is the only
  // thing that keeps a token alive — nothing refreshes on a timer.
  let session: Awaited<ReturnType<typeof getSession>>;
  try {
    session = await getSession({ renew: renewSession });
  } catch (error) {
    // The phone is locked and the token has run out. Nothing was sent, which
    // is the same "could not be reached" as no signal: a read answers from what
    // is stored here, and a write is held for the next send.
    if (error instanceof SessionUnavailableError)
      throw new ApiConnectionError(error.message, 'transport');
    throw error;
  }
  if (!session) throw new SessionExpiredError();
  const method = (options.method ?? 'GET').toUpperCase();
  const canFallback = method === 'GET' || method === 'HEAD';
  const baseUrls = environment.apiBaseUrls.length
    ? environment.apiBaseUrls
    : [environment.apiBaseUrl];

  for (const [index, baseUrl] of baseUrls.entries()) {
    const hasFallback = canFallback && index < baseUrls.length - 1;
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    else options.signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(resolveApiUrl(baseUrl, path), {
        ...options,
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
          ...options.headers,
        },
      });
    } catch {
      if (hasFallback && !options.signal?.aborted) continue;
      if (controller.signal.aborted && !options.signal?.aborted)
        throw new ApiConnectionError(
          'The TexasRenters API did not respond in time. Check the server and retry.',
          'timeout',
        );
      throw new ApiConnectionError(
        'Cannot connect to the TexasRenters API. Check the server and retry.',
        'transport',
      );
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abortFromCaller);
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        message?: string;
        code?: string;
      } | null;
      if (hasFallback && [502, 503, 504].includes(response.status)) continue;
      const message = payload?.message ?? `TexasRenters API request failed (${response.status}).`;
      // A token that expired server-side is the common case; the local
      // getSession() check above only catches a session missing outright.
      // 403 is deliberately excluded: that is a permissions problem, and
      // signing out would hide it behind a misleading login prompt.
      if (response.status === 401) throw new SessionExpiredError();
      // 502/503/504 come from the edge, which answers them precisely because it
      // could not reach the app behind it — the same judgement the fallback
      // above already makes about these three codes. The request was never
      // processed, so it is safe to hold and send again. Any other 5xx is the
      // app's own answer: it got the request and failed on it, which may well
      // be what it does every time, and holding that is how a write is retried
      // forever against something that will never change.
      if (response.status >= 500)
        throw new ApiConnectionError(
          message,
          [502, 503, 504].includes(response.status) ? 'unavailable' : 'fault',
        );
      throw new ApiRefusalError(message, response.status, payload?.code);
    }
    /**
     * An empty body is not a parse error.
     *
     * This read `status === 204 ? undefined : response.json()`, which is only
     * half the rule: Nest answers **200 with no body at all** for a handler
     * that returns nothing, and `DELETE /technician/notification-devices` is
     * exactly that. `response.json()` on an empty body throws
     * "JSON Parse error: Unexpected end of input" — reported from a real
     * iPhone on 1.2.0, 2026-09-22 — and the caller treated it as a failed
     * request, so the push token was never cleared and the phone went on
     * believing it was registered.
     *
     * Read as text first and parse only what is there. Any status can carry an
     * empty body, so the check is the body rather than the code.
     */
    const body = await response.text();
    return body ? (JSON.parse(body) as unknown) : undefined;
  }
  // Every base URL was tried and none answered. Only reachable for a GET or a
  // HEAD: `hasFallback` requires `canFallback`, so a write never continues past
  // its first base URL and leaves this loop by returning or throwing above.
  throw new ApiConnectionError(
    'Cannot connect to the TexasRenters API. Check the server and retry.',
    'transport',
  );
}

const getJson = (path: string) => requestJson(path);
// DELETE joins the three writers rather than getting a helper of its own: it
// is the same request with the same auth, retry and error handling, and a
// second implementation is how two paths drift apart.
const writeJson = (path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: object) =>
  requestJson(path, { method, body: body ? JSON.stringify(body) : undefined });
/**
 * The same request path a queued write took when it first failed, exported so
 * the drain replays it exactly rather than through a second implementation
 * that could drift from this one.
 */
export const sendQueuedWrite = (path: string, method: string, body: unknown) =>
  requestJson(path, { method, body: body ? JSON.stringify(body) : undefined });
const unavailable = (message: string): never => {
  throw new Error(message);
};

export class ApiAuthRepository implements AuthRepository {
  listDemoUsers = async () => unavailable('Demo accounts are disabled in this app build.');
  signIn = async () => unavailable('Demo sign-in is disabled in this app build.');
  async signInWithPassword(email: string, password: string, takeOver = false) {
    await signIn(email, password, { takeOver });
    const user = await this.currentUser();
    if (!user) throw new Error('No active TexasRenters profile or organization membership.');
    return user;
  }
  async changeRequiredPassword(password: string) {
    await writeJson('/api/v1/auth/change-required-password', 'POST', { password });
    // The password changed, so every session opened with the old one is dead
    // server-side; drop the local tokens rather than let the next request
    // discover it.
    await signOut();
  }
  /**
   * Ask the office to mail a reset link.
   *
   * The link points at the admin console, which is where the form lives — the
   * app registers no deep-link handler, so it could not receive one.
   *
   * Reached through `usePasswordReset` from the "Forgot password?" route on
   * the sign-in screen, and mirrored by an administrator button in the console
   * for a technician who cannot get to their mail.
   */
  async resetPassword(email: string) {
    // Not `writeJson`. That path reads the session first and throws
    // `SessionExpiredError` when there is none -- and nobody asking for a reset
    // link is signed in, so this screen reported "Your session has expired.
    // Sign in again" to the one person who could not act on it.
    await requestPasswordReset(email);
  }
  async currentUser() {
    const session = await getSession();
    if (!session) return null;
    const profile = await cachedApiRecord('auth:profile', profileSchema, () =>
      getJson('/api/v1/auth/me'),
    );
    if (!profile.roles.includes('INSPECTION_TECHNICIAN')) {
      await signOut();
      throw new Error('TexasRenters Inspection Mobile is available only to technicians.');
    }
    useDemoStore.getState().selectUser(profile.id);
    return {
      id: profile.id,
      name: profile.displayName,
      initials: profile.displayName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join(''),
      role: 'TECHNICIAN',
      roleLabel: 'Inspection technician',
      mustChangePassword: profile.mustChangePassword,
    } as const;
  }
  async signOut() {
    const pushToken = await pushDeviceStorage.get();
    if (pushToken) {
      try {
        await requestJson('/api/v1/technician/notification-devices', {
          method: 'DELETE',
          body: JSON.stringify({ expoPushToken: pushToken }),
        });
      } catch {
        // Local sign-out must still complete if the backend is temporarily unreachable.
      } finally {
        await pushDeviceStorage.clear();
      }
    }
    await signOut();
    useDemoStore.getState().signOut();
  }
}

export class ApiPropertyRepository implements PropertyRepository {
  async list() {
    const inspections = z
      .object({ items: z.array(inspectionSchema) })
      .parse(await getJson('/api/v1/technician/inspections?page=1&pageSize=100')).items;
    const ids = [
      ...new Set(inspections.map((inspection) => inspection.propertyId).filter(Boolean)),
    ];
    return Promise.all(ids.map((id) => this.get(id)));
  }
  async get(id: string) {
    return cachedApiRecord(`property:${id}`, propertySchema, () =>
      getJson(`/api/v1/technician/properties/${encodeURIComponent(id)}`),
    );
  }
}

export class ApiCatalogRepository implements CatalogRepository {
  portfolios = async () => [];
  properties = async () => new ApiPropertyRepository().list();
  units = async () => [];
  leases = async () => [];
}

export class ApiInspectionRepository implements InspectionRepository {
  async dashboard() {
    return cachedApiRecord('dashboard', dashboardSchema, () =>
      getJson('/api/v1/technician/dashboard'),
    );
  }
  async route(): Promise<TechnicianDayRoute> {
    return technicianRouteSchema.parse(await getJson('/api/v1/technician/route'));
  }
  /**
   * The drive to one stop, turn by turn.
   *
   * No `cachedApiRecord` around it, and that is the same decision `route` above
   * makes for the same reason: a leg is a statement about where somebody is
   * *right now*. Served from an hour-old cache it is not stale data, it is
   * wrong data, and it would read out turns for a drive that is already over.
   * No signal means no turn-by-turn, which is honest — the day route's stop
   * list is what the screen falls back to.
   *
   * The destination is sent as the inspection id rather than a coordinate: the
   * server already holds the property's position and is the authority on it, so
   * a handset holding a stale one cannot navigate somebody to an address the
   * office has since corrected.
   */
  async navigationLeg(
    toInspectionId: string,
    from: { latitude: number; longitude: number },
  ): Promise<NavigationLeg | null> {
    const query = new URLSearchParams({
      to: toInspectionId,
      lat: String(from.latitude),
      lng: String(from.longitude),
    });
    // `?? null` because an empty body now reads as `undefined` rather than
    // throwing — see `requestJson`. The schema accepts null and not undefined,
    // and "the router would not draw it" must not surface as a parse error.
    return navigationLegSchema.parse(
      (await getJson(`/api/v1/technician/navigation/leg?${query.toString()}`)) ?? null,
    );
  }
  /**
   * Where to fetch map tiles, and what to print beside them.
   *
   * The template points at our own backend. Google's key stays on the server:
   * one in the bundle is one published to every handset, and it cannot be
   * rotated without a store release — the same reasoning that keeps the
   * geocoding key off the browser key. The tile request carries this
   * technician's session header, exactly as the floor-plan document does.
   */
  async mapSession(options: MapSessionOptions): Promise<MapTileSession | null> {
    const baseUrl = environment.apiBaseUrl;
    if (!baseUrl) return null;
    const query = new URLSearchParams({
      mapType: options.mapType,
      theme: options.theme,
      traffic: String(options.traffic),
    });
    const body = mapAttributionSchema.parse(
      (await getJson(`/api/v1/technician/map-attribution?${query.toString()}`)) ?? null,
    );
    if (!body) return null;
    // Read once, here, rather than per tile: a viewport is tens of images and
    // `getSession` can touch the keychain, which on a locked iPhone is the one
    // call in this file that is genuinely expensive. A session lasts far longer
    // than the two-week tile session it is fetching, and the map remounts on
    // every navigation start, so a token that does rotate is picked up then.
    const session = await getSession();
    if (!session) return null;
    return {
      // `{z}/{x}/{y}` are the map's own placeholders, so they are concatenated
      // rather than passed through URLSearchParams, which percent-encodes the
      // braces and hands the tile route three literal `%7Bz%7D`s.
      tileUrlTemplate: `${resolveApiUrl(baseUrl, '/api/v1/technician/map-tiles')}/{z}/{x}/{y}?${query.toString()}`,
      attribution: body.attribution,
      tileHeaders: { authorization: `Bearer ${session.accessToken}` },
    };
  }
  async listPage(filters: InspectionListFilters = {}): Promise<InspectionPage> {
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? INSPECTION_PAGE_SIZE;
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    // One `status` carrying the whole set, which the backend splits. A chip is
    // a group of statuses, so filtering it server-side is the only way the
    // chip sees work beyond the first page.
    if (filters.statuses?.length) query.set('status', filters.statuses.join(','));
    if (filters.search?.trim()) query.set('search', filters.search.trim());
    if (filters.dueToday) query.set('dueToday', 'true');
    if (filters.scheduledOn) query.set('scheduledOn', filters.scheduledOn);
    if (filters.scheduledBefore) query.set('scheduledBefore', filters.scheduledBefore);
    if (filters.order) query.set('order', filters.order);
    const result = await cachedApiRecord(`inspections:${query.toString()}`, inspectionPageSchema, () =>
      getJson(`/api/v1/technician/inspections?${query.toString()}`),
    );
    return { ...result, items: await withSavedStarts(result.items) };
  }
  async jobDays(range: { from: string; to: string; statuses?: readonly InspectionStatus[] }) {
    const query = new URLSearchParams({ from: range.from, to: range.to });
    if (range.statuses?.length) query.set('status', range.statuses.join(','));
    // Cached like the list, so the calendar keeps its dots without signal.
    return cachedApiRecord(`job-days:${query.toString()}`, jobDaysSchema, () =>
      getJson(`/api/v1/technician/inspections/days?${query.toString()}`),
    );
  }
  async list(filters: InspectionListFilters = {}) {
    return (await this.listPage(filters)).items;
  }
  async get(id: string) {
    const inspection = await cachedApiRecord(`inspection:${id}`, inspectionSchema, () =>
      getJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}`),
    );
    return (await withSavedStarts([inspection]))[0]!;
  }
  async context(id: string) {
    const context = await cachedApiRecord(`inspection-context:${id}`, inspectionContextSchema, () =>
      getJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/context`),
    );
    await Promise.all([
      storeApiRecord(`inspection:${id}`, inspectionSchema, context.inspection),
      storeApiRecord(`property:${context.property.id}`, propertySchema, context.property),
      storeApiRecord(`inspection-rooms:${id}`, z.array(roomSchema), context.rooms),
      ...context.rooms.map((room) => storeApiRecord(`room:${room.id}`, roomSchema, room)),
    ]);
    return {
      ...context,
      inspection: (await withSavedStarts([context.inspection]))[0]!,
      rooms: (await withSavedCompletions(inspectedRooms(context.rooms))).map(withLocalRoomState),
    };
  }
  async report(id: string) {
    const report = await cachedApiRecord(`inspection-report:${id}`, reportSchema, () =>
      getJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/report`),
    );
    return { ...report, rooms: await withSavedCompletions(inspectedRooms(report.rooms)) };
  }
  /**
   * Start job, saved on the phone before it is sent (`sendSavedFirst`), with
   * the time it was pressed -- so a start the app was closed on, or that met no
   * signal, is sent on the next launch and still counts the job from the tap.
   */
  async start(id: string, startedAt: string = new Date().toISOString()) {
    const inspection = inspectionSchema.parse(
      await sendSavedFirst(
        { id: jobStartEntryId(id), kind: 'job-start', payload: { inspectionId: id, startedAt } },
        () =>
          writeJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/start`, 'POST', {
            startedAt,
          }),
      ),
    );
    await Promise.all([
      storeApiRecord(`inspection:${id}`, inspectionSchema, inspection),
      updateExistingApiRecord(`inspection-context:${id}`, inspectionContextSchema, (current) => ({
        ...current,
        inspection,
      })),
    ]);
    return inspection;
  }
  /**
   * The checklist as it stands, saved while the job is still being walked.
   *
   * Every tick, because the checklist is answered at the start of the job now
   * (the office, 2026-09-18) and a phone that dies at noon must not lose the
   * morning. Held on the device when the signal is gone, and the cached job is
   * patched so the screen shows what was ticked either way.
   */
  async saveServices(id: string, servicesReport: VisitServicesReport) {
    try {
      // Saved before it is sent, like every answer the screen draws at once: a
      // tick or a filter's score the app is closed on goes at the next launch,
      // and reads show it meanwhile (`withSavedStarts`).
      const saved = savedServicesSchema.parse(
        await sendSavedFirst(
          { id: `services:${id}`, kind: 'job-services', payload: { inspectionId: id, servicesReport } },
          () =>
            writeJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/services`, 'PATCH', {
              servicesReport,
            }),
        ),
      );
      // `sendSavedFirst` has removed the copy this reply answered, and only that
      // one: an older copy was replaced when this one was saved, and a newer
      // one is the next answer, still to be sent.
      await this.storeInspection(id, saved.inspection);
      return saved.inspection;
    } catch (error) {
      if (!(error instanceof QueuedOfflineError)) throw error;
      // The tick is kept, so the checklist has to read as ticked.
      await this.patchCachedInspection(id, { servicesReport });
      throw error;
    }
  }
  /** The area a job's filter photographs are filed under, made on the first one. */
  async filtersArea(id: string) {
    const area = filtersAreaSchema.parse(
      await writeJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/filters-area`, 'POST'),
    );
    return area.areaId;
  }
  /** The area a service's optional photographs are filed under, made on the first one. */
  async serviceArea(id: string, service: ReportableVisitService) {
    const area = filtersAreaSchema.parse(
      await writeJson(
        `/api/v1/technician/inspections/${encodeURIComponent(id)}/service-area/${encodeURIComponent(service)}`,
        'POST',
      ),
    );
    return area.areaId;
  }
  /** Nobody let the technician in: the office books the whole visit again. */
  async couldNotAccess(id: string, reason: string) {
    try {
      const inspection = inspectionSchema.parse(
        await queueOnConnectionFailure(
          { id: `no-access:${id}`, kind: 'job-no-access', payload: { inspectionId: id, reason } },
          () =>
            writeJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/no-access`, 'POST', {
              reason,
            }),
        ),
      );
      await this.storeInspection(id, inspection);
      return inspection;
    } catch (error) {
      if (!(error instanceof QueuedOfflineError)) throw error;
      // Off the technician's list, held or not: they cannot get in, and the
      // job must stop asking them to walk it.
      await this.patchCachedInspection(id, { status: 'TECHNICIAN_SUBMITTED' });
      throw error;
    }
  }
  /**
   * A press on a work order visit's clock (2026-12-21).
   *
   * Not held for later when there is no connection: the time of a pause is the
   * server's, and one sent an hour late would take the wrong hour out of the
   * visit. The technician is told and presses again.
   */
  async visitClock(
    id: string,
    press: { kind: 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE'; latitude?: number; longitude?: number; accuracyMeters?: number },
  ) {
    const answer = z
      .object({ pauses: z.array(z.object({ startedAt: z.string(), endedAt: z.string().nullable() })) })
      .parse(await writeJson(`/api/v1/technician/inspections/${encodeURIComponent(id)}/clock`, 'POST', press));
    await this.patchCachedInspection(id, { pauses: answer.pauses });
    return answer.pauses;
  }
  /** Keeps the cached job and the cached context in step, as `start` does. */
  private async storeInspection(id: string, inspection: Inspection) {
    await Promise.all([
      storeApiRecord(`inspection:${id}`, inspectionSchema, inspection),
      updateExistingApiRecord(`inspection-context:${id}`, inspectionContextSchema, (current) => ({
        ...current,
        inspection,
      })),
    ]);
  }
  private async patchCachedInspection(id: string, patch: Partial<Inspection>) {
    await Promise.all([
      updateExistingApiRecord(`inspection:${id}`, inspectionSchema, (current) => ({
        ...current,
        ...patch,
      })),
      updateExistingApiRecord(`inspection-context:${id}`, inspectionContextSchema, (current) => ({
        ...current,
        inspection: { ...current.inspection, ...patch },
      })),
    ]);
  }
  async complete(id: string, servicesReport?: VisitServicesReport, closingComments?: Partial<ClosingComments>) {
    /*
     * What this phone saved and has not sent goes first: an area submitted a
     * moment ago is sent behind the technician (`completeRoom`), and ending the
     * job before it lands would have the server refuse the job for an area it
     * has not been told about. Best effort -- with no signal the job cannot be
     * submitted either, and says so below.
     */
    await drainOfflineWrites(sendQueuedWrite).catch((error: unknown) => reportError(error, { source: 'offline-drain' }));
    // The videos this phone is still sending, each with an upload the server
    // knows of (2026-11-14): their rooms count as done, and the server waits
    // for them before the job goes to review.
    const stillSending = await videosStillSending(id);
    // The closing comments sit beside the services report on the body, as the
    // API reads them; none of it is sent when there is nothing to say.
    const bodyWith = (videos: readonly string[]) =>
      servicesReport || closingComments || videos.length
        ? {
            ...(servicesReport ? { servicesReport } : {}),
            ...closingComments,
            ...(videos.length ? { videosStillSending: videos } : {}),
          }
        : undefined;
    const path = `/api/v1/technician/inspections/${encodeURIComponent(id)}/complete`;
    const sent = await writeJson(path, 'POST', bodyWith(stillSending)).catch((error: unknown) => {
      /**
       * A server from before late videos refuses the field (a 400). Asked once
       * more without it, its own answer -- the rooms still sending, by name --
       * is what the technician sees, as before.
       */
      if (stillSending.length && error instanceof ApiRefusalError && error.status === 400)
        return writeJson(path, 'POST', bodyWith([]));
      throw error;
    });
    const inspection = inspectionSchema.parse(sent);
    await Promise.all([
      storeApiRecord(`inspection:${id}`, inspectionSchema, inspection),
      updateExistingApiRecord(`inspection-context:${id}`, inspectionContextSchema, (current) => ({
        ...current,
        inspection,
      })),
    ]);
    return inspection;
  }
  async rooms(inspectionId: string) {
    const rooms = await cachedApiRecord(
      `inspection-rooms:${inspectionId}`,
      z.array(roomSchema),
      () => getJson(`/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}/rooms`),
    );
    return (await withSavedCompletions(inspectedRooms(rooms))).map(withLocalRoomState);
  }
  async room(roomId: string) {
    const room = await cachedApiRecord(`room:${roomId}`, roomSchema, () =>
      getJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}`),
    );
    return withLocalRoomState((await withSavedCompletions([room]))[0]!);
  }
  async evidenceRequests(inspectionId: string) {
    return cachedApiRecord(`evidenceRequests:${inspectionId}`, evidenceRequestSchema, () =>
      getJson(
        `/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}/evidence-requests`,
      ),
    );
  }
  async openEvidenceRequests() {
    // Cached under a key with no inspection id: this is the whole outstanding
    // list, and it is what the requests tab reads offline.
    return cachedApiRecord('openEvidenceRequests', openEvidenceRequestSchema, () =>
      getJson('/api/v1/technician/evidence-requests'),
    );
  }
  async resolveEvidenceRequest(requestId: string) {
    await writeJson(
      `/api/v1/technician/evidence-requests/${encodeURIComponent(requestId)}/resolve`,
      'POST',
    );
  }
  /**
   * The area's checklist, with every answer saved on this phone and not yet
   * confirmed laid over it (`savedChecklistAnswers`): an answer the app was
   * closed on, or that met no signal, is still answered when the screen is
   * opened again (the office, 2026-09-30: answered rows "are gone" on coming
   * back).
   */
  async roomChecklist(roomId: string) {
    const items = await cachedApiRecord(`roomChecklist:${roomId}`, checklistSchema, () =>
      getJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/checklist`),
    );
    const saved = await savedChecklistAnswers(roomId).catch(() => new Map<string, Record<string, unknown>>());
    return saved.size ? items.map((item) => (saved.has(item.id) ? { ...item, ...saved.get(item.id) } : item)) : items;
  }
  /**
   * Records how one checklist item was found.
   *
   * Queued when the network is gone, like a skip or a note — a technician
   * standing in a unit with no signal is exactly who is filling this in, and
   * losing the assessment would mean walking the room again.
   *
   * The queue id is per item, so a re-score before the queue drains replaces
   * the pending entry rather than sending two conflicting assessments.
   *
   * Saved before it is sent (`sendSavedFirst`), so an answer the app is closed
   * on is sent at the next launch; and nothing is re-read afterwards. It used
   * to fetch the whole list after every answer and hand it to the screen,
   * which drew over any answer still being sent (the office, 2026-09-30: a Y or
   * N "cleared out by itself").
   */
  async recordChecklistItem(roomId: string, itemId: string, assessment: ChecklistAssessment): Promise<void> {
    const body = {
      isClean: assessment.isClean ?? null,
      isUndamaged: assessment.isUndamaged ?? null,
      isWorking: assessment.isWorking ?? null,
      comment: assessment.comment ?? null,
      numericValue: assessment.numericValue ?? null,
      textValue: assessment.textValue ?? null,
      // Where in the recording it was answered. Built explicitly here, so a
      // field added to ChecklistAssessment and not to this object is silently
      // dropped before it ever leaves the phone.
      videoTimestampSeconds: assessment.videoTimestampSeconds ?? null,
    };
    try {
      await sendSavedFirst(
        {
          id: `checklist:${roomId}:${itemId}`,
          kind: 'checklist-assessment',
          payload: { roomId, itemId, ...body },
        },
        () =>
          writeJson(
            `/api/v1/technician/rooms/${encodeURIComponent(roomId)}/checklist/${encodeURIComponent(itemId)}`,
            'PUT',
            body,
          ),
      );
    } catch (error) {
      /**
       * A queued write still has to show on screen.
       *
       * Offline is the normal case for this form — a technician in a unit with
       * no signal is exactly who is filling it in. Letting the error through
       * untouched would leave the cached list saying "unassessed", so their
       * answers would visibly vanish the moment they looked away, even though
       * the queue is holding them safely.
       */
      if (error instanceof QueuedOfflineError)
        await updateExistingApiRecord(`roomChecklist:${roomId}`, checklistSchema, (current) =>
          current.map((item) => (item.id === itemId ? { ...item, ...body } : item)),
        );
      throw error;
    }
  }
  /**
   * Corrects an area this technician added.
   *
   * Not queued offline like a note or a skip: the server decides whether the
   * area is theirs to change, and a rename held on the device would look
   * accepted for hours before being refused.
   */
  async updateArea(roomId: string, input: UpdateAreaInput) {
    const room = withLocalRoomState(
      roomSchema.parse(
        await writeJson(
          `/api/v1/technician/rooms/${encodeURIComponent(roomId)}/area`,
          'PATCH',
          input,
        ),
      ),
    );
    await this.persistRoom(room);
    return room;
  }
  async addArea(inspectionId: string, input: AddAreaInput) {
    const room = withLocalRoomState(
      roomSchema.parse(
        await writeJson(
          `/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}/areas`,
          'POST',
          input,
        ),
      ),
    );
    await Promise.all([
      storeApiRecord(`room:${room.id}`, roomSchema, room),
      updateApiRecord(`inspection-rooms:${inspectionId}`, z.array(roomSchema), (current = []) =>
        current.some((item) => item.id === room.id) ? current : [...current, room],
      ),
      updateExistingApiRecord(
        `inspection-context:${inspectionId}`,
        inspectionContextSchema,
        (current) => ({
          ...current,
          rooms: current.rooms.some((item) => item.id === room.id)
            ? current.rooms
            : [...current.rooms, room],
        }),
      ),
    ]);
    return room;
  }
  // Both are held rather than lost when the network is gone, and both are safe
  // to replay because they set a value: sending either twice lands on the same
  // state. An appending write could not be queued this way.
  async updateRoomNote(roomId: string, note: string) {
    const room = roomSchema.parse(
      await queueOnConnectionFailure(
        { id: `note:${roomId}`, kind: 'room-note', payload: { roomId, note } },
        () =>
          writeJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/note`, 'PATCH', {
            note,
          }),
      ),
    );
    await this.persistRoom(room);
    return room;
  }
  /**
   * Not queued offline like a skip or a note.
   *
   * A removal is refused outright when the area holds evidence, and that
   * refusal is the point — queuing it would report success on the handset and
   * fail silently later, against exactly the guard that protects a
   * technician's own work.
   */
  async removeRoom(roomId: string) {
    return (await writeJson(
      `/api/v1/technician/rooms/${encodeURIComponent(roomId)}`,
      'DELETE',
    )) as { id: string; removed: boolean; name: string };
  }
  async skipRoom(roomId: string, reason?: string) {
    try {
      const room = roomSchema.parse(
        await queueOnConnectionFailure(
          { id: `skip:${roomId}`, kind: 'room-skip', payload: { roomId, reason } },
          () =>
            writeJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/skip`, 'POST', {
              reason,
            }),
        ),
      );
      await this.persistRoom(room);
      return room;
    } catch (error) {
      /**
       * A held skip still has to show on screen.
       *
       * Reported from the field 2026-09-10: an area marked skipped went on
       * offering "Begin walkthrough" and a button still reading "Mark as
       * skipped". #171 corrected what those controls say about a skipped area;
       * this is why one could still be looking at an area the app did not think
       * was skipped. The skip was safely queued and nothing on screen said so.
       *
       * `skipReason` goes in with it so the screen explains the skip rather
       * than showing a bare state with no account of it.
       */
      if (error instanceof QueuedOfflineError)
        await this.patchCachedRoom(roomId, {
          completionStatus: 'SKIPPED',
          skipReason: reason?.trim() || null,
        });
      throw error;
    }
  }
  /**
   * Marks an area done — after making sure the evidence for it has gone.
   *
   * Two separate things were wrong here, and they compounded.
   *
   * The server decides whether an area may be completed by counting
   * `InspectionPhoto` rows, so an occupied area photographed but not yet
   * uploaded was refused. That is every occupied area for the first fifteen
   * seconds after the shutter, because the review window holds a fresh
   * photograph back on purpose — and it is every occupied area *for ever* in a
   * property with no signal. `flushRoomSnapshotsNow` settles the first case by
   * ending the hold: completing an area is a stronger statement than the hold
   * was waiting for.
   *
   * The second is that this was the only technician write that failed hard
   * offline. A note, a skip, a checklist answer and a summary confirmation are
   * all queued and replayed; the one action that *finishes* an area was not, so
   * a technician in a basement could document a room and then not close it.
   * Queuing it is safe for the same reason a skip is: it sets a value rather
   * than appending one, and the server writes the same COMPLETED row however
   * many times it arrives.
   *
   * This is the distinction `removeRoom` above does not meet, and the contrast
   * is the point — a removal is *refused* when the area holds evidence, so
   * queuing one would report a success the server is going to deny. A
   * completion held here will succeed, because the queue delivers the
   * photographs that justify it first.
   */
  /**
   * Submit Evidence, sent behind the technician (the office, 2026-09-30).
   *
   * The screen goes back on the tap, so this is saved before it is sent
   * (`sendSavedFirst`): the area's photographs and its completion survive the
   * app being closed or the signal going, and reads show the area submitted
   * meanwhile (`withSavedCompletions`). The photographs go first, because the
   * server counts them before it completes the area.
   *
   * Refused only because the area's video is still uploading from this phone,
   * it is held like a submission with no signal, and sent when the upload
   * finishes (`RecordingStillUploadingError`).
   */
  async completeRoom(roomId: string) {
    try {
      const room = roomSchema.parse(
        await sendSavedFirst(
          { id: `complete:${roomId}`, kind: 'room-complete', payload: { roomId } },
          async () => {
            await flushRoomSnapshotsNow(roomId);
            try {
              return await writeJson(
                `/api/v1/technician/rooms/${encodeURIComponent(roomId)}/complete`,
                'POST',
              );
            } catch (error) {
              if (completionWaitsForRecording(error, roomId)) throw new RecordingStillUploadingError();
              throw error;
            }
          },
        ),
      );
      await this.persistRoom(room);
      return room;
    } catch (error) {
      /**
       * A held completion still has to show on screen.
       *
       * Same reasoning as the queued checklist answer above: without this the
       * area a technician just finished reads back as unfinished, which is
       * indistinguishable from the app having lost it. The server's own row
       * replaces this the moment the queue drains.
       */
      // Not when it waits only for the area's own video: that area is not
      // completed until the server has the video, and reading it as completed
      // let End job be pressed while it was still sending (2026-10-12). It
      // reads as uploading meanwhile (`withLocalRoomState`).
      if (error instanceof QueuedOfflineError && error.reason !== 'upload')
        await this.patchCachedRoom(roomId, { completionStatus: 'COMPLETED' });
      throw error;
    }
  }

  /**
   * Change Evidence (the office, 2026-09-30): a submitted area back to work,
   * as though it had not been submitted. Saved before it is sent, like the
   * submission it undoes, and read as reopened meanwhile (`withRoomStatesSaved`).
   */
  async reopenRoom(roomId: string) {
    // A submission still waiting for the area's video is undone here, before it
    // is ever sent. Left queued, it would go once the upload finished -- after
    // this reopen, which the server answers for an area not yet completed by
    // changing nothing -- and the area would end up submitted.
    if (roomRecordingStillUploading(roomId)) await dropQueuedWrite(`complete:${roomId}`);
    try {
      const room = roomSchema.parse(
        await sendSavedFirst({ id: `reopen:${roomId}`, kind: 'room-reopen', payload: { roomId } }, () =>
          writeJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/reopen`, 'POST'),
        ),
      );
      await this.persistRoom(room);
      return room;
    } catch (error) {
      if (error instanceof QueuedOfflineError)
        await this.patchCachedRoom(roomId, { completionStatus: 'NOT_STARTED' });
      throw error;
    }
  }

  /**
   * The photographs an area's new evidence replaced, removed on the server.
   *
   * One entry per replacement, not one per area: a second Change Evidence
   * before the first has been sent must not overwrite the first's list, or the
   * photographs it named would stay.
   */
  async replaceRoomEvidence(roomId: string, photoKeys: readonly string[], photoIds: readonly string[]) {
    if (!photoKeys.length && !photoIds.length) return;
    await sendSavedFirst(
      {
        id: `replace:${roomId}:${Date.now()}`,
        kind: 'room-replace-evidence',
        payload: { roomId, photoKeys: [...photoKeys], photoIds: [...photoIds] },
      },
      () =>
        writeJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/evidence/replace`, 'POST', {
          photoKeys,
          photoIds,
        }),
    );
  }

  /**
   * Mirrors a write held offline into the three records `persistRoom` keeps.
   *
   * Every queued mutation has the same hole: `queueOnConnectionFailure` throws
   * `QueuedOfflineError` instead of returning a room, so the `persistRoom` call
   * after it never runs and the cache keeps the state the area had *before* the
   * technician acted. The screen then reads back the old row — an area just
   * skipped still offering "Begin walkthrough", an area just completed still
   * reading as unfinished — which is indistinguishable from the app having
   * ignored the tap.
   *
   * `recordChecklistItem` already patched its own cached list for exactly this
   * reason, with exactly this reasoning. This is that fix, generalised to the
   * room records, so the next queued write does not have to rediscover it.
   *
   * The server's own row replaces all of it the moment the queue drains.
   */
  private async patchCachedRoom(roomId: string, patch: Partial<z.input<typeof roomSchema>>) {
    const room = await updateExistingApiRecord(`room:${roomId}`, roomSchema, (current) => ({
      ...current,
      ...patch,
    }));
    if (!room) return;
    await Promise.all([
      updateExistingApiRecord(
        `inspection-rooms:${room.inspectionId}`,
        z.array(roomSchema),
        (current) => current.map((item) => (item.id === roomId ? { ...item, ...patch } : item)),
      ),
      updateExistingApiRecord(
        `inspection-context:${room.inspectionId}`,
        inspectionContextSchema,
        (current) => ({
          ...current,
          rooms: current.rooms.map((item) => (item.id === roomId ? { ...item, ...patch } : item)),
        }),
      ),
    ]);
  }

  /**
   * Records that the technician read the AI summary and it matches the area.
   *
   * Queued like a skip, because losing signal between reading the summary and
   * tapping confirm should not cost the technician the attestation.
   */
  async confirmRoomSummary(roomId: string) {
    const room = roomSchema.parse(
      await queueOnConnectionFailure(
        { id: `confirm-summary:${roomId}`, kind: 'room-confirm-summary', payload: { roomId } },
        () =>
          writeJson(
            `/api/v1/technician/rooms/${encodeURIComponent(roomId)}/confirm-summary`,
            'POST',
          ),
      ),
    );
    await this.persistRoom(room);
    return room;
  }

  private async persistRoom(room: z.output<typeof roomSchema>) {
    await Promise.all([
      storeApiRecord(`room:${room.id}`, roomSchema, room),
      updateApiRecord(
        `inspection-rooms:${room.inspectionId}`,
        z.array(roomSchema),
        (current = []) => {
          const next = current.map((item) => (item.id === room.id ? room : item));
          return next.some((item) => item.id === room.id) ? next : [...next, room];
        },
      ),
      updateExistingApiRecord(
        `inspection-context:${room.inspectionId}`,
        inspectionContextSchema,
        (current) => ({
          ...current,
          rooms: current.rooms.map((item) => (item.id === room.id ? room : item)),
        }),
      ),
    ]);
  }
}

export class ApiFloorPlanRepository implements FloorPlanRepository {
  async get(propertyId: string) {
    const plan = floorPlanSchema.parse(
      await getJson(`/api/v1/technician/properties/${encodeURIComponent(propertyId)}/floor-plan`),
    );
    if (!plan) return null;
    const session = await getSession();
    if (!session) throw new SessionExpiredError();
    return {
      ...plan,
      contentSources: environment.apiBaseUrls.map((baseUrl) => ({
        uri: resolveApiUrl(baseUrl, plan.contentPath),
        headers: { authorization: `Bearer ${session.accessToken}` },
      })),
    };
  }
  rooms = async (_propertyId: string, inspectionId: string) =>
    new ApiInspectionRepository().rooms(inspectionId);
}

export class ApiMediaRepository implements MediaRepository {
  async playback(mediaId: string) {
    return (await getJson(
      `/api/v1/inspection-videos/${encodeURIComponent(mediaId)}/playback`,
    )) as VideoPlaybackResponse;
  }

  async listForRoom(roomId: string) {
    const localRecords = useDemoStore
      .getState()
      .media.filter(
        (item) =>
          item.ownerUserId === useDemoStore.getState().selectedUserId &&
          item.roomId === roomId &&
          item.id.startsWith('local-media-'),
      );
    let records: {
      id: string;
      inspectionId: string;
      inspectionAreaId: string;
      durationSeconds: number;
      recordingType?: 'PRIMARY_AREA' | 'ADDITIONAL_ISSUE';
      label?: string | null;
      category?: string | null;
      createdAt: string;
    }[];
    try {
      records = z
        .array(
          z.object({
            id: z.string(),
            inspectionId: z.string(),
            inspectionAreaId: z.string(),
            durationSeconds: z.number(),
            recordingType: z.enum(['PRIMARY_AREA', 'ADDITIONAL_ISSUE']).optional(),
            label: z.string().nullish(),
            category: z.string().nullish(),
            createdAt: z.string(),
          }),
        )
        .parse(await getJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/media`));
    } catch (error) {
      if (localRecords.length) return localRecords;
      throw error;
    }
    const remoteRecords = records.map((record) => ({
      id: record.id,
      inspectionId: record.inspectionId,
      roomId: record.inspectionAreaId,
      recordingType: record.recordingType ?? 'PRIMARY_AREA',
      label: record.label ?? undefined,
      category: (record.category ?? undefined) as LocalMedia['category'],
      uri: '',
      durationSeconds: record.durationSeconds,
      estimatedSizeMb: 0,
      recordedAt: record.createdAt,
      note: '',
    }));
    // Keep the durable local file after server confirmation, but show the
    // authoritative server record once it exists so the room never displays a
    // duplicate recording.
    return remoteRecords.length ? remoteRecords : localRecords;
  }
  async save(input: Omit<LocalMedia, 'id' | 'recordedAt'>) {
    const media: LocalMedia = {
      ...input,
      id: `local-media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ownerUserId: useDemoStore.getState().selectedUserId ?? undefined,
      recordedAt: new Date().toISOString(),
    };
    useDemoStore.getState().saveMedia(media);
    return media;
  }
  async photosForRoom(roomId: string) {
    // Cached so a technician re-opening an area without signal still sees how
    // much evidence exists there. Without it the completion checklist reports
    // zero photos offline, which reads as "you have not documented this".
    return cachedApiRecord(`room-photos:${roomId}`, z.array(roomPhotoSchema), () =>
      getJson(`/api/v1/technician/rooms/${encodeURIComponent(roomId)}/photos`),
    );
  }
}

/** The recordings being sent; see `upload-slots`. */
const uploadSlots = createUploadSlots();

export class ApiUploadRepository implements UploadRepository {
  async list() {
    const localRecords = localUploads();
    try {
      const remoteRecords = z
        .array(uploadSchema)
        .parse(await getJson('/api/v1/technician/uploads'));
      /**
       * A recording the server now holds is the server's to describe.
       *
       * A walkthrough sent to Cloudflare stays in this queue as COMPLETED, still
       * "processing", and nothing ever moved it on: its id is the phone's, and
       * the server lists the same video under its own (`serverVideoId`). So the
       * list showed it twice, the copy here said "processing" for good, and
       * `useUploads` polled every five seconds for as long as the app was open
       * -- on every phone that had ever sent a video (2026-10-06). Handed over
       * once the server says the bytes arrived, which is Cloudflare's webhook:
       * until then this copy is the only one that knows the upload finished.
       */
      const arrived = new Set(
        remoteRecords.filter((remote) => remote.status === 'COMPLETED').map((remote) => remote.mediaId),
      );
      const handedOver = localRecords.filter(
        (local) => local.status === 'COMPLETED' && local.serverVideoId && arrived.has(local.serverVideoId),
      );
      if (handedOver.length) {
        const { media, removeMedia, removeUpload } = useDemoStore.getState();
        handedOver.forEach((local) => {
          removeUpload(local.id);
          // And the file, now the server holds it; see `releaseUploadedRecording`.
          const recording = media.find((item) => item.id === local.mediaId);
          if (recording) {
            releaseUploadedRecording(recording.uri);
            removeMedia(recording.id);
          }
        });
      }
      const kept = localRecords.filter((local) => !handedOver.includes(local));
      return [
        ...kept,
        ...remoteRecords.filter(
          (remote) =>
            !kept.some(
              (local) => local.mediaId === remote.mediaId || local.serverVideoId === remote.mediaId,
            ),
        ),
      ];
    } catch (error) {
      if (localRecords.length) return localRecords;
      throw error;
    }
  }
  async enqueue(media: LocalMedia) {
    if (!media.ownerUserId || media.ownerUserId !== useDemoStore.getState().selectedUserId)
      throw new Error('This recording belongs to a different technician session.');
    const existing = localUploads().find((item) => item.mediaId === media.id);
    if (existing) return existing;
    const item: UploadItem = {
      id: `local-upload-${media.id}`,
      ownerUserId: media.ownerUserId,
      mediaId: media.id,
      inspectionId: media.inspectionId,
      roomId: media.roomId,
      recordingType: media.recordingType ?? 'PRIMARY_AREA',
      label: media.label,
      category: media.category,
      relatedFindingId: media.relatedFindingId,
      propertyAddress: media.propertyAddress ?? 'Assigned property',
      roomName: media.roomName ?? 'Room evidence',
      durationSeconds: media.durationSeconds,
      estimatedSizeMb: media.estimatedSizeMb,
      status: 'PENDING',
      progress: 0,
      processingStatus: 'NOT_STARTED',
      processingProgress: 0,
      attemptCount: 0,
      createdAt: new Date().toISOString(),
      operationId: `upload:${media.id}`,
      __sync: { state: 'OFFLINE_PENDING', operationId: `upload:${media.id}` },
    };
    useDemoStore.getState().enqueueUpload(item);
    void this.tick();
    return item;
  }
  async pause(id: string) {
    this.updateLocal(id, { status: 'PAUSED' });
  }
  async resume(id: string) {
    this.updateLocal(id, {
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: undefined,
      lastError: undefined,
    });
    void this.tick();
  }
  async retry(id: string) {
    this.updateLocal(id, {
      status: 'PENDING',
      progress: 0,
      attemptCount: 0,
      nextAttemptAt: undefined,
      lastError: undefined,
    });
    void this.tick();
  }
  async retryProcessing(id: string) {
    if (localUploads().some((item) => item.id === id)) {
      this.updateLocal(id, { processingStatus: 'NOT_STARTED', processingProgress: 0 });
      return;
    }
    // Server-backed uploads: id is the media id — ask the backend to re-run
    // transcription and AI analysis.
    await writeJson(`/api/v1/technician/media/${encodeURIComponent(id)}/reprocess`, 'POST');
  }
  async remove(id: string) {
    if (!localUploads().some((item) => item.id === id))
      return unavailable('Server-backed uploads cannot be removed from the device.');
    useDemoStore.getState().removeUpload(id);
  }

  // Push one durable local recording per pass. A global foreground runner calls
  // this independently of the Uploads screen, so field work can continue while
  // transfers happen and interrupted uploads recover when the app resumes. Up
  // to two run at once, each its own call; see `upload-slots`.
  tick = async (): Promise<boolean> => {
    // Nothing goes up in Low Power Mode on a low battery over mobile data,
    // unless the technician said send now; see `video-hold`.
    if (!videoGate().allowed) return false;
    // A recording that stopped moving no longer keeps the others waiting
    // (`SLOT_STALLED_AFTER_MS`); the office hears of it once, with its job.
    for (const id of uploadSlots.newlyStalled()) {
      const stalled = localUploads().find((item) => item.id === id);
      if (stalled)
        reportVideoProblem(
          stalled,
          `It held its place for ${Math.round(SLOT_STALLED_AFTER_MS / 60_000)} minutes with the app open and moved nothing; the others go beside it. ${stalled.lastError ?? ''}`.trim(),
          'stalled',
        );
    }
    const conditions = { filming: isCaptureActive(), handOverNow: platformStartsTransfersNow() };
    const nativeUploader = nativeWholeFileSender() !== undefined;
    const now = Date.now();
    /**
     * The first recording that is due and may start beside what is already
     * going: during a take, or beside another upload, only one sent whole.
     * Chosen and claimed with nothing awaited in between, so a second tick
     * running alongside never takes the same one.
     */
    const next = localUploads()
      .filter(
        (item) =>
          !uploadSlots.holds(item.id) &&
          (item.status === 'UPLOADING' ||
            (item.status === 'PENDING' &&
              (!item.nextAttemptAt || new Date(item.nextAttemptAt).getTime() <= now))),
      )
      .map((item) => ({
        item,
        plan: uploadPlan(
          {
            sizeBytes: item.fileSize ?? Math.round(item.estimatedSizeMb * 1024 * 1024),
            uploadedBytes: item.uploadedBytes,
            lastError: item.lastError,
          },
          nativeUploader,
        ),
      }))
      .find(({ plan }) => uploadSlots.mayStart(plan, conditions));
    if (!next) return false;
    const pending = next.item;
    uploadSlots.start(pending.id, next.plan);
    noteUploading(true);
    const store = useDemoStore.getState();
    try {
      const media = store.media.find((item) => item.id === pending.mediaId);
      if (!media?.uri) {
        failUpload(pending, 'The recording file is no longer on this device. Record the room again.');
        return true;
      }
      const fileInfo = await LegacyFileSystem.getInfoAsync(media.uri);
      if (!fileInfo.exists) {
        failUpload(pending, 'The recording file is no longer on this device. Record the room again.');
        return true;
      }
      /**
       * The session, asked for only where the server is.
       *
       * Resuming against an upload link already held talks to Cloudflare alone
       * and needs no token. Asking up front stopped a walkthrough the moment its
       * token ran out on a locked phone -- exactly when the token cannot be
       * renewed -- with the link good for most of an hour still.
       */
      const requireSession = async () => {
        const session = await getSession();
        if (!session) throw new SessionExpiredError();
        return session;
      };
      const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
      if (!baseUrl)
        throw new Error('The TexasRenters API URL is not configured for this app build.');
      store.updateUpload(pending.id, {
        status: 'UPLOADING',
        // Resuming, so progress starts where Cloudflare confirmed it, not at 0.
        progress: pending.uploadedBytes && pending.fileSize ? pending.progress : 0,
        lastError: undefined,
      });

      // Cloudflare Stream first: the bytes go device → Cloudflare and never
      // through this backend. `unavailable` means the deployment has no Stream
      // credentials yet, in which case the original multipart path below still
      // runs — video capture must not stop while an account is being set up.
      const streamOutcome = await runStreamUpload({
        item: pending,
        localUri: media.uri,
        fileSize: fileInfo.size ?? 0,
        mimeType: 'video/mp4',
        filename: `${pending.roomName || 'recording'}.mp4`.replace(/\s+/g, '-').toLowerCase(),
        signal: undefined,
        // Held videos wait, whichever way they go. Chunks also wait for a take
        // to end, and for any other upload; a whole file is let go during one.
        shouldPause: (path) =>
          !videoGate().allowed || (path === 'chunks' && !uploadSlots.mayChunk(pending.id, isCaptureActive())),
        createSession: async () =>
          createStreamUploadSession({
            baseUrl,
            accessToken: (await requireSession()).accessToken,
            inspectionAreaId: pending.roomId,
            recordingType: pending.recordingType ?? 'PRIMARY_AREA',
            filename: `${pending.roomName || 'recording'}.mp4`,
            mimeType: 'video/mp4',
            fileSize: fileInfo.size ?? 0,
            durationSeconds: Math.max(1, Math.round(media.durationSeconds)),
            localQueueId: pending.id,
            idempotencyKey: media.id,
            recordedAt: media.recordedAt,
            capture: streamCaptureOf(media, pending.recordingType ?? 'PRIMARY_AREA'),
          }),
        persist: (patch) => {
          store.updateUpload(pending.id, patch);
          uploadSlots.moved(pending.id);
        },
      });

      if (streamOutcome.kind === 'uploaded') {
        // Uploaded, not ready: Cloudflare still has to encode it. Claiming
        // completion here would tell a technician their evidence was viewable
        // when it is not.
        store.updateUpload(pending.id, {
          status: 'COMPLETED',
          progress: 100,
          // The transfer is done; the video is not. VIDEO_PROCESSING is the
          // existing vocabulary for "Cloudflare still has work to do", and
          // saying READY here would show a technician a playable recording that
          // is not yet playable.
          processingStatus: 'VIDEO_PROCESSING',
          lastError: undefined,
        });
        return true;
      }
      if (streamOutcome.kind === 'paused') {
        // Waiting, not failing: no attempt spent, no backoff, no error shown.
        // False, so this drain stops here until the take ends or the hold lifts.
        store.updateUpload(pending.id, { status: 'PENDING', lastError: undefined });
        return false;
      }
      if (streamOutcome.kind === 'failed') {
        const attemptCount = (pending.attemptCount ?? 0) + 1;
        if (!streamOutcome.retryable) reportVideoProblem({ ...pending, attemptCount }, streamOutcome.message, 'failed');
        else if (attemptCount === VIDEO_STUCK_AFTER_ATTEMPTS)
          reportVideoProblem({ ...pending, attemptCount }, streamOutcome.message, 'stuck');
        // Stopped for sending nothing with the app open: retried like any
        // other, and said once, since it is the queue's own trouble.
        else if (streamOutcome.message.includes(STALLED_MESSAGE))
          reportVideoProblem({ ...pending, attemptCount }, streamOutcome.message, 'stalled');
        store.updateUpload(pending.id, {
          status: streamOutcome.retryable ? 'PENDING' : 'FAILED',
          lastError: streamOutcome.message,
          attemptCount,
          // Same curve as `deferForRetry`, but progress is deliberately not
          // reset: the bytes Cloudflare confirmed are still there, and showing
          // 0% would tell a technician a 40-minute upload had been thrown away.
          ...(streamOutcome.retryable
            ? {
                nextAttemptAt: new Date(
                  Date.now() +
                    Math.min(60, 2 ** Math.min((pending.attemptCount ?? 0) + 1, 6)) * 1_000,
                ).toISOString(),
              }
            : {}),
        });
        return true;
      }
      // Additional labeled clips post to a separate endpoint that keeps the
      // primary walkthrough intact and carries the label/category metadata.
      const isAdditional = pending.recordingType === 'ADDITIONAL_ISSUE';
      const endpoint = isAdditional
        ? `/api/v1/technician/rooms/${encodeURIComponent(pending.roomId)}/videos`
        : `/api/v1/technician/rooms/${encodeURIComponent(pending.roomId)}/media`;
      const parameters: Record<string, string> = {
        // The media id is stable across retries, so the backend can
        // deduplicate re-sent recordings.
        idempotencyKey: media.id,
        durationSeconds: String(Math.max(1, Math.round(media.durationSeconds))),
      };
      if (!isAdditional && media.captureSummary) {
        parameters.captureSessionId = media.captureSummary.sessionId;
        parameters.capturePolicyVersion = media.captureSummary.policyVersion;
        parameters.coverageStatus = media.captureSummary.coverageStatus;
        parameters.sensorConfidence = media.captureSummary.sensorConfidence;
        parameters.clockwiseRotationDegrees = String(media.captureSummary.clockwiseRotationDegrees);
        parameters.counterClockwiseRotationDegrees = String(
          media.captureSummary.counterClockwiseRotationDegrees,
        );
        parameters.returnedToStart = String(media.captureSummary.returnedToStart);
        parameters.sensorSupported = String(media.captureSummary.sensorSupported);
        parameters.manualConfirmation = String(media.captureSummary.manualConfirmation);
        parameters.evidenceComplete = String(media.captureSummary.evidenceComplete);
        parameters.snapshotCount = String(media.captureSummary.snapshotCount);
        parameters.findingMarkerCount = String(media.captureSummary.findingMarkerCount);
        if (media.captureSummary.startHeadingDegrees !== undefined)
          parameters.startHeadingDegrees = String(media.captureSummary.startHeadingDegrees);
        if (media.captureSummary.endHeadingDegrees !== undefined)
          parameters.endHeadingDegrees = String(media.captureSummary.endHeadingDegrees);
      }
      // Moments the technician marked while the camera kept rolling. Sent as a
      // comma-separated list because the upload is multipart form data, where
      // every parameter is a string anyway.
      if (!isAdditional && media.frameMarkersMs?.length) {
        parameters.frameMarkersMs = media.frameMarkersMs.join(',');
      }
      if (isAdditional) {
        parameters.label = (pending.label ?? media.label ?? 'Additional clip').slice(0, 120);
        if (pending.category ?? media.category)
          parameters.category = (pending.category ?? media.category) as string;
        if (pending.relatedFindingId ?? media.relatedFindingId)
          parameters.relatedFindingId = (pending.relatedFindingId ??
            media.relatedFindingId) as string;
      }
      const session = await requireSession();
      const task = LegacyFileSystem.createUploadTask(
        resolveApiUrl(baseUrl, endpoint),
        media.uri,
        {
          httpMethod: 'POST',
          uploadType: LegacyFileSystem.FileSystemUploadType.MULTIPART,
          fieldName: 'file',
          mimeType: 'video/mp4',
          parameters,
          headers: { authorization: `Bearer ${session.accessToken}` },
          // Stated explicitly rather than relying on the default: an in-flight
          // transfer must survive the technician locking the phone or switching
          // apps mid-room. The native session keeps going and retries through
          // connection drops; the promise settles when the app is next
          // foregrounded. Android ignores this and is always background.
          sessionType: LegacyFileSystem.FileSystemSessionType.BACKGROUND,
        },
        (progress) => {
          if (progress.totalBytesExpectedToSend > 0)
            useDemoStore.getState().updateUpload(pending.id, {
              progress: Math.min(0.99, progress.totalBytesSent / progress.totalBytesExpectedToSend),
            });
        },
      );
      const result = await task.uploadAsync();
      if (!result || result.status < 200 || result.status >= 300) {
        let message: string | undefined;
        try {
          message = (JSON.parse(result?.body ?? '{}') as { message?: string }).message;
        } catch {
          message = undefined;
        }
        if (!result || result.status >= 500) {
          this.deferForRetry(
            pending,
            message ?? 'The server is temporarily unavailable. Upload will retry automatically.',
          );
        } else {
          failUpload(pending, message ?? `Upload failed (${result.status}). Tap retry to resend.`);
        }
        return true;
      }
      // The backend now owns this recording; drop the local queue entry so the
      // uploads list shows the server-backed item instead.
      store.removeUpload(pending.id);
      return true;
    } catch (error) {
      this.deferForRetry(
        pending,
        error instanceof Error
          ? error.message
          : 'The network is unavailable. Upload will retry automatically.',
      );
      return true;
    } finally {
      uploadSlots.finish(pending.id);
      noteUploading(uploadSlots.size > 0);
    }
  };

  private updateLocal(id: string, update: Partial<UploadItem>) {
    if (!localUploads().some((item) => item.id === id))
      return unavailable('Server-backed uploads are managed by the TexasRenters platform.');
    useDemoStore.getState().updateUpload(id, update);
  }

  private deferForRetry(item: UploadItem, message: string) {
    const attemptCount = (item.attemptCount ?? 0) + 1;
    // A video retries for as long as it takes, so it never turns FAILED by
    // itself; one still not sent after this many tries is reported, once.
    if (attemptCount === VIDEO_STUCK_AFTER_ATTEMPTS) reportVideoProblem({ ...item, attemptCount }, message, 'stuck');
    const delaySeconds = Math.min(60, 2 ** Math.min(attemptCount, 6));
    useDemoStore.getState().updateUpload(item.id, {
      status: 'PENDING',
      progress: 0,
      attemptCount,
      nextAttemptAt: new Date(Date.now() + delaySeconds * 1_000).toISOString(),
      lastError: `${message} Saved safely on this device; retrying automatically.`,
    });
  }
}

/**
 * A recording that will not be sent again by itself, marked so and reported
 * with its job and area (2026-12-02). Until then a FAILED video said so on the
 * phone alone, and the office learned of it only when the visit came in short.
 */
function failUpload(item: UploadItem, lastError: string) {
  useDemoStore.getState().updateUpload(item.id, { status: 'FAILED', lastError });
  reportVideoProblem(item, lastError, 'failed');
}

function localUploads() {
  const state = useDemoStore.getState();
  return state.uploads.filter(
    (item) => item.id.startsWith('local-upload-') && item.ownerUserId === state.selectedUserId,
  );
}

/**
 * The upload keys of a job's videos still on this phone, for End job to name
 * (2026-11-14).
 *
 * The server waits for a video it knows: one whose upload was opened. The queue
 * opens one only as it reaches each video, so a video further back has none
 * yet; it is opened here, and kept on its queue item exactly as the queue keeps
 * one, so the queue goes on to send it without asking again. Never for a video
 * the queue is sending this moment -- asking again would replace the very
 * upload it is filling -- nor for a recording whose file is gone, which will
 * never arrive and is left to the server's own check. An answer that cannot be
 * had -- no signal, no session -- ends End job here, as no signal always did.
 */
async function videosStillSending(inspectionId: string): Promise<string[]> {
  const waiting = localUploads().filter(
    (item) => item.inspectionId === inspectionId && STILL_SENDING.has(item.status),
  );
  if (!waiting.length) return [];
  const store = useDemoStore.getState();
  const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
  const keys: string[] = [];
  /** How long each video opened here had waited in the queue without being started. */
  const neverStartedMs: number[] = [];
  for (const item of waiting) {
    const media = store.media.find((entry) => entry.id === item.mediaId);
    if (!media?.uri) continue;
    if (!item.serverVideoId) {
      if (uploadSlots.holds(item.id) || !baseUrl) continue;
      neverStartedMs.push(Date.now() - new Date(item.createdAt).getTime());
      const fileInfo = await LegacyFileSystem.getInfoAsync(media.uri);
      if (!fileInfo.exists) continue;
      const session = await getSession();
      if (!session) throw new SessionExpiredError();
      const recordingType = item.recordingType ?? 'PRIMARY_AREA';
      const opened = await createStreamUploadSession({
        baseUrl,
        accessToken: session.accessToken,
        inspectionAreaId: item.roomId,
        recordingType,
        filename: `${item.roomName || 'recording'}.mp4`,
        mimeType: 'video/mp4',
        fileSize: fileInfo.size ?? 0,
        durationSeconds: Math.max(1, Math.round(media.durationSeconds)),
        localQueueId: item.id,
        idempotencyKey: media.id,
        recordedAt: media.recordedAt,
        capture: streamCaptureOf(media, recordingType),
      });
      // A server with no Stream takes videos only as they arrive: nothing to name.
      if (!opened) continue;
      store.updateUpload(item.id, {
        serverVideoId: opened.videoId,
        streamUid: opened.streamUid,
        uploadUrl: opened.uploadUrl ?? undefined,
        uploadUrlExpiresAt: opened.expiresAt ?? undefined,
        fileSize: fileInfo.size ?? undefined,
      });
    }
    keys.push(media.id);
  }
  /**
   * One or two waiting behind the videos going is the queue's normal order.
   * Any that waited longer than this without being started means the queue
   * was not moving, and the office hears of it with the job (2026-12-04).
   */
  const oldest = Math.max(0, ...neverStartedMs.filter(Number.isFinite));
  if (oldest >= NEVER_STARTED_REPORT_AFTER_MS) {
    const hold = videoGate();
    reportVideosNeverStarted(inspectionId, {
      count: neverStartedMs.length,
      oldestMinutes: Math.round(oldest / 60_000),
      held: hold.allowed ? undefined : hold.reason,
    });
  }
  return keys;
}

/** See `videosStillSending`: a video filmed this long ago and still never started. */
export const NEVER_STARTED_REPORT_AFTER_MS = 10 * 60_000;

/**
 * The areas the inspection inspects (`isInspectedArea`), read the same way the
 * server now sends them -- so a list cached from an older server, which still
 * carried the job's "AC filters" photo area, reads correctly too. On read
 * rather than on write: the one-room record (`room`) is still what the filter
 * photograph's camera opens.
 */
function inspectedRooms<Room extends { inspectionType: string; name: string; source: string }>(
  rooms: readonly Room[],
): Room[] {
  return rooms.filter((room) => isInspectedArea(room.inspectionType, room));
}

/**
 * Jobs as the phone started them: one whose start is saved here and not yet
 * confirmed reads as started, from the moment it was pressed.
 *
 * The server says SCHEDULED until the start arrives, and it may not have: the
 * app closed before the reply, or no signal. Without this a reopened app
 * offered Start job again on a job whose timer was already running (the
 * office, 2026-09-29). Only a SCHEDULED job is changed -- once the server has
 * the start, or has moved the job on, its answer stands.
 */
async function withSavedStarts<Job extends { id: string; status: string; startedAt?: string | null }>(
  jobs: readonly Job[],
): Promise<Job[]> {
  const [starts, reports] = await Promise.all([
    savedJobStarts().catch(() => new Map<string, string>()),
    savedServicesReports().catch(() => new Map<string, unknown>()),
  ]);
  if (!starts.size && !reports.size) return [...jobs];
  return jobs.map((job) => {
    const startedAt = starts.get(job.id);
    let next = startedAt && job.status === 'SCHEDULED' ? ({ ...job, status: 'IN_PROGRESS', startedAt } as Job) : job;
    // The job's checklist as it was last answered here and not yet confirmed:
    // ticks and filter scores the app was closed on stay answered.
    const report = reports.get(job.id);
    if (report && 'servicesReport' in next) next = { ...next, servicesReport: report } as Job;
    return next;
  });
}

/**
 * Areas as the technician left them -- submitted, or reopened: see
 * `withRoomStatesSaved`. A submission still waiting for its own video reads as
 * uploading, not completed, until the server has the video.
 */
async function withSavedCompletions<Room extends { id: string; completionStatus: string }>(
  rooms: readonly Room[],
): Promise<Room[]> {
  return withRoomStatesSaved(rooms, await savedRoomStates().catch(() => new Map()), roomRecordingStillUploading);
}

function withLocalRoomState(room: z.infer<typeof roomSchema>) {
  const state = useDemoStore.getState();
  const upload = state.uploads.find(
    (item) =>
      item.ownerUserId === state.selectedUserId &&
      item.id.startsWith('local-upload-') &&
      item.roomId === room.id,
  );
  const hasLocalRecording = state.media.some(
    (item) =>
      item.ownerUserId === state.selectedUserId &&
      item.id.startsWith('local-media-') &&
      item.roomId === room.id,
  );
  // Filmed and not submitted: said on the area, and sent on its own if left.
  const unsentTakes = waitingTakes(state.draftRecordings, { userId: state.selectedUserId, roomId: room.id }).length;
  if (!upload && !hasLocalRecording) return unsentTakes ? { ...room, unsentTakes } : room;
  return {
    ...room,
    ...(unsentTakes ? { unsentTakes } : {}),
    completionStatus:
      room.completionStatus === 'COMPLETED' || room.completionStatus === 'SKIPPED'
        ? room.completionStatus
        : ('RECORDING_SAVED' as const),
    uploadStatus: upload?.status ?? room.uploadStatus,
    processingStatus: upload?.processingStatus ?? room.processingStatus,
  };
}

export class ApiFindingRepository implements FindingRepository {
  async list(inspectionId?: string, kind: FindingKind = 'DEFECTS') {
    if (!inspectionId) return [];
    // `kind` is part of the key for the same reason it is part of the
    // react-query key: defects and summaries come from one endpoint, and a
    // shared key would let one overwrite the other in the cache.
    const payload = await cachedApiRecord(
      `findings:${inspectionId}:${kind}`,
      z.object({ items: z.array(findingSchema) }),
      () =>
        getJson(
          `/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}/findings?page=1&pageSize=100&kind=${kind}`,
        ),
    );
    return payload.items;
  }
  async get(id: string, inspectionId?: string) {
    if (!inspectionId) return unavailable('Open findings from their assigned inspection.');
    // Search the kinds the app actually fetches, rather than kind=ALL: no
    // screen requests ALL, so it is never in the offline cache and a finding
    // opened without signal would fail even though its list is cached.
    // Defects first — that is what the lists a technician taps are made of.
    for (const kind of ['DEFECTS', 'SUMMARIES'] as const) {
      const finding = (await this.list(inspectionId, kind)).find((item) => item.id === id);
      if (finding) return finding;
    }
    throw new Error('This finding is no longer available for this inspection.');
  }
  approve = async () => unavailable('Technicians cannot approve AI findings.');
  edit = async () => unavailable('Technicians cannot edit AI findings.');
  reject = async () => unavailable('Technicians cannot reject AI findings.');
  requestReinspection = async () => unavailable('Technicians cannot request reinspection.');
}

const homeSchema = z.object({
  address: z.string().nullable(),
  matchedAddress: z.string().nullable().optional(),
  latitude: z.number(),
  longitude: z.number(),
});

/**
 * The signed-in technician's own home. There is no id anywhere in these paths:
 * the server reads whose home it is from the session, so one technician cannot
 * ask about another's.
 */
export class ApiHomeRepository implements HomeRepository {
  async get() {
    const body = z
      .object({ home: homeSchema.nullable() })
      .parse(await requestJson('/api/v1/technician/home'));
    return body.home;
  }

  /**
   * Throws the server's own words when an address cannot be placed.
   *
   * A 400 surfaces as a plain `Error` carrying the API's message -- "could not
   * be found precisely" -- and the screen shows it verbatim. An outage surfaces
   * as `ApiConnectionError` instead, so a dropped connection is never reported
   * as a problem with what the technician typed. Blaming the input for a
   * network failure is the exact bug sign-in once had.
   */
  async set(address: string) {
    const body = z.object({ home: homeSchema }).parse(
      await requestJson('/api/v1/technician/home', {
        method: 'PUT',
        body: JSON.stringify({ address }),
      }),
    );
    return body.home;
  }

  async clear() {
    await requestJson('/api/v1/technician/home', { method: 'DELETE' });
  }
}
