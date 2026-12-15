/* DTO classes and guards are runtime imports required by Nest metadata. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { VideoStorageResponse } from '@texasrenters/shared';

import {
  ApiAuthGuard,
  type AuthenticatedRequest,
  PermissionsGuard,
  RequirePermissions,
} from '../common/auth';
import { CloudflareStreamWebhookGuard } from './cloudflare-stream-webhook.guard';
import { CloudflareStreamService } from './cloudflare-stream.service';
import {
  CaptureSnapshotDto,
  CreateUploadSessionDto,
  PreviewAnalysisDto,
  RemoveOfficeVideoDto,
  ReplaceOfficeVideoDto,
} from './inspection-video.dto';
import { InspectionVideoService } from './inspection-video.service';
import { OfficeVideoService } from './office-video.service';

@ApiTags('Inspection video')
@Controller('inspection-videos')
export class InspectionVideoController {
  constructor(@Inject(InspectionVideoService) private readonly service: InspectionVideoService) {}

  /**
   * Reserve a direct-to-Cloudflare upload.
   *
   * Authenticated as the technician, and authorized against the assignment
   * inside the service — holding a valid token is not enough to attach evidence
   * to an arbitrary inspection. Returns a short-lived upload URL and nothing
   * else; the Cloudflare API token never leaves the backend.
   */
  @Post('upload-session')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  createUploadSession(
    @Req() request: AuthenticatedRequest,
    @Body() body: CreateUploadSessionDto,
  ) {
    return this.service.createUploadSession(request.user, body);
  }

  /**
   * A short-lived signed manifest URL for one recording.
   *
   * Deliberately not permission-gated by a decorator: this serves both the web
   * console and the technician who recorded the video, who holds no admin
   * permissions at all. The service authorizes each caller against the
   * inspection instead, so neither is granted the other's reach.
   */
  @Get(':videoId/playback')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  playback(@Req() request: AuthenticatedRequest, @Param('videoId') videoId: string) {
    return this.service.getPlayback(request.user, videoId);
  }

  /**
   * A short-lived link that saves the recording as an MP4 file.
   *
   * Authorized inside the service exactly as playback is: whoever may watch a
   * recording may save it. A POST because it may ask Cloudflare to make the
   * file and records who took a copy; asking again is safe.
   */
  @Post(':videoId/download')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  @HttpCode(200)
  download(@Req() request: AuthenticatedRequest, @Param('videoId') videoId: string) {
    return this.service.getDownload(request.user, videoId);
  }

  /**
   * Cut a still from a recording and file it as report evidence.
   *
   * Reviewer-side by design, and authorized inside the service against the
   * organization rather than an assignment: a technician may watch their own
   * recording, but deciding which frame becomes evidence in a report handed to
   * a tenant is the office's call.
   */
  /** The narration word for word, for the reviewer. Authorized inside the service. */
  @Get(':videoId/transcript')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  transcript(@Req() request: AuthenticatedRequest, @Param('videoId') videoId: string) {
    return this.service.getTranscript(request.user, videoId);
  }

  @Post(':videoId/snapshot')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  captureSnapshot(
    @Req() request: AuthenticatedRequest,
    @Param('videoId') videoId: string,
    @Body() body: CaptureSnapshotDto,
  ) {
    return this.service.captureSnapshot(request.user, videoId, body);
  }

  /**
   * Run the AI analysis of one recording again. Answers at once; the work takes
   * minutes and its progress is on the recording in the area's evidence.
   *
   * Reviewer-side, authorized inside the service like the snapshot above.
   */
  @Post(':videoId/reanalyze')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  @HttpCode(202)
  reanalyze(@Req() request: AuthenticatedRequest, @Param('videoId') videoId: string) {
    return this.service.reanalyze(request.user, videoId);
  }

  /**
   * What the analysis would find under draft house rules, stored nowhere.
   * Authorized inside the service as configuring the AI.
   */
  @Post(':videoId/preview-analysis')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  @HttpCode(200)
  previewAnalysis(
    @Req() request: AuthenticatedRequest,
    @Param('videoId') videoId: string,
    @Body() body: PreviewAnalysisDto,
  ) {
    return this.service.previewAnalysis(request.user, videoId, body.houseRules);
  }
}

