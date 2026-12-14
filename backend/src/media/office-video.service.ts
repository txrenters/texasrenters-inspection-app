import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { MediaProcessingStatus, MediaUploadStatus } from '@prisma/client';
import { MAX_VIDEO_SECONDS, streamReservationSeconds } from '@texasrenters/shared';

import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import type { AuthenticatedUser } from '../common/auth';
import { businessDayBounds } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { MediaProcessingService } from '../technician/media-processing.service';
import { CloudflareStreamService } from './cloudflare-stream.service';
import { LIVE_RECORDING, retireRecording } from './retire-recording';

const MAX_UPLOAD_BYTES = 2_000_000_000;
const ALLOWED_MIME_TYPES = new Set(['video/mp4', 'video/quicktime']);

/**
 * How many videos one organization's office may upload in place of others in
 * a Texas day. Each one is a Cloudflare Stream upload and a full AI run
 * (transcription, findings, a look at the video, the room's summary and
 * checklist answers, and a move-out's comparison), so the day is capped.
 */
export function officeReplacementsPerDay(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.OFFICE_VIDEO_REPLACEMENTS_PER_DAY);
  return Number.isInteger(value) && value >= 0 ? value : 20;
}

export interface OfficeReplaceInput {
  reason: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  durationSeconds: number;
  /** Client-generated; asking again with it answers with the same upload. */
  idempotencyKey: string;
}

/**
 * The office removes or replaces a room's video on a job's report (2026-12-15:
 * "remove and replace photos or videos on the job reports").
 *
 * Nothing is deleted. A removed video keeps its row, its Stream video and its
 * AI history, and is left out of everything that shows or reads recordings
 * (`LIVE_RECORDING`). A replacement is uploaded from the browser straight to
 * Cloudflare, as the phone does, and runs through the same pipeline; the video
 * it replaces comes off only when it is ready, so a failed upload never leaves
 * the room without its video (`InspectionVideoService.applyWebhook`).
 */
