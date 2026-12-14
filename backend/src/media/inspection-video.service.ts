import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  MAX_VIDEO_SECONDS,
  streamReservationSeconds,
  type RecordingDownload,
  type RecordingTranscript,
} from '@texasrenters/shared';
import {
  FrameSuggestionStatus,
  InspectionAreaCompletionStatus,
  InspectionStatus,
  MediaProcessingStatus,
  MediaUploadStatus,
  PhotoCaptureType,
  VideoRecordingType,
} from '@prisma/client';

import type { AuthenticatedUser } from '../common/auth';
import { businessDate } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { captureTimeForFrame } from '../common/photo-capture-time';
import { PrismaService } from '../common/prisma.service';
import type { RecordingCaptureDto } from './inspection-video.dto';
import { enterTenant, withSystemTenant, withTenant } from '../database/tenant-context';
import { CloudflareStreamService, saveFileName } from './cloudflare-stream.service';
import { isAiFiled } from '../technician/ai-filed-frames';
import { LIVE_RECORDING, retireRecording } from './retire-recording';
import { InspectionMediaStorageService } from '../technician/inspection-media-storage.service';
import { ROOM_SUMMARY_TITLE, ROOM_SUMMARY_WHERE } from '../technician/room-summary';
import {
  MAX_ANALYSIS_ATTEMPTS,
  MediaProcessingService,
  PROCESSING_FAILED_EVENT,
  undeliveredVideoWhere,
  VIDEO_NEVER_ARRIVED,
} from '../technician/media-processing.service';

/**
 * Limits enforced before Cloudflare is ever contacted.
 *
 * `uploadBytesTotal` is a 4-byte integer column, so the cap also keeps the
 * declared size representable — a value above this would be stored wrong rather
 * than rejected.
 */
const MAX_UPLOAD_BYTES = 2_000_000_000;

/**
 * How long a playback token stays valid.
 *
 * Long enough to watch a walkthrough through a pause and a rewind — an HLS
 * player keeps requesting segments, so a token that dies mid-video looks like a
 * broken recording. Short enough that a leaked URL is not a lasting grant; the
 * client re-requests this endpoint and gets a fresh one.
 */
const PLAYBACK_TTL_SECONDS = 2 * 60 * 60;
const ALLOWED_MIME_TYPES = new Set(['video/mp4', 'video/quicktime']);

/**
 * Cloudflare's encoding vocabulary, mapped to ours.
 *
 * `downloading` and `queued` are both "Cloudflare has the bytes and is working
 * on them", which is PROCESSING here. Anything unrecognised is left alone
 * rather than guessed at — a new Cloudflare state must not silently mark
 * evidence ready.
 */
const STREAM_STATE_TO_PROCESSING: Record<string, MediaProcessingStatus> = {
  pendingupload: MediaProcessingStatus.PENDING,
  downloading: MediaProcessingStatus.PROCESSING,
  queued: MediaProcessingStatus.PROCESSING,
  inprogress: MediaProcessingStatus.PROCESSING,
  /**
   * Cloudflare's `ready` means the encode finished, not that we are done.
   *
   * This used to map to READY, which is the *pipeline's* terminal state — set
   * only after transcription, analysis and inspection advancement. Claiming it
   * here had a precise consequence: `MediaProcessingService.process` opens with
   * `if (media.processingStatus === READY) return`, so every Stream recording
   * was declared finished a moment before the pipeline looked at it, and
   * returned immediately. No transcript, no summary, no findings — which reads
   * as "the AI found nothing" rather than "the AI never ran".
   *
   * PROCESSING is the honest answer: Cloudflare's part is done and ours has not
   * started. Playability is not affected, because that is decided by `readyAt`
   * rather than this column — see `getPlayback`.
   */
  ready: MediaProcessingStatus.PROCESSING,
  error: MediaProcessingStatus.FAILED,
};

/**
 * The failure code a Cloudflare encode failure is recorded under.
 *
 * Transcription and analysis mark their own failure FAILED on the same
 * `processingStatus` column, with no code. Only this one means the video itself
 * cannot be played -- see `getPlayback`.
 */
export const STREAM_ENCODING_FAILED = 'STREAM_ENCODING_FAILED';

/**
 * How long after a failed run the next one is tried. How many runs there are
 * at most is `MAX_ANALYSIS_ATTEMPTS`, shared with the recovery after a restart.
 */
const ANALYSIS_RETRY_DELAY_MS = 10 * 60_000;

export interface UploadSessionInput {
  inspectionAreaId: string;
  recordingType?: VideoRecordingType;
  filename: string;
  mimeType: string;
  fileSize: number;
  durationSeconds: number;
  /** The device queue id, echoed back so a stuck upload can be traced. */
  localQueueId?: string;
  /** Client-generated; makes a retried session request return the same session. */
  idempotencyKey: string;
  recordedAt?: string;
  /** The guided capture's account of the take; see `RecordingCaptureDto`. */
  capture?: RecordingCaptureDto;
}

/**
 * What a saved recording is called: the property, the room, which recording,
 * and the Texas day it was filmed -- `318_Notional_Harbor_Ln_Kitchen_Walkthrough_2026-10-27`.
 *
 * The day tells a move-in's kitchen from the move-out's. Underscores because
 * Cloudflare, which names the file, takes only letters, digits, `-` and `_`.
 */
export function recordingFileName(media: {
  recordingType: VideoRecordingType;
  label: string | null;
  recordedAt: Date | null;
  createdAt: Date;
  inspectionArea: {
    propertyArea: { name: string };
    inspection: {
      property: { name: string; addressLine1: string } | null;
      propertywareBuilding: { name: string; addressLine1: string | null } | null;
      propertywareUnit: { addressLine1: string | null } | null;
    };
  };
}) {
  const { inspection, propertyArea } = media.inspectionArea;
  // The unit's own address, else its building's, as a booked visit's title.
  const address =
    inspection.propertywareUnit?.addressLine1?.trim() ||
    inspection.propertywareBuilding?.addressLine1?.trim() ||
    inspection.property?.addressLine1?.trim() ||
    inspection.propertywareBuilding?.name ||
    inspection.property?.name ||
    '';
  const recording =
    media.recordingType === VideoRecordingType.PRIMARY_AREA
      ? 'Walkthrough'
      : media.label?.trim() || 'Additional recording';
  return saveFileName(
    [address, propertyArea.name, recording, businessDate(media.recordedAt ?? media.createdAt)]
      .filter(Boolean)
      .join('_'),
  );
}

/**
 * The capture summary a Stream recording stores, in the shape the multipart
 * upload has always stored (`captureSummaryFromDto`), plus each marker's kind
 * so the photograph filed for it is the kind the technician was taking.
 */
export function captureSummaryOf(capture: RecordingCaptureDto): Prisma.InputJsonValue {
  const markers = capture.frameMarkers ?? [];
  return {
    captureSessionId: capture.captureSessionId ?? null,
    capturePolicyVersion: capture.capturePolicyVersion ?? null,
    coverageStatus: capture.coverageStatus ?? 'INCOMPLETE',
    sensorConfidence: capture.sensorConfidence ?? 'UNAVAILABLE',
    clockwiseRotationDegrees: capture.clockwiseRotationDegrees ?? 0,
    counterClockwiseRotationDegrees: capture.counterClockwiseRotationDegrees ?? 0,
    startHeadingDegrees: capture.startHeadingDegrees ?? null,
    endHeadingDegrees: capture.endHeadingDegrees ?? null,
    returnedToStart: capture.returnedToStart ?? false,
    sensorSupported: capture.sensorSupported ?? false,
    manualConfirmation: capture.manualConfirmation ?? false,
    evidenceComplete: capture.evidenceComplete ?? false,
    snapshotCount: capture.snapshotCount ?? 0,
    findingMarkerCount: capture.findingMarkerCount ?? 0,
    // What `readFrameMarkers` and the console read; `frameMarkers` adds the kinds.
    frameMarkersMs: markers.map((marker) => marker.atMs),
    frameMarkers: markers.map((marker) => ({ atMs: marker.atMs, captureType: marker.captureType })),
  };
}

