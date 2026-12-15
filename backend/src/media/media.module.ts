import { Module } from '@nestjs/common';

import { ApiAuthGuard, PermissionsGuard } from '../common/auth';
import { CloudflareStreamWebhookGuard } from './cloudflare-stream-webhook.guard';
import { CloudflareStreamService } from './cloudflare-stream.service';
import {
  CloudflareStreamWebhookController,
  FrameSuggestionController,
  InspectionVideoController,
  OfficeVideoController,
  VideoStorageController,
} from './inspection-video.controller';
import { OfficeVideoService } from './office-video.service';
import { InspectionVideoService } from './inspection-video.service';
import { StreamReconcileScheduler } from './stream-reconcile.scheduler';
import { TechnicianModule } from '../technician/technician.module';

/**
 * Direct-to-Cloudflare video upload and the provider callback that reports what
 * became of it.
 *
 * Exports the Stream service so the playback endpoint can mint signed tokens
 * from the same credential holder rather than growing a second one.
 */
@Module({
  // For MediaProcessingService only: the webhook is where a Stream recording
  // becomes playable, and therefore where transcription and analysis have to be
  // started. TechnicianModule does not import this one, so there is no cycle.
  imports: [TechnicianModule],
  controllers: [
    InspectionVideoController,
    FrameSuggestionController,
    CloudflareStreamWebhookController,
    VideoStorageController,
    OfficeVideoController,
  ],
  providers: [
    InspectionVideoService,
    OfficeVideoService,
    CloudflareStreamService,
    CloudflareStreamWebhookGuard,
    ApiAuthGuard,
    PermissionsGuard,
    // The safety net for a webhook that never arrives. Registered here rather
    // than left as an uncalled method — see the class docstring for what a
    // lost delivery actually costs.
    StreamReconcileScheduler,
  ],
  exports: [CloudflareStreamService, InspectionVideoService],
})
export class MediaModule {}