@Injectable()
export class OfficeVideoService {
  private readonly logger = new Logger(OfficeVideoService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CloudflareStreamService) private readonly stream: CloudflareStreamService,
    @Optional()
    @Inject(MediaProcessingService)
    private readonly mediaProcessing?: MediaProcessingService,
    @Optional()
    @Inject(CacheInvalidationService)
    private readonly cacheInvalidation?: CacheInvalidationService,
  ) {}

  /** Takes a room's video off the job. */
  async remove(user: AuthenticatedUser, inspectionId: string, videoId: string, reason: string) {
    const why = this.reason(reason);
    await this.video(user, inspectionId, videoId);
    const retired = await this.prisma.$transaction((tx) =>
      retireRecording(tx, {
        organizationId: user.organizationId,
        mediaId: videoId,
        actorUserId: user.id,
        reason: why,
      }),
    );
    if (!retired)
      throw new ApplicationError(409, 'VIDEO_ALREADY_REMOVED', 'This video was already removed.');
    // In the background: the room's summary and the comparison are drawn again.
    void this.mediaProcessing?.afterRecordingRemoved(user.organizationId, inspectionId, retired.inspectionAreaId);
    await this.cacheInvalidation?.publish({ type: 'inspection.changed', organizationId: user.organizationId });
    return { removed: true as const, findingsRejected: retired.findingsRejected, stillsRemoved: retired.stillsRemoved };
  }

  /**
   * A Cloudflare upload for a video to go in another's place.
   *
   * The new recording joins the same room as the same kind of recording, under
   * the office user who sent it. Asked again with the same key it answers with
   * the same recording, on a fresh upload link if the first never finished.
   * A replacement of the same video still not ready is set aside: the newest
   * one asked for is the one that counts.
   */
  async replaceSession(user: AuthenticatedUser, inspectionId: string, videoId: string, input: OfficeReplaceInput) {
    const why = this.reason(input.reason);
    this.validate(input);
    const old = await this.video(user, inspectionId, videoId);
    const providerMediaId = `office-${input.idempotencyKey}`;

    const again = await this.prisma.inspectionMedia.findFirst({
      where: { organizationId: user.organizationId, providerMediaId, replacesMediaId: old.id },
      select: { id: true, streamUid: true, uploadStatus: true, readyAt: true, removedAt: true },
    });
    if (again?.removedAt)
      throw new ApplicationError(409, 'REPLACEMENT_SET_ASIDE', 'A newer replacement of this video was started.');
    if (again && (again.readyAt || again.uploadStatus === MediaUploadStatus.UPLOADED))
      return this.session(again.id, again.streamUid, null, null, true);

    if (!again) await this.withinCeiling(user.organizationId);

    const upload = await this.stream.createDirectUpload({
      uploadLengthBytes: input.fileSize,
      maxDurationSeconds: streamReservationSeconds(input.durationSeconds),
      metadata: {
        name: input.filename,
        inspectionid: inspectionId,
        areaid: old.inspectionAreaId,
        technicianid: user.id,
      },
    });

    if (again) {
      if (again.streamUid) await this.dropUpload(again.id, again.streamUid);
      await this.prisma.inspectionMedia.update({
        where: { id: again.id },
        data: {
          streamUid: upload.streamUid,
          uploadStatus: MediaUploadStatus.SESSION_CREATED,
          uploadBytesTotal: input.fileSize,
          uploadBytesCompleted: 0,
          retryCount: { increment: 1 },
        },
      });
      return this.session(again.id, upload.streamUid, upload.uploadUrl, upload.expiresAt);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      // Earlier replacements of this video that never became ready.
      const earlier = await tx.inspectionMedia.findMany({
        where: { organizationId: user.organizationId, replacesMediaId: old.id, readyAt: null, ...LIVE_RECORDING },
        select: { id: true },
      });
      for (const media of earlier)
        await retireRecording(tx, {
          organizationId: user.organizationId,
          mediaId: media.id,
          actorUserId: user.id,
          reason: 'Set aside for a newer replacement of the same video.',
        });
      const media = await tx.inspectionMedia.create({
        data: {
          organizationId: user.organizationId,
          propertyId: old.propertyId,
          inspectionId,
          inspectionAreaId: old.inspectionAreaId,
          technicianId: user.id,
          provider: 'cloudflare_stream',
          providerMediaId,
          storageKey: null,
          streamUid: upload.streamUid,
          mimeType: input.mimeType,
          durationSeconds: Math.round(input.durationSeconds),
          recordingType: old.recordingType,
          label: old.label,
          category: old.category,
          originalFilename: input.filename,
          uploadBytesTotal: input.fileSize,
          uploadBytesCompleted: 0,
          // When it was recorded is not known; the old one's time keeps the
          // room's place in the visit.
          recordedAt: old.recordedAt ?? new Date(),
          uploadStatus: MediaUploadStatus.SESSION_CREATED,
          processingStatus: MediaProcessingStatus.PENDING,
          replacesMediaId: old.id,
          replaceReason: why,
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'INSPECTION_VIDEO_REPLACEMENT_STARTED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: {
            mediaId: media.id,
            replacesMediaId: old.id,
            inspectionAreaId: old.inspectionAreaId,
            reason: why,
            filename: input.filename,
            fileSize: input.fileSize,
            setAside: earlier.map((row) => row.id),
          },
        },
      });
      return media;
    });
    return this.session(created.id, upload.streamUid, upload.uploadUrl, upload.expiresAt);
  }

  /** The video, on this inspection, in this organization, and still on the job. */
  private async video(user: AuthenticatedUser, inspectionId: string, videoId: string) {
    const media = await this.prisma.inspectionMedia.findFirst({
      where: { id: videoId, inspectionId, organizationId: user.organizationId },
      select: {
        id: true,
        propertyId: true,
        inspectionAreaId: true,
        recordingType: true,
        label: true,
        category: true,
        recordedAt: true,
        removedAt: true,
        replacesMediaId: true,
        readyAt: true,
      },
    });
    if (!media) throw new ApplicationError(404, 'INSPECTION_MEDIA_NOT_FOUND', 'Video was not found.');
    if (media.removedAt)
      throw new ApplicationError(409, 'VIDEO_ALREADY_REMOVED', 'This video was already removed.');
    // A replacement still on its way is not itself replaced or removed here:
    // it is set aside by the next replacement, or taken off once it is ready.
    if (media.replacesMediaId && !media.readyAt)
      throw new ApplicationError(
        409,
        'REPLACEMENT_STILL_UPLOADING',
        'This video is a replacement still on its way. Wait until it is ready.',
      );
    return media;
  }

  private async withinCeiling(organizationId: string) {
    const ceiling = officeReplacementsPerDay();
    const { start } = businessDayBounds();
    const today = await this.prisma.inspectionMedia.count({
      where: { organizationId, replacesMediaId: { not: null }, createdAt: { gte: start } },
    });
    if (today >= ceiling) {
      this.logger.warn({ event: 'office_video_replacement_ceiling', organizationId, ceiling });
      throw new ApplicationError(
        429,
        'VIDEO_REPLACEMENTS_DAILY_LIMIT',
        `The office has replaced ${ceiling} videos today, the most a day allows. Try again tomorrow.`,
      );
    }
  }

  private reason(reason: string) {
    const why = (reason ?? '').trim();
    if (why.length < 3)
      throw new ApplicationError(422, 'REASON_REQUIRED', 'Say why, in a few words.');
    return why.slice(0, 500);
  }

  private validate(input: OfficeReplaceInput) {
    if (!ALLOWED_MIME_TYPES.has(input.mimeType))
      throw new ApplicationError(415, 'UNSUPPORTED_VIDEO_TYPE', 'Upload an MP4 or MOV video.');
    if (!Number.isInteger(input.fileSize) || input.fileSize <= 0 || input.fileSize > MAX_UPLOAD_BYTES)
      throw new ApplicationError(413, 'VIDEO_TOO_LARGE', 'That video is larger than 2 GB.');
    if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 || input.durationSeconds > MAX_VIDEO_SECONDS)
      throw new ApplicationError(
        422,
        'VIDEO_DURATION_INVALID',
        `That video is longer than a room's walkthrough allows (${Math.round(MAX_VIDEO_SECONDS / 60)} minutes).`,
      );
  }

  private async dropUpload(mediaId: string, streamUid: string) {
    await this.stream.deleteVideo(streamUid).catch((error: unknown) =>
      this.logger.warn({
        event: 'stream_stale_upload_not_deleted',
        mediaId,
        streamUid,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  private session(
    videoId: string,
    streamUid: string | null,
    uploadUrl: string | null,
    expiresAt: string | null,
    uploaded = false,
  ) {
    return { videoId, streamUid, uploadUrl, uploaded, uploadProtocol: 'tus' as const, expiresAt };
  }
}