@Injectable()
export class InspectionVideoService {
  private readonly logger = new Logger(InspectionVideoService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CloudflareStreamService) private readonly stream: CloudflareStreamService,
    // Optional so the many tests that construct this service with two mocks
    // keep working, and so a deployment missing the pipeline still accepts
    // webhooks rather than rejecting the delivery Cloudflare will stop retrying.
    @Optional()
    @Inject(MediaProcessingService)
    private readonly mediaProcessing?: MediaProcessingService,
    // Optional for the same reason: the existing tests build this service with
    // two mocks, and a deployment without photo storage should still serve
    // playback rather than fail to start.
    @Optional()
    @Inject(InspectionMediaStorageService)
    private readonly mediaStorage?: InspectionMediaStorageService,
  ) {}

  /**
   * Run the AI analysis of one recording again, for the office.
   *
   * Gated on `findings:review`, checked here because this controller carries no
   * permissions guard: re-running replaces the findings still awaiting a
   * decision, and that set is the reviewer's queue. Decided findings are never
   * touched (`MediaProcessingService.analyze`).
   *
   * Allowed after finalization, as deciding findings is (see
   * `AdminService.reviewFinding`): a re-run writes findings and their checks,
   * never the inspection's status, so the visit stays closed in Jobber and the
   * technician's time stands. Refused while the recording is still in its first
   * pass. A recording Cloudflare could not encode has nothing to transcribe.
   */
  async reanalyze(user: AuthenticatedUser, videoId: string) {
    if (!user.permissions.includes('findings:review'))
      throw new ApplicationError(
        403,
        'FORBIDDEN',
        'You do not have permission to re-run the AI analysis.',
      );
    if (!this.mediaProcessing)
      throw new ApplicationError(
        503,
        'MEDIA_PROCESSING_UNAVAILABLE',
        'The analysis pipeline is not available on this server.',
      );
    const media = await this.prisma.inspectionMedia.findFirst({
      // A recording the office took off is not analysed again.
      where: { id: videoId, organizationId: user.organizationId, ...LIVE_RECORDING },
      select: {
        id: true,
        processingStatus: true,
        failureCode: true,
        inspectionId: true,
        inspectionArea: {
          select: {
            id: true,
            propertyArea: { select: { name: true } },
            inspection: { select: { finalizedAt: true } },
          },
        },
      },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Recording was not found.');
    if (
      media.processingStatus === MediaProcessingStatus.PENDING ||
      media.processingStatus === MediaProcessingStatus.PROCESSING
    )
      throw new ApplicationError(
        409,
        'RECORDING_STILL_PROCESSING',
        'This recording is still being processed for the first time.',
      );
    if (media.failureCode === STREAM_ENCODING_FAILED)
      throw new ApplicationError(
        409,
        'RECORDING_NOT_PLAYABLE',
        'Cloudflare could not encode this recording, so there is nothing to analyse.',
      );

    const queued = this.mediaProcessing.reanalyze(media.id, user.organizationId);
    if (queued)
      // On the inspection, so the page's Recent activity shows who asked, with
      // the area named the way an area's review mark is.
      await this.prisma.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'AI_REANALYSIS_REQUESTED',
          entityType: 'Inspection',
          entityId: media.inspectionId,
          metadata: {
            inspectionMediaId: media.id,
            inspectionAreaId: media.inspectionArea.id,
            areaName: media.inspectionArea.propertyArea.name,
            afterFinalization: Boolean(media.inspectionArea.inspection.finalizedAt),
          },
        },
      });
    return { queued };
  }

  /**
   * What the analysis would say about one recording under draft house rules,
   * beside what it said and what the office decided.
   *
   * Nothing is stored but the token usage: the draft is for whoever is writing
   * the rules to judge before saving them, and the decisions on the current
   * findings are what it is judged against. Gated as configuring the AI, since
   * that is what it is for and it costs a model call. Reads the stored
   * narration, so it works on a finalized inspection too: nothing there changes.
   */
  async previewAnalysis(user: AuthenticatedUser, videoId: string, houseRules: string) {
    if (!user.permissions.includes('ai:configure'))
      throw new ApplicationError(
        403,
        'FORBIDDEN',
        'You do not have permission to change how the AI judges recordings.',
      );
    if (!this.mediaProcessing)
      throw new ApplicationError(
        503,
        'MEDIA_PROCESSING_UNAVAILABLE',
        'The analysis pipeline is not available on this server.',
      );
    const media = await this.prisma.inspectionMedia.findFirst({
      where: { id: videoId, organizationId: user.organizationId, ...LIVE_RECORDING },
      select: {
        id: true,
        inspectionId: true,
        inspectionArea: { select: { propertyArea: { select: { name: true } } } },
      },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Recording was not found.');
    const draft = await this.mediaProcessing.previewAnalysis(
      media.id,
      user.organizationId,
      houseRules,
    );
    // The room summary is context, not a finding anybody decides; it is
    // returned on its own so the draft's wording can still be read.
    const isSummary = (item: { findingType: string; title: string }) =>
      item.findingType === ROOM_SUMMARY_WHERE.findingType && item.title === ROOM_SUMMARY_TITLE;
    const current = await this.prisma.inspectionFinding.findMany({
      where: { inspectionMediaId: media.id, NOT: { ...ROOM_SUMMARY_WHERE } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        description: true,
        severity: true,
        findingType: true,
        category: true,
        source: true,
        reviewStatus: true,
        videoTimestampStart: true,
        videoTimestampEnd: true,
        reviews: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { status: true, reason: true, reasonCode: true },
        },
      },
    });
    return {
      mediaId: media.id,
      inspectionId: media.inspectionId,
      roomName: media.inspectionArea.propertyArea.name,
      modelId: draft.modelId,
      tokens: draft.usage.totalTokens,
      summary: draft.items.find(isSummary)?.description ?? null,
      draft: draft.items.filter((item) => !isSummary(item)).map((item) => ({
        title: item.title,
        description: item.description,
        severity: item.severity,
        findingType: item.findingType,
        category: item.category,
        comparisonResult: item.comparisonResult,
        possibleResponsibility: item.possibleResponsibility,
        confidence: item.confidence,
        videoTimestampStart: item.videoTimestampStart,
        videoTimestampEnd: item.videoTimestampEnd,
      })),
      current: current.map(({ reviews, ...finding }) => ({
        ...finding,
        lastReview: reviews[0] ?? null,
      })),
    };
  }

  /**
   * File the AI's suggested frame as the finding's photograph.
   *
   * The same capture a reviewer makes by hand, with the same permission, and
   * the same rule for what prints: the photograph is the finding's, and appears
   * once the finding is approved. A finding's still, so allowed after
   * finalization like the rest of deciding findings. The suggestion records who
   * decided and which photograph it became.
   */
  async acceptFrameSuggestion(user: AuthenticatedUser, suggestionId: string) {
    const suggestion = await this.frameSuggestion(user, suggestionId);
    if (suggestion.status === FrameSuggestionStatus.ACCEPTED && suggestion.photoId)
      return { id: suggestion.id, status: suggestion.status, photoId: suggestion.photoId };
    const photo = await this.captureSnapshot(user, suggestion.inspectionMediaId, {
      atMs: suggestion.atMs,
      findingId: suggestion.findingId,
    });
    const decided = await this.prisma.findingFrameSuggestion.update({
      where: { id: suggestion.id },
      data: {
        status: FrameSuggestionStatus.ACCEPTED,
        photoId: photo.id,
        decidedById: user.id,
        decidedAt: new Date(),
      },
      select: { id: true, status: true, photoId: true },
    });
    await this.frameSuggestionAudit(user, 'FRAME_SUGGESTION_ACCEPTED', suggestion, photo.id);
    return decided;
  }

  /**
   * Not this frame. The next of the AI's suggestions is offered instead, if it
   * had one.
   *
   * A frame the AI filed itself can be set aside like one it only suggested:
   * its photograph goes with it. One a person filed stays -- that was somebody's
   * decision, and a photograph is removed from the Photos tab, not from here.
   */
  async dismissFrameSuggestion(user: AuthenticatedUser, suggestionId: string) {
    const suggestion = await this.frameSuggestion(user, suggestionId);
    if (suggestion.status === FrameSuggestionStatus.ACCEPTED) {
      const filed =
        !suggestion.decidedById && suggestion.photoId
          ? await this.prisma.inspectionPhoto.findFirst({
              where: { id: suggestion.photoId, findingId: suggestion.findingId },
              select: { id: true, storageKey: true, metadata: true },
            })
          : null;
      if (!filed || !isAiFiled(filed.metadata))
        throw new ApplicationError(
          409,
          'FRAME_SUGGESTION_ACCEPTED',
          'This frame is already filed as the finding’s photograph.',
        );
      const decided = await this.prisma.$transaction(async (tx) => {
        const row = await tx.findingFrameSuggestion.update({
          where: { id: suggestion.id },
          data: {
            status: FrameSuggestionStatus.DISMISSED,
            photoId: null,
            decidedById: user.id,
            decidedAt: new Date(),
          },
          select: { id: true, status: true, photoId: true },
        });
        await tx.inspectionPhoto.delete({ where: { id: filed.id } });
        return row;
      });
      await this.mediaStorage?.delete(filed.storageKey).catch(() => undefined);
      await this.frameSuggestionAudit(user, 'FRAME_SUGGESTION_DISMISSED', suggestion, filed.id);
      return decided;
    }
    const decided = await this.prisma.findingFrameSuggestion.update({
      where: { id: suggestion.id },
      data: {
        status: FrameSuggestionStatus.DISMISSED,
        decidedById: user.id,
        decidedAt: new Date(),
      },
      select: { id: true, status: true, photoId: true },
    });
    await this.frameSuggestionAudit(user, 'FRAME_SUGGESTION_DISMISSED', suggestion, null);
    return decided;
  }

  /**
   * A suggestion in the caller's organization, for someone allowed to decide
   * what becomes report evidence. Finalized or not: a suggestion is always a
   * finding's still, and findings are decided after finalization too.
   */
  private async frameSuggestion(user: AuthenticatedUser, suggestionId: string) {
    if (!user.permissions.includes('inspections:manage'))
      throw new ApplicationError(
        403,
        'FORBIDDEN',
        'You do not have permission to capture report evidence.',
      );
    const suggestion = await this.prisma.findingFrameSuggestion.findFirst({
      where: { id: suggestionId, organizationId: user.organizationId },
      select: {
        id: true,
        status: true,
        photoId: true,
        // Null on one the AI accepted itself.
        decidedById: true,
        atMs: true,
        findingId: true,
        inspectionId: true,
        inspectionMediaId: true,
      },
    });
    if (!suggestion)
      throw new ApplicationError(404, 'FRAME_SUGGESTION_NOT_FOUND', 'That suggestion was not found.');
    return suggestion;
  }

  /** On the finding, so the page's Recent activity names it. */
  private frameSuggestionAudit(
    user: AuthenticatedUser,
    action: string,
    suggestion: { id: string; findingId: string; inspectionId: string; atMs: number },
    photoId: string | null,
  ) {
    return this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action,
        entityType: 'InspectionFinding',
        entityId: suggestion.findingId,
        metadata: {
          inspectionId: suggestion.inspectionId,
          frameSuggestionId: suggestion.id,
          atMs: suggestion.atMs,
          photoId,
        },
      },
    });
  }

  /**
   * Captures a still from a recording at a given moment, as report evidence.
   *
   * This is the reviewer's half of a mechanism that already existed and was
   * silently dead. A technician tapping the shutter mid-walkthrough records a
   * timestamp rather than a photograph — Android cannot photograph while
   * recording at all — and the pipeline was meant to cut those frames out
   * afterwards. For a Cloudflare Stream recording it never ran: extraction sits
   * below an early return taken by every Stream video, so every marker a
   * technician has ever set went nowhere.
   *
   * Reconnected here rather than there, and better: Cloudflare serves a frame
   * at any offset from the signed thumbnail endpoint, so this needs no ffmpeg
   * and never downloads the video. It also frees the reviewer from the
   * technician's marks — any moment can be captured, chosen on a large screen
   * with the recording in front of them.
   *
   * Idempotent per (recording, offset): clicking twice on the same frame
   * returns the stored photograph instead of filing a duplicate into the
   * report.
   */
  async captureSnapshot(
    user: AuthenticatedUser,
    videoId: string,
    input: { atMs: number; checklistItemId?: string; label?: string; findingId?: string },
  ) {
    if (!this.mediaStorage)
      throw new ApplicationError(
        503,
        'INSPECTION_MEDIA_STORAGE_NOT_CONFIGURED',
        'Photo storage is not configured.',
      );

    /**
     * Reviewer-only, unlike playback.
     *
     * A technician may watch their own recording — `getPlayback` allows that
     * deliberately — but deciding which frame becomes evidence in a report
     * handed to a tenant is the office's call. Checked explicitly here because
     * this controller carries no permissions guard, so scoping by organization
     * alone would have let any authenticated technician file report evidence.
     */
    if (!user.permissions.includes('inspections:manage'))
      throw new ApplicationError(
        403,
        'FORBIDDEN',
        'You do not have permission to capture report evidence.',
      );

    const media = await this.prisma.inspectionMedia.findFirst({
      // No stills are cut from a recording the office took off.
      where: { id: videoId, organizationId: user.organizationId, ...LIVE_RECORDING },
      select: {
        id: true,
        streamUid: true,
        readyAt: true,
        durationSeconds: true,
        // When the phone saved the take, which is where a frame's time comes from.
        recordedAt: true,
        inspectionId: true,
        inspectionAreaId: true,
        inspectionArea: {
          select: { propertyAreaId: true, inspection: { select: { finalizedAt: true } } },
        },
      },
    });
    if (!media || !media.inspectionAreaId)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Recording was not found.');
    // After finalization (`finalizedAt`, never the status) only a finding's
    // photograph: deciding findings goes on after the visit is closed (see
    // `AdminService.reviewFinding`), and a finding's still is part of deciding
    // it -- it prints only once the finding is approved. What was captured for
    // the room and its checklist is frozen, so a still for either is refused.
    if (
      media.inspectionArea?.inspection.finalizedAt &&
      (!input.findingId || input.checklistItemId)
    )
      throw new ApplicationError(
        409,
        'INSPECTION_FINALIZED',
        'This inspection has been finalized; only a still for one of its findings can be added now.',
      );
    if (!media.streamUid || !media.readyAt)
      throw new ApplicationError(
        409,
        'RECORDING_NOT_READY',
        'This recording is not ready for playback yet.',
      );

    // A frame past the end yields nothing, and an unchecked offset would let a
    // caller drive arbitrary requests at Cloudflare on our account.
    const limitMs = Math.max(0, media.durationSeconds) * 1000;
    const atMs = Math.round(input.atMs);
    if (!Number.isFinite(atMs) || atMs < 0 || atMs > limitMs)
      throw new ApplicationError(
        400,
        'SNAPSHOT_OFFSET_OUT_OF_RANGE',
        'That moment is outside the recording.',
      );

    // Same rule as scoring an item or filing a photograph against one: the
    // item has to belong to this area, or the report would show evidence under
    // a row nobody inspected.
    if (input.checklistItemId) {
      const item = await this.prisma.areaChecklistItem.findFirst({
        where: { id: input.checklistItemId, propertyAreaId: media.inspectionArea!.propertyAreaId },
        select: { id: true },
      });
      if (!item)
        throw new ApplicationError(
          404,
          'CHECKLIST_ITEM_NOT_FOUND',
          'That checklist item does not belong to this area.',
        );
    }

    // A finding in this inspection and this room, by the same rule as a
    // checklist item: a still filed under somebody else's finding would print
    // under the wrong heading.
    if (input.findingId) {
      const finding = await this.prisma.inspectionFinding.findFirst({
        where: {
          id: input.findingId,
          inspectionId: media.inspectionId,
          propertyAreaId: media.inspectionArea!.propertyAreaId,
        },
        select: { id: true },
      });
      if (!finding)
        throw new ApplicationError(
          404,
          'FINDING_NOT_FOUND',
          'That finding does not belong to this area of the inspection.',
        );
    }

    const idempotencyKey = `${media.id}-snapshot-${atMs}`;
    const existing = await this.prisma.inspectionPhoto.findUnique({
      where: { idempotencyKey },
      select: { id: true, findingId: true },
    });
    if (existing) {
      // The same frame captured before, unfiled: now it is filed. One already
      // evidencing a finding stays with it rather than moving silently.
      if (input.findingId && !existing.findingId)
        await this.prisma.inspectionPhoto.update({
          where: { id: existing.id },
          data: { findingId: input.findingId },
        });
      return { id: existing.id, atMs, reused: true };
    }

    const customer = this.stream.customerCode;
    if (!customer)
      throw new ApplicationError(
        503,
        'STREAM_CUSTOMER_CODE_MISSING',
        'Stream playback is not configured for this environment.',
      );
    const { token } = this.stream.signPlaybackToken(media.streamUid, PLAYBACK_TTL_SECONDS);
    // `?time=` is what makes this cheap — Cloudflare renders the frame, so the
    // video never has to reach this process.
    const url =
      `https://customer-${customer}.cloudflarestream.com/${token}/thumbnails/thumbnail.jpg` +
      `?time=${(atMs / 1000).toFixed(3)}s&height=1080`;
    const response = await fetch(url).catch(() => null);
    if (!response?.ok)
      throw new ApplicationError(
        502,
        'SNAPSHOT_UNAVAILABLE',
        'The frame could not be captured from the recording.',
      );
    const bytes = Buffer.from(await response.arrayBuffer());

    const storageKey = `organizations/${user.organizationId}/inspections/${media.inspectionId}/photos/${idempotencyKey}.jpg`;
    await this.mediaStorage.putBytes(storageKey, bytes, 'image/jpeg');
    try {
      const photo = await this.prisma.inspectionPhoto.create({
        data: {
          organizationId: user.organizationId,
          inspectionId: media.inspectionId,
          inspectionAreaId: media.inspectionAreaId,
          checklistItemId: input.checklistItemId ?? null,
          findingId: input.findingId ?? null,
          capturedById: user.id,
          provider: 'local',
          storageKey,
          captureType: PhotoCaptureType.VIDEO_FRAME_SNAPSHOT,
          label: input.label?.trim() || null,
          mimeType: 'image/jpeg',
          sizeBytes: bytes.byteLength,
          idempotencyKey,
          // The moment in the recording, not the moment a reviewer clicked.
          ...captureTimeForFrame(media, atMs),
          // The moment is kept so the report can cite it, and so a reviewer can
          // jump back to it in the recording.
          metadata: { videoTimestampMs: atMs, captureSource: 'VIDEO_FRAME_EXTRACTION' },
        },
        select: { id: true },
      });
      return { id: photo.id, atMs, reused: false };
    } catch (error) {
      // Orphaned bytes would otherwise accumulate in storage on every failure.
      await this.mediaStorage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Reserve a direct-to-Cloudflare upload for one area recording.
   *
   * The device uploads the bytes itself; this only decides whether it is allowed
   * to, records the intent, and hands back a short-lived URL. No video ever
   * passes through this process.
   */
  async createUploadSession(user: AuthenticatedUser, input: UploadSessionInput) {
    const recordingType = input.recordingType ?? VideoRecordingType.PRIMARY_AREA;
    this.validate(input);

    // A retried request — a lost response, a double tap, an app relaunch mid
    // queue — must not create a second Cloudflare video. The client's key is
    // stored as providerMediaId, which is unique, so this is also enforced by
    // the database and not only by this read.
    const existing = await this.prisma.inspectionMedia.findUnique({
      where: { providerMediaId: input.idempotencyKey },
      select: {
        id: true,
        streamUid: true,
        uploadStatus: true,
        inspectionAreaId: true,
        technicianId: true,
        failureCode: true,
        removedAt: true,
      },
    });
    // Its own recording still reaches the technician who filmed it after the job
    // is handed to someone else (2026-11-14): the video is on their phone, and
    // nobody else can send it.
    const ownRecording = Boolean(
      existing && existing.technicianId === user.id && existing.inspectionAreaId === input.inspectionAreaId,
    );

    // Authorization and area lookup in one query: an area only resolves if it
    // belongs to an inspection currently assigned to this technician, inside
    // their own organization. A caller supplying someone else's area id gets a
    // 404, which is also the correct answer — they cannot know it exists.
    const area = await this.prisma.inspectionArea.findFirst({
      where: {
        id: input.inspectionAreaId,
        inspection: {
          organizationId: user.organizationId,
          ...(ownRecording ? {} : { assignments: { some: { technicianId: user.id, isCurrent: true } } }),
        },
      },
      select: {
        id: true,
        inspectionId: true,
        inspection: { select: { id: true, status: true, propertyId: true, finalizedAt: true } },
      },
    });
    if (!area)
      throw new ApplicationError(
        404,
        'ASSIGNED_ROOM_NOT_FOUND',
        'Assigned room was not found.',
      );

    if (existing && existing.inspectionAreaId !== area.id)
      throw new ApplicationError(
        409,
        'UPLOAD_KEY_REUSED',
        'That upload key already belongs to a different area.',
      );

    /**
     * Already sent, whatever the inspection's status now.
     *
     * Asked before the status check: a recording whose last chunk landed just
     * as the phone lost signal is asked about again later -- often after the
     * inspection was submitted -- and the honest answer is "it arrived", not
     * "evidence can only be uploaded while the inspection is in progress",
     * which would leave a delivered video showing as failed on the handset.
     */
    if (existing) {
      const delivered = await this.deliveredSession(existing);
      if (delivered) return delivered;
    }

    /**
     * A room's video is never refused for when it arrives (2026-11-14).
     *
     * Everything on a move-in or move-out runs on its videos -- the transcript,
     * the room summaries, the findings, the comparison and the report -- and a
     * video refused here is stranded on the phone. Only "in progress" used to be
     * let through, so a recording still sending when the job was submitted, a
     * link that lapsed while the phone was locked, or a job the office closed
     * by hand, lost its video for good. Now only a cancelled visit, or evidence
     * the office has finalized, says no.
     */
    if (area.inspection.status === InspectionStatus.CANCELLED || area.inspection.finalizedAt)
      throw new ApplicationError(
        409,
        'INSPECTION_CLOSED_TO_EVIDENCE',
        area.inspection.status === InspectionStatus.CANCELLED
          ? 'This inspection was cancelled, so it takes no more videos.'
          : 'This inspection’s evidence is final, so it takes no more videos.',
      );

    // The Cloudflare URL from the original session may well have expired, so
    // a fresh one is minted against the *same* video record. The device keeps
    // its queue item and the record its id; the upload behind it is new.
    // Taken off by the office while the phone still held it: not sent again.
    if (existing?.removedAt)
      throw new ApplicationError(
        409,
        'VIDEO_REMOVED_BY_OFFICE',
        'The office removed this video from the job, so it is not sent again.',
      );
    if (existing) return this.renewSession(existing, area, user, input);

    const upload = await this.stream.createDirectUpload({
      uploadLengthBytes: input.fileSize,
      // What Cloudflare holds of the plan until the video lands: a take and a
      // minute, where it was thirty minutes for every upload until 2026-12-04.
      maxDurationSeconds: streamReservationSeconds(input.durationSeconds),
      metadata: {
        name: input.filename,
        inspectionid: area.inspectionId,
        areaid: area.id,
        technicianid: user.id,
      },
    });

    const media = await this.prisma.inspectionMedia.create({
      data: {
        organizationId: user.organizationId,
        propertyId: area.inspection.propertyId,
        inspectionId: area.inspectionId,
        inspectionAreaId: area.id,
        technicianId: user.id,
        provider: 'cloudflare_stream',
        providerMediaId: input.idempotencyKey,
        // Null: a Stream video has no bucket object. Legacy rows keep theirs.
        storageKey: null,
        streamUid: upload.streamUid,
        mimeType: input.mimeType,
        durationSeconds: input.durationSeconds,
        recordingType,
        originalFilename: input.filename,
        uploadBytesTotal: input.fileSize,
        uploadBytesCompleted: 0,
        localQueueId: input.localQueueId ?? null,
        recordedAt: input.recordedAt ? new Date(input.recordedAt) : new Date(),
        ...(input.capture ? { captureSummary: captureSummaryOf(input.capture) } : {}),
        uploadStatus: MediaUploadStatus.SESSION_CREATED,
        processingStatus: MediaProcessingStatus.PENDING,
      },
      select: { id: true },
    });

    /**
     * The area now holds a recording, so say so.
     *
     * `InspectionAreaCompletionStatus` has seven values and, before this, three
     * were ever written: PENDING at creation, SKIPPED, and COMPLETED — the last
     * set inline by the old multipart upload endpoint. A Stream upload never
     * reaches that endpoint, so an area with a finished walkthrough sat at
     * PENDING, which the technician app renders as "not started". That is why
     * Review & submit showed untouched rooms after a full walkthrough, and why
     * its gate could never be satisfied.
     *
     * RECORDED here, UPLOADED when Cloudflare confirms, COMPLETED when the
     * technician says so. Only forward: a second clip for an area that is
     * already uploaded or completed must not drag it backwards.
     */
    await this.prisma.inspectionArea.updateMany({
      where: {
        id: area.id,
        completionStatus: {
          in: [InspectionAreaCompletionStatus.PENDING, InspectionAreaCompletionStatus.RECORDING],
        },
      },
      data: { completionStatus: InspectionAreaCompletionStatus.RECORDED },
    });

    this.logger.log({
      event: 'stream_upload_session_created',
      mediaId: media.id,
      streamUid: upload.streamUid,
      inspectionId: area.inspectionId,
    });
    return this.sessionResponse(media.id, upload.streamUid, upload.uploadUrl, upload.expiresAt);
  }

  /**
   * The recording's narration, word for word, for the reviewer to read beside
   * the video.
   *
   * Reviewer-side: gated on `findings:read`, checked here because this
   * controller carries no permissions guard, and scoped to the caller's
   * organization so another one's id is simply not found. The narration can
   * name a tenant or a way in, which is why it is kept out of logs and event
   * payloads; the reviewer reading it is who it is kept for.
   */
  async getTranscript(user: AuthenticatedUser, videoId: string): Promise<RecordingTranscript> {
    if (!user.permissions.includes('findings:read'))
      throw new ApplicationError(403, 'FORBIDDEN', 'You do not have permission to read transcripts.');
    const media = await this.prisma.inspectionMedia.findFirst({
      where: { id: videoId, organizationId: user.organizationId },
      select: {
        id: true,
        transcriptionJob: {
          select: {
            status: true,
            segments: {
              orderBy: [{ startSeconds: 'asc' }, { endSeconds: 'asc' }],
              select: { startSeconds: true, endSeconds: true, text: true },
            },
          },
        },
      },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Recording was not found.');
    const job = media.transcriptionJob;
    return {
      mediaId: media.id,
      status: job?.status ?? 'NONE',
      lines: (job?.segments ?? [])
        .map((segment) => ({
          start: segment.startSeconds,
          end: Math.max(segment.startSeconds, segment.endSeconds),
          text: segment.text.trim(),
        }))
        .filter((line) => line.text.length > 0),
    };
  }

  /**
   * Everything a client needs to play one recording, and nothing it does not.
   *
   * Returns a manifest URL the player fetches straight from Cloudflare's edge.
   * Nothing is proxied through this backend — proxying is exactly the round trip
   * that made playback slow, and re-serving segments here would reintroduce it
   * while looking like an improvement.
   *
   * The signed token is minted per request and never stored. A token persisted
   * on the row would outlive its own expiry and become a standing grant to
   * evidence about somebody's home.
   */
  async getPlayback(user: AuthenticatedUser, videoId: string) {
    const media = await this.prisma.inspectionMedia.findFirst({
      where: this.watchableBy(user, videoId),
      select: {
        id: true,
        provider: true,
        streamUid: true,
        storageKey: true,
        processingStatus: true,
        // Whether Cloudflare finished encoding, which is what decides
        // playability here — not our pipeline's processingStatus.
        readyAt: true,
        uploadStatus: true,
        durationSeconds: true,
        thumbnailUrl: true,
        // Which failure a FAILED status records: Cloudflare's encode, or our
        // own transcription and analysis. Only the first stops playback.
        failureCode: true,
        failureMessage: true,
      },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Room video not found.');

    // Recorded before the Stream migration. It still plays, through the path it
    // has always used — this endpoint reports that rather than pretending a
    // Stream video exists.
    if (!media.streamUid)
      return {
        videoId: media.id,
        provider: 'legacy' as const,
        // Playable once the object exists in the bucket, for the same reason
        // the Stream branch keys off readyAt: this endpoint answers "can this be
        // watched", and analysis finishing later must not gate that.
        status: media.storageKey ? ('ready' as const) : ('processing' as const),
        contentPath: media.storageKey ? `/api/v1/admin/media/${media.id}/content` : null,
        durationSeconds: media.durationSeconds,
      };

    /**
     * Playable once Cloudflare has encoded it, which is what `readyAt` records.
     *
     * Deliberately not `processingStatus === READY`. That column tracks our own
     * transcription and analysis, which run *after* the encode and take longer —
     * gating playback on them would hide a perfectly watchable recording from a
     * reviewer for as long as the AI took, and hide it forever if analysis
     * failed. The video and the findings about it become available
     * independently, and this endpoint reports the video.
     */
    // Failure is checked before playability, not after. An encode that failed
    // can still carry a readyAt from an earlier delivery, and reporting that as
    // playable would hand the reviewer a signed URL for a video Cloudflare
    // cannot serve.
    //
    // But only Cloudflare's failure. Transcription and analysis mark their own
    // failure FAILED on the same column, and this used to read that as the
    // video failing: three walkthroughs from two move-outs on 2026-10-01 said
    // "could not be processed for playback" while Cloudflare held every one of
    // them encoded and ready -- evidence a reviewer, and a court, needed.
    if (
      media.processingStatus === MediaProcessingStatus.FAILED &&
      media.failureCode === STREAM_ENCODING_FAILED
    )
      return {
        videoId: media.id,
        provider: 'cloudflare_stream' as const,
        status: 'failed' as const,
        streamUid: media.streamUid,
        failureMessage: media.failureMessage,
      };

    /**
     * Ask Cloudflare rather than reporting "still processing" on our word alone.
     *
     * `readyAt` is written in exactly one place — `applyWebhook` — so a webhook
     * that never arrived leaves it null forever while the rest of the record
     * moves on. The observed result is a recording whose badge reads Ready,
     * whose transcript and findings are present, and whose player still says
     * Cloudflare is preparing it, above a "Check again" button that re-reads
     * the same null and can never succeed. The reviewer is invited to retry an
     * operation with no path to a different answer.
     *
     * The scheduled reconciler fixes this within five minutes, but only for
     * recordings older than ten. Somebody looking at an area right now is
     * inside both windows, and this is the one moment we know a human is
     * waiting on that specific video — so spend one API call on it.
     *
     * Bounded by construction: only when `readyAt` is null, so a playable
     * recording costs nothing, and a failure to reach Cloudflare falls through
     * to the same "processing" answer this replaced.
     */
    // Narrowed by the `!media.streamUid` return above, and held so the refresh
    // below cannot widen it back to nullable.
    const streamUid = media.streamUid;
    let durationSeconds = media.durationSeconds;

    if (!media.readyAt) {
      const refreshed = await this.refreshFromStream(streamUid);
      if (!refreshed?.readyAt)
        return {
          videoId: media.id,
          provider: 'cloudflare_stream' as const,
          status: 'processing' as const,
          streamUid,
          failureMessage: refreshed?.failureMessage ?? media.failureMessage,
        };
      durationSeconds = refreshed.durationSeconds;
    }

    const { token, expiresAt } = this.stream.signPlaybackToken(streamUid, PLAYBACK_TTL_SECONDS);
    const customer = this.stream.customerCode;
    if (!customer)
      throw new ApplicationError(
        503,
        'STREAM_CUSTOMER_CODE_MISSING',
        'Stream playback is not configured for this environment.',
      );

    // The token stands in for the video id in the path, which is what makes the
    // manifest unreachable without one.
    const base = `https://customer-${customer}.cloudflarestream.com/${token}`;
    return {
      videoId: media.id,
      provider: 'cloudflare_stream' as const,
      status: 'ready' as const,
      streamUid,
      hlsUrl: `${base}/manifest/video.m3u8`,
      dashUrl: `${base}/manifest/video.mpd`,
      iframeUrl: `${base}/iframe`,
      thumbnailUrl: `${base}/thumbnails/thumbnail.jpg`,
      durationSeconds,
      expiresAt,
    };
  }

  /**
   * The recordings a caller may watch, as a query filter: playback's rule, and
   * the download's, so the two cannot drift apart.
   *
   * Either an administrator with rights over inspections, who sees any video in
   * their organization, or the technician the inspection is currently assigned
   * to. Expressed in the query so an unauthorized caller gets a plain not-found
   * and cannot use either endpoint to discover which video ids exist.
   */
  private watchableBy(user: AuthenticatedUser, videoId: string): Prisma.InspectionMediaWhereInput {
    /**
     * Annotated, and that is the point.
     *
     * This filter was written inline inside a conditional spread, which widens
     * the object's type and switches off excess-property checking — so
     * `inspection: { … }`, a relation InspectionMedia does not have, compiled
     * cleanly and failed at runtime for every technician. Naming it with an
     * explicit Prisma type puts the check back: get the relation wrong here and
     * it will not build.
     */
    const assignedToCaller: Prisma.InspectionMediaWhereInput = {
      inspectionArea: {
        inspection: { assignments: { some: { technicianId: user.id, isCurrent: true } } },
      },
    };
    return {
      id: videoId,
      organizationId: user.organizationId,
      ...(user.permissions.includes('inspections:read') ? {} : assignedToCaller),
    };
  }

  /**
   * A link that saves one recording as an MP4 file (the office, 2026-10-28:
   * there was no way to keep a copy of a walkthrough, even full screen).
   *
   * Whoever may watch a recording may save it, and nobody else: the same query
   * filter as playback. The bytes go from Cloudflare's edge straight to the
   * browser, never through this backend. What the browser gets is a five-minute
   * token for this one video, like the player's but allowed the MP4; the API
   * token and the signing key stay here.
   *
   * Each link handed out is in the inspection's activity: a copy of a recording
   * of somebody's home has left the system, and who took it is worth knowing.
   */
  async getDownload(user: AuthenticatedUser, videoId: string): Promise<RecordingDownload> {
    const media = await this.prisma.inspectionMedia.findFirst({
      where: this.watchableBy(user, videoId),
      select: {
        id: true,
        inspectionId: true,
        streamUid: true,
        processingStatus: true,
        readyAt: true,
        failureCode: true,
        recordingType: true,
        label: true,
        recordedAt: true,
        createdAt: true,
        inspectionArea: {
          select: {
            id: true,
            propertyArea: { select: { name: true } },
            inspection: {
              select: {
                property: { select: { name: true, addressLine1: true } },
                propertywareBuilding: { select: { name: true, addressLine1: true } },
                propertywareUnit: { select: { addressLine1: true } },
              },
            },
          },
        },
      },
    });
    if (!media)
      throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Room video not found.');

    // Recorded before the Stream migration, and played from the file itself:
    // the player's own menu saves that one.
    if (!media.streamUid)
      return {
        videoId: media.id,
        status: 'unavailable',
        message: 'This recording predates video streaming. Use the player’s own menu to save it.',
      };
    if (
      media.processingStatus === MediaProcessingStatus.FAILED &&
      media.failureCode === STREAM_ENCODING_FAILED
    )
      return {
        videoId: media.id,
        status: 'unavailable',
        message: 'Cloudflare could not process this recording, so there is no file to save.',
      };
    // Asked of Cloudflare when our record says not yet, as playback does: the
    // webhook that sets readyAt can be lost.
    if (!media.readyAt && !(await this.refreshFromStream(media.streamUid))?.readyAt)
      return { videoId: media.id, status: 'processing' };

    const area = media.inspectionArea;
    const link = await this.stream.saveLink(media.streamUid, recordingFileName(media));
    if (link.status === 'failed')
      return {
        videoId: media.id,
        status: 'unavailable',
        message: 'Cloudflare could not prepare a file of this recording. Try again later.',
      };
    if (link.status === 'preparing')
      return { videoId: media.id, status: 'preparing', percentComplete: link.percentComplete };

    // On the inspection, like a re-run, so the page's Recent activity says who
    // saved which room's recording.
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        actorUserId: user.id,
        action: 'RECORDING_DOWNLOADED',
        entityType: 'Inspection',
        entityId: media.inspectionId,
        metadata: {
          inspectionMediaId: media.id,
          inspectionAreaId: area.id,
          areaName: area.propertyArea.name,
        },
      },
    });
    return { videoId: media.id, status: 'ready', url: link.url, expiresAt: link.expiresAt };
  }

  /**
   * Apply a verified Cloudflare notification.
   *
   * Idempotent by construction: the state is derived from the payload rather
   * than advanced by a step, so the same event delivered twice — which
   * Cloudflare will do — lands on the same row values. Signature verification
   * happens in the guard; this trusts its input to be genuinely from Cloudflare
   * but still trusts nothing about *which* video it names.
   */
  async applyWebhook(payload: { uid?: string; status?: { state?: string; errorReasonText?: string | null }; duration?: number | null; input?: { width?: number | null; height?: number | null }; thumbnail?: string | null }) {
    const streamUid = payload.uid;
    if (!streamUid) return { accepted: false as const, reason: 'MISSING_UID' };

    // Cloudflare authenticates with an HMAC signature, not a session, so
    // there is no organization until the uid resolves to a recording. The
    // lookup runs as the system; everything after it is scoped to the
    // organization that recording belongs to.
    const media = await withSystemTenant(() =>
      this.prisma.inspectionMedia.findUnique({
        where: { streamUid },
        // readyAt is what "Cloudflare has finished encoding this" is recorded
        // as, and therefore what decides whether the pipeline still owes work.
        select: {
          id: true,
          processingStatus: true,
          readyAt: true,
          organizationId: true,
          inspectionId: true,
          // The area this recording belongs to, so its completion state can
          // move forward with the upload.
          inspectionAreaId: true,
          // Taken off by the office; or an office upload in another's place.
          removedAt: true,
          replacesMediaId: true,
          replaceReason: true,
          technicianId: true,
        },
      }),
    );
    // An unknown uid is not an error worth failing on: Cloudflare retries 5xx,
    // and a video deleted on our side would then be retried forever.
    if (!media) {
      this.logger.warn({ event: 'stream_webhook_unknown_video', streamUid });
      return { accepted: false as const, reason: 'UNKNOWN_VIDEO' };
    }

    // The uid resolved, so the organization is known from here on. Narrowing
    // now means the writes this handler makes are tenant-checked rather than
    // running with system access for the rest of the call.
    enterTenant(media.organizationId);

    // A recording the office took off stays off: nothing here moves it on or
    // queues it for analysis (2026-12-15).
    if (media.removedAt) {
      this.logger.log({ event: 'stream_webhook_removed_video', mediaId: media.id, streamUid });
      return { accepted: false as const, reason: 'REMOVED_VIDEO' };
    }

    const state = payload.status?.state ?? 'unknown';
    const processingStatus = STREAM_STATE_TO_PROCESSING[state];
    if (!processingStatus) {
      this.logger.warn({ event: 'stream_webhook_unmapped_state', streamUid, state });
      return { accepted: false as const, reason: 'UNMAPPED_STATE' };
    }

    // Cloudflare's own word for "the encode is finished and this is playable",
    // read from the payload rather than from our column — that column now
    // tracks our pipeline, which has not run yet at this point.
    const encoded = state === 'ready';
    const failed = processingStatus === MediaProcessingStatus.FAILED;
    const duration = typeof payload.duration === 'number' && payload.duration > 0
      ? Math.round(payload.duration)
      : undefined;
    // A repeat of a "ready" already recorded says nothing new about the encode,
    // and by then the column holds our pipeline's state -- READY once analysis
    // finished, FAILED if it did not. Writing PROCESSING over either left a
    // recording "in progress" with nothing left to move it on, which also holds
    // up finalizing the inspection.
    const repeatReady = encoded && Boolean(media.readyAt);

    await this.prisma.inspectionMedia.update({
      where: { id: media.id },
      data: {
        ...(repeatReady ? {} : { processingStatus }),
        // Cloudflare having the bytes is proof the transfer finished, whatever
        // the device last managed to report before it lost signal.
        ...(state !== 'pendingupload'
          ? { uploadStatus: MediaUploadStatus.UPLOADED, uploadedAt: new Date() }
          : {}),
        ...(duration ? { durationSeconds: duration } : {}),
        ...(payload.input?.width ? { widthPx: payload.input.width } : {}),
        ...(payload.input?.height ? { heightPx: payload.input.height } : {}),
        ...(payload.thumbnail ? { thumbnailUrl: payload.thumbnail } : {}),
        // Stamped once. A repeat delivery must not keep moving readyAt forward,
        // or "when did this become available" stops being answerable.
        ...(encoded && !media.readyAt
          ? {
              readyAt: new Date(),
              // Encoded, so an earlier encode failure -- of an upload this record
              // has since replaced with a new one -- no longer describes it, and
              // must not stop playback should analysis fail later.
              failedAt: null,
              failureCode: null,
              failureMessage: null,
            }
          : {}),
        ...(failed
          ? {
              failedAt: new Date(),
              failureCode: STREAM_ENCODING_FAILED,
              failureMessage: payload.status?.errorReasonText ?? 'Cloudflare could not encode this video.',
            }
          : {}),
      },
    });

    /**
     * Start transcription and analysis, which nothing else does for a Stream
     * recording.
     *
     * The legacy multipart path queues this from the technician controller,
     * because the bytes arrive there. A Stream upload goes device → Cloudflare
     * and never touches this backend, so the webhook is the only moment we
     * learn the video exists and is playable — and it was not queueing. Every
     * recording since the Stream migration reached READY with no transcript, no
     * summary and no findings, which reads as "the AI found nothing" rather
     * than "the AI never ran".
     *
     * Only on the transition into READY. Cloudflare retries deliveries, and
     * re-queueing on each one would transcribe the same video repeatedly at
     * cost.
     */
    /**
     * The bytes reached Cloudflare, so the area is done.
     *
     * Completion is the upload succeeding, not a separate confirmation. The
     * technician already made the decision when they submitted the walkthrough;
     * asking them to press a second button afterwards adds a step that can only
     * be forgotten, and an area left un-pressed blocks submission of an
     * inspection whose evidence is safely stored.
     *
     * Only forward, and never over a SKIPPED area — a skip is a deliberate
     * statement about the room and a late webhook must not overwrite it.
     */
    if (state !== 'pendingupload')
      await this.prisma.inspectionArea.updateMany({
        where: {
          id: media.inspectionAreaId,
          completionStatus: {
            in: [
              InspectionAreaCompletionStatus.PENDING,
              InspectionAreaCompletionStatus.RECORDING,
              InspectionAreaCompletionStatus.RECORDED,
              InspectionAreaCompletionStatus.UPLOADED,
            ],
          },
        },
        data: {
          completionStatus: InspectionAreaCompletionStatus.COMPLETED,
          completedAt: new Date(),
        },
      });

    // An office replacement is ready: the recording it replaces comes off now,
    // before this one is analysed, so the room's summary and the comparison are
    // drawn from this one alone. Until now both were on the job, so a failed
    // upload never left the room without its video.
    if (encoded && !media.readyAt && media.replacesMediaId) await this.retireReplaced(media);
    if (encoded && !media.readyAt) this.mediaProcessing?.queue(media.id, media.organizationId);
    // Cloudflare could not encode it, and nothing will try again: the inspection
    // no longer waits on it (2026-11-14). It used to stay submitted for good when
    // this was its last recording.
    if (failed) await this.mediaProcessing?.afterVideoGivenUp(media.organizationId, media.inspectionId);

    this.logger.log({
      event: 'stream_webhook_applied',
      mediaId: media.id,
      streamUid,
      state,
      processingStatus,
      queuedProcessing: encoded && !media.readyAt,
    });
    return { accepted: true as const, mediaId: media.id, processingStatus };
  }

  /**
   * Ask Cloudflare directly about videos that never reported in.
   *
   * A webhook is a single HTTP call to a service that may have been restarting;
   * without this a lost delivery leaves a recording stuck at PROCESSING forever
   * and an inspection that can never be reviewed. Bounded so one run cannot
   * sweep the whole table.
   */
  /**
   * Re-reads one video's state from Cloudflare and applies it.
   *
   * The single-video form of `reconcileStuckVideos`, for the moment a reviewer
   * opens a recording that our record still calls unprocessed. Returns the
   * fields playback cares about, or null when Cloudflare cannot be reached or
   * still has nothing new — both of which leave the caller reporting exactly
   * what it would have reported anyway.
   */
  private async refreshFromStream(streamUid: string) {
    const video = await this.stream.getVideo(streamUid).catch(() => null);
    if (!video) return null;
    const applied = await this.applyWebhook({
      uid: video.streamUid,
      status: { state: video.state, errorReasonText: video.errorReasonText },
      duration: video.durationSeconds,
      input: { width: video.widthPx, height: video.heightPx },
      thumbnail: video.thumbnailUrl,
    }).catch(() => null);
    if (!applied?.accepted) return null;
    return withSystemTenant(() =>
      this.prisma.inspectionMedia.findUnique({
        where: { streamUid },
        select: {
          readyAt: true,
          processingStatus: true,
          durationSeconds: true,
          thumbnailUrl: true,
          failureMessage: true,
        },
      }),
    );
  }

  async reconcileStuckVideos(limit = 25) {
    const stuck = await this.prisma.inspectionMedia.findMany({
      where: {
        ...LIVE_RECORDING,
        provider: 'cloudflare_stream',
        streamUid: { not: null },
        processingStatus: { in: [MediaProcessingStatus.PENDING, MediaProcessingStatus.PROCESSING] },
        // Old enough that a webhook would normally have arrived, so a healthy
        // upload in progress is not polled needlessly.
        createdAt: { lt: new Date(Date.now() - 10 * 60_000) },
      },
      // Least recently looked at first (2026-11-14): oldest by creation kept
      // asking about the same 25 uploads a phone never finished, every five
      // minutes, while a lost webhook behind them waited.
      orderBy: { updatedAt: 'asc' },
      take: limit,
      select: { id: true, streamUid: true },
    });

    let reconciled = 0;
    for (const record of stuck) {
      // Undefined: Cloudflare could not be asked, so the same rows come up next run.
      const video = await this.stream.getVideo(record.streamUid!).catch(() => undefined);
      if (video === undefined) continue;
      if (video === null) {
        // Cloudflare no longer has it: an empty upload placeholder let go
        // (`releaseNeverArrivedUploads`), its video still on the phone, which
        // gets a new link when it asks again (`renewSession`). To the back of
        // the queue, or rows like it would hold the first places for good and
        // a lost webhook behind them would never be asked about.
        await this.prisma.inspectionMedia.updateMany({
          where: { id: record.id },
          data: { updatedAt: new Date() },
        });
        continue;
      }
      const applied = await this.applyWebhook({
        uid: video.streamUid,
        status: { state: video.state, errorReasonText: video.errorReasonText },
        duration: video.durationSeconds,
        input: { width: video.widthPx, height: video.heightPx },
        thumbnail: video.thumbnailUrl,
      });
      if (applied.accepted) reconciled += 1;
    }
    return { checked: stuck.length, reconciled };
  }

  /**
   * The inspections whose wait for late videos ran out (2026-11-14).
   *
   * End job may now be pressed while a phone is still sending room videos; the
   * inspection then waits for them until `lateVideosUntil`, a day on. Past it,
   * each video still missing is asked about at Cloudflare first -- the bytes may
   * have landed with the webhook lost -- and what is still not there is flagged
   * as never arrived, so the inspection goes to review without it and the
   * office is told which rooms. A video flagged here that turns up later is
   * still taken (`renewSession`) and analysed then.
   *
   * Bounded per run, and costs nothing when no wait has run out: one indexed
   * query. Cloudflare is asked at most once per missing video, here.
   */
  async settleOverdueLateVideos(limit = 20) {
    if (!this.mediaProcessing) return { checked: 0, settled: 0 };
    const due = await withSystemTenant(() =>
      this.prisma.inspection.findMany({
        where: { lateVideosUntil: { lt: new Date() } },
        orderBy: { lateVideosUntil: 'asc' },
        take: limit,
        select: { id: true, organizationId: true },
      }),
    );
    let settled = 0;
    for (const inspection of due) {
      const done = await withTenant(inspection.organizationId, async () => {
        const missing = await this.prisma.inspectionMedia.findMany({
          where: { inspectionId: inspection.id, ...undeliveredVideoWhere },
          select: { id: true, streamUid: true },
        });
        for (const media of missing)
          if (media.streamUid) await this.refreshFromStream(media.streamUid);
        // Only what is still missing after asking: never over a video that
        // landed while this ran.
        await this.prisma.inspectionMedia.updateMany({
          where: { id: { in: missing.map((media) => media.id) }, ...undeliveredVideoWhere },
          data: {
            processingStatus: MediaProcessingStatus.FAILED,
            failedAt: new Date(),
            failureCode: VIDEO_NEVER_ARRIVED,
            failureMessage: 'This video never reached the server from the technician’s phone.',
          },
        });
        return this.mediaProcessing!.settleLateVideos(inspection.organizationId, inspection.id);
      });
      if (done) settled += 1;
    }
    return { checked: due.length, settled };
  }

  /**
   * Run transcription and analysis again where only they failed.
   *
   * The pipeline marks its failure FAILED and nothing ever tried it again: a
   * provider error, or an MP4 Cloudflare took longer than the pipeline's three
   * minutes to prepare, left a walkthrough with no transcript, no summary and
   * no findings for good, and its area reading Failed. Three move-out rooms on
   * 2026-10-01 were left that way, every one encoded and playable at Cloudflare.
   *
   * Only recordings Cloudflare encoded (`readyAt`) and did not itself fail, a
   * while after the last run, and at most `MAX_ANALYSIS_ATTEMPTS` runs in all,
   * counted from the pipeline's own failure events. A rerun replaces only the
   * unreviewed suggestions of the run before; reviewed findings stay as they are.
   */
  async retryFailedAnalysis(limit = 5) {
    if (!this.mediaProcessing) return { checked: 0, queued: 0 };
    // Across every organization, like the boot-time recovery sweep: the
    // failures belong to whichever tenants had them.
    const failed = await withSystemTenant(() =>
      this.prisma.inspectionMedia.findMany({
        where: {
          ...LIVE_RECORDING,
          provider: 'cloudflare_stream',
          processingStatus: MediaProcessingStatus.FAILED,
          readyAt: { not: null },
          OR: [{ failureCode: null }, { failureCode: { not: STREAM_ENCODING_FAILED } }],
          updatedAt: { lt: new Date(Date.now() - ANALYSIS_RETRY_DELAY_MS) },
        },
        // Newest failures first, so recordings that have used up their runs
        // cannot crowd out one that has not.
        orderBy: { updatedAt: 'desc' },
        take: 50,
        select: {
          id: true,
          organizationId: true,
          _count: {
            select: { processingEvents: { where: { eventType: PROCESSING_FAILED_EVENT } } },
          },
        },
      }),
    );
    const due = failed
      .filter((media) => media._count.processingEvents < MAX_ANALYSIS_ATTEMPTS)
      .slice(0, limit);
    for (const media of due) this.mediaProcessing.queue(media.id, media.organizationId);
    return { checked: failed.length, queued: due.length };
  }

  /**
   * A session asked for again, for a recording this backend already holds.
   *
   * The device asks only when it has no upload URL it can use: the one it was
   * given expired (Cloudflare keeps one about an hour), was refused, or never
   * reached it. This used to return the record with no URL at all, and the
   * device read that as "try again later" -- every minute, for good. A
   * walkthrough paused by a locked phone for an hour could never be sent, and a
   * move-out, whose areas complete only when their video lands, could never be
   * submitted (2026-10-02).
   *
   * So the answer is decided by what Cloudflare holds. All the bytes: the
   * device is told the upload is done (`deliveredSession`). Nothing usable --
   * a half-sent upload whose URL has lapsed, or no video at all: a new upload
   * for the same record, the stale one dropped. A tus upload cannot be resumed
   * past its URL's expiry, so starting over is the only way forward.
   */
  private async renewSession(
    existing: { id: string; streamUid: string | null; failureCode?: string | null },
    area: { id: string; inspectionId: string },
    user: AuthenticatedUser,
    input: UploadSessionInput,
  ) {
    if (existing.streamUid) {
      // Never finished, and never will through the URL the device lost. Dropped
      // so the account does not keep an empty video per lapsed attempt; a
      // failure here costs nothing but that.
      await this.stream.deleteVideo(existing.streamUid).catch((error: unknown) =>
        this.logger.warn({
          event: 'stream_stale_upload_not_deleted',
          mediaId: existing.id,
          streamUid: existing.streamUid,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    const upload = await this.stream.createDirectUpload({
      uploadLengthBytes: input.fileSize,
      maxDurationSeconds: streamReservationSeconds(input.durationSeconds),
      metadata: {
        name: input.filename,
        inspectionid: area.inspectionId,
        areaid: area.id,
        technicianid: user.id,
      },
    });
    await this.prisma.inspectionMedia.update({
      where: { id: existing.id },
      data: {
        streamUid: upload.streamUid,
        uploadStatus: MediaUploadStatus.SESSION_CREATED,
        uploadBytesTotal: input.fileSize,
        uploadBytesCompleted: 0,
        retryCount: { increment: 1 },
        // A session first asked for by an app from before the capture was sent
        // learns it here, when the updated app asks again.
        ...(input.capture ? { captureSummary: captureSummaryOf(input.capture) } : {}),
        // Given up on after the wait (2026-11-14), and on its way after all: it
        // is awaited again, and analysed when it lands like any other.
        ...(existing.failureCode === VIDEO_NEVER_ARRIVED
          ? {
              processingStatus: MediaProcessingStatus.PENDING,
              failedAt: null,
              failureCode: null,
              failureMessage: null,
            }
          : {}),
      },
    });
    this.logger.log({
      event: 'stream_upload_session_renewed',
      mediaId: existing.id,
      previousStreamUid: existing.streamUid,
      streamUid: upload.streamUid,
    });
    return this.sessionResponse(existing.id, upload.streamUid, upload.uploadUrl, upload.expiresAt);
  }

  /**
   * The "it arrived" answer, when Cloudflare holds every byte of this recording.
   *
   * Our own record first, then Cloudflare itself: the webhook that would have
   * marked it uploaded may not have come yet, or may have been lost. What
   * Cloudflare reports is applied as that webhook would have applied it, so
   * the area completes and processing starts exactly as it otherwise would.
   * Null when the bytes are not all there -- including a video Cloudflare no
   * longer has -- which the caller answers with a new upload.
   */
  /**
   * Takes off the recording an office upload replaces, once the upload is
   * ready. The reason is the one given when the replacement was asked for.
   * A failure here is logged and leaves both on the job, never the room empty.
   */
  private async retireReplaced(media: {
    id: string;
    organizationId: string;
    replacesMediaId: string | null;
    replaceReason: string | null;
    technicianId: string;
  }) {
    if (!media.replacesMediaId) return;
    try {
      await this.prisma.$transaction((tx) =>
        retireRecording(tx, {
          organizationId: media.organizationId,
          mediaId: media.replacesMediaId!,
          // The office user who uploaded the replacement.
          actorUserId: media.technicianId,
          reason: media.replaceReason?.trim() || 'Replaced by the office.',
          replacedByMediaId: media.id,
        }),
      );
    } catch (error) {
      this.logger.error({
        event: 'office_replacement_not_retired',
        mediaId: media.id,
        replacesMediaId: media.replacesMediaId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async deliveredSession(existing: {
    id: string;
    streamUid: string | null;
    uploadStatus: MediaUploadStatus;
  }) {
    if (!existing.streamUid) return null;
    if (existing.uploadStatus === MediaUploadStatus.UPLOADED)
      return this.sessionResponse(existing.id, existing.streamUid, null, null, true);
    const video = await this.stream.getVideo(existing.streamUid);
    if (!video || video.state === 'pendingupload') return null;
    await this.applyWebhook({
      uid: video.streamUid,
      status: { state: video.state, errorReasonText: video.errorReasonText },
      duration: video.durationSeconds,
      input: { width: video.widthPx, height: video.heightPx },
      thumbnail: video.thumbnailUrl,
    });
    return this.sessionResponse(existing.id, existing.streamUid, null, null, true);
  }

  private sessionResponse(
    videoId: string,
    streamUid: string,
    uploadUrl: string | null,
    expiresAt: string | null,
    /** Cloudflare already has every byte: there is nothing left to send. */
    uploaded = false,
  ) {
    return {
      videoId,
      streamUid,
      uploadUrl,
      uploaded,
      uploadProtocol: 'tus' as const,
      expiresAt,
      // Cloudflare requires every tus chunk except the last to be a multiple of
      // 256 KiB. These are multiples of it, so a client following them cannot
      // produce a rejected chunk.
      chunkPolicy: { minimumBytes: 5_242_880, preferredBytes: 10_485_760 },
    };
  }

  private validate(input: UploadSessionInput) {
    if (!ALLOWED_MIME_TYPES.has(input.mimeType))
      throw new ApplicationError(
        415,
        'UNSUPPORTED_VIDEO_TYPE',
        'That video format is not supported.',
      );
    if (!Number.isInteger(input.fileSize) || input.fileSize <= 0 || input.fileSize > MAX_UPLOAD_BYTES)
      throw new ApplicationError(413, 'VIDEO_TOO_LARGE', 'That recording is too large to upload.');
    if (
      !Number.isFinite(input.durationSeconds) ||
      input.durationSeconds <= 0 ||
      input.durationSeconds > MAX_VIDEO_SECONDS
    )
      throw new ApplicationError(
        422,
        'VIDEO_DURATION_INVALID',
        'That recording is longer than an area walkthrough allows.',
      );
  }
}