/**
 * The AI's suggested photographs for findings: file one, or set it aside.
 *
 * Reviewer-side, authorized inside the service like a snapshot: deciding which
 * frame becomes report evidence is the office's call.
 */
@ApiTags('Inspection video')
@Controller('admin/frame-suggestions')
export class FrameSuggestionController {
  constructor(@Inject(InspectionVideoService) private readonly service: InspectionVideoService) {}

  @Post(':suggestionId/accept')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  @HttpCode(200)
  accept(@Req() request: AuthenticatedRequest, @Param('suggestionId') suggestionId: string) {
    return this.service.acceptFrameSuggestion(request.user, suggestionId);
  }

  @Post(':suggestionId/dismiss')
  @ApiBearerAuth()
  @UseGuards(ApiAuthGuard)
  @HttpCode(200)
  dismiss(@Req() request: AuthenticatedRequest, @Param('suggestionId') suggestionId: string) {
    return this.service.dismissFrameSuggestion(request.user, suggestionId);
  }
}

/**
 * How full Cloudflare Stream's storage is, for the console's warning.
 *
 * Every room video stops when the plan is full (2026-12-04), so the office is
 * told on every console page once it nears the plan, before a technician's
 * phone is the first to know. Read by anyone who reads inspections; the
 * reading is cached in the Stream service, so the console asking from every
 * desk is still one look at Cloudflare a quarter of an hour.
 */
@ApiTags('Inspection video')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/video-storage')
export class VideoStorageController {
  constructor(@Inject(CloudflareStreamService) private readonly stream: CloudflareStreamService) {}

  @Get()
  @RequirePermissions('inspections:read')
  async status(): Promise<VideoStorageResponse> {
    return { usage: await this.stream.storageUsage() };
  }
}

/**
 * The office removes a room's video from a job, or uploads one in its place
 * (2026-12-15). Nothing is deleted; see `OfficeVideoService`.
 */
@ApiTags('Inspection video')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/inspections/:inspectionId/videos/:videoId')
export class OfficeVideoController {
  constructor(@Inject(OfficeVideoService) private readonly service: OfficeVideoService) {}

  @Post('remove')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  remove(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('videoId') videoId: string,
    @Body() body: RemoveOfficeVideoDto,
  ) {
    return this.service.remove(request.user, inspectionId, videoId, body.reason);
  }

  /** A Cloudflare upload link for the video going in this one's place. */
  @Post('replace-session')
  @HttpCode(200)
  @RequirePermissions('inspections:manage')
  replaceSession(
    @Req() request: AuthenticatedRequest,
    @Param('inspectionId') inspectionId: string,
    @Param('videoId') videoId: string,
    @Body() body: ReplaceOfficeVideoDto,
  ) {
    return this.service.replaceSession(request.user, inspectionId, videoId, body);
  }
}

/**
 * Cloudflare's callback, on its own controller because it is authenticated
 * completely differently: no bearer token, no user, only a signature over the
 * raw body. Mounting it beside the technician routes would put an unauthenticated
 * path one decorator slip away from them.
 */
@ApiTags('Inspection video')
@Controller('webhooks/cloudflare-stream')
export class CloudflareStreamWebhookController {
  constructor(@Inject(InspectionVideoService) private readonly service: InspectionVideoService) {}

  @Post()
  @ApiExcludeEndpoint()
  @UseGuards(CloudflareStreamWebhookGuard)
  // 200 for anything that passed the signature check, including payloads this
  // backend cannot use. Cloudflare retries non-2xx, so answering 4xx to a video
  // we deleted would earn an indefinite retry loop for no benefit.
  @HttpCode(200)
  async receive(@Body() body: Record<string, unknown>) {
    const result = await this.service.applyWebhook(body);
    return { received: true, ...result };
  }
}
