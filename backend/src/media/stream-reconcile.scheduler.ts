import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { CronJob } from 'cron';

import { CloudflareStreamService } from './cloudflare-stream.service';
import { InspectionVideoService } from './inspection-video.service';

/**
 * Asks Cloudflare about recordings whose webhook never arrived.
 *
 * `InspectionVideoService.reconcileStuckVideos` was written for exactly this
 * and nothing ever called it, which made the whole video pipeline depend on a
 * single HTTP call landing. It does not always land: the webhook is one URL per
 * Cloudflare account, so pointing it at one environment silently removes it
 * from the other, and a backend that happens to be restarting misses a delivery
 * outright.
 *
 * The consequences are larger than a stalled player, because the webhook is the
 * only moment this backend learns a Stream recording exists and is playable.
 * Losing it means no `readyAt`, so no playback; no transcription and no
 * analysis, so an inspection reads as "the AI found nothing" rather than "the
 * AI never ran"; and an area that never reaches COMPLETED, which blocks
 * submission of an inspection whose evidence is safely stored.
 *
 * Every five minutes, and cheap: the query is bounded, indexed on
 * processingStatus, and skips anything younger than ten minutes so a healthy
 * upload in progress is never polled. A run with nothing stuck costs one
 * database query and no Cloudflare calls at all, which is why this is
 * unconditional rather than hidden behind a flag — a safety net nobody
 * remembered to enable is the situation this is fixing.
 */
@Injectable()
export class StreamReconcileScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StreamReconcileScheduler.name);
  private job?: CronJob;
  /** Hourly: upload placeholders that never got their video (`releaseNeverArrived`). */
  private releaseJob?: CronJob;
  /** One run at a time; a slow sweep must not stack on the next tick. */
  private running = false;
  private releasing = false;

  constructor(
    @Inject(InspectionVideoService) private readonly videos: InspectionVideoService,
    @Inject(CloudflareStreamService) private readonly stream: CloudflareStreamService,
  ) {}

  onModuleInit() {
    const expression = process.env.STREAM_RECONCILE_CRON ?? '*/5 * * * *';
    this.job = new CronJob(expression, () => void this.sweep());
    this.job.start();
    this.logger.log({ event: 'stream_reconcile_scheduled', cron: expression });

    const releaseExpression = process.env.STREAM_RELEASE_CRON ?? '23 * * * *';
    this.releaseJob = new CronJob(releaseExpression, () => void this.releaseNeverArrived());
    this.releaseJob.start();
    this.logger.log({ event: 'stream_placeholder_release_scheduled', cron: releaseExpression });
  }

  onModuleDestroy() {
    this.job?.stop();
    this.releaseJob?.stop();
  }

  /**
   * Frees the storage Cloudflare holds for upload links whose video never came
   * (2026-12-04: ten such links held 300 of the plan's 1,000 minutes, and the
   * plan filled on 703 minutes of real video). Hourly, not every five minutes:
   * a placeholder is let go only after three hours, so an hour more or less
   * changes little, and Cloudflare is asked once an hour rather than twelve.
   */
  private async releaseNeverArrived() {
    if (this.releasing) return;
    this.releasing = true;
    try {
      const result = await this.stream.releaseNeverArrivedUploads();
      if (result.released.length || result.failed)
        this.logger.warn({
          event: 'stream_placeholders_released',
          released: result.released.length,
          failed: result.failed,
          minutesFreed: Math.round(result.released.reduce((sum, item) => sum + item.reservedMinutes, 0)),
          streamUids: result.released.map((item) => item.streamUid),
          detail: 'Upload links whose video never arrived were let go; their phones get new ones when they ask again.',
        });
    } catch (error) {
      // Never throw out of a cron callback (see `reconcile`).
      this.logger.error({
        event: 'stream_placeholder_release_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.releasing = false;
    }
  }

  private async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      await this.reconcile();
      // After, and on its own: it needs nothing from Cloudflare's API, so an
      // outage that failed the reconcile is no reason to skip it.
      await this.retryAnalysis();
      // And the inspections whose wait for late videos ran out (2026-11-14).
      await this.settleLateVideos();
    } finally {
      this.running = false;
    }
  }

  private async reconcile() {
    try {
      const result = await this.videos.reconcileStuckVideos();
      // Only when it did something. A quiet sweep every five minutes would
      // bury the runs that matter.
      if (result.reconciled > 0)
        this.logger.warn({
          event: 'stream_reconcile_recovered',
          ...result,
          detail: 'Recordings recovered whose webhook never arrived — check the Cloudflare webhook URL.',
        });
    } catch (error) {
      // Never throw out of a cron callback: an unhandled rejection here takes
      // the process down, and a failed sweep is not worth an outage.
      this.logger.error({
        event: 'stream_reconcile_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async settleLateVideos() {
    try {
      const result = await this.videos.settleOverdueLateVideos();
      if (result.settled > 0)
        this.logger.warn({
          event: 'late_videos_settled',
          ...result,
          detail: 'Inspections sent to review after their wait for videos still on the phone ran out.',
        });
    } catch (error) {
      this.logger.error({
        event: 'late_videos_settle_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async retryAnalysis() {
    try {
      const result = await this.videos.retryFailedAnalysis();
      if (result.queued > 0)
        this.logger.warn({
          event: 'stream_analysis_retried',
          ...result,
          detail: 'Transcription and analysis queued again for recordings where they failed.',
        });
    } catch (error) {
      this.logger.error({
        event: 'stream_analysis_retry_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
