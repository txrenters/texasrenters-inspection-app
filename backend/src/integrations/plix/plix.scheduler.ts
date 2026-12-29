import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';

import { BUSINESS_TIME_ZONE } from '../../common/business-day';
import { withTenant } from '../../database/tenant-context';
import { CameraLiveService } from './camera-live.service';
import { PlixReaderService } from './plix-reader.service';
import { getPlixConfig } from './plix.config';

/**
 * Once a minute (2026-12-30): the cameras are read, and a live view whose page
 * went away without saying so is stopped.
 *
 * Off without a key, and on a server with `PLIX_READING_ENABLED=false`.
 */
@Injectable()
export class PlixScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PlixScheduler.name);
  private job?: CronJob;
  private running = false;

  constructor(
    @Inject(PlixReaderService) private readonly reader: PlixReaderService,
    @Inject(CameraLiveService) private readonly live: CameraLiveService,
  ) {}

  onModuleInit() {
    if (!getPlixConfig()) {
      if (process.env.PLIX_API_KEY?.trim())
        this.logger.error({ event: 'plix_off', reason: 'PLIX_API_KEY is set and PLIX_ORGANIZATION_ID is not: nobody has cameras until it says whose key it is.' });
      return;
    }
    if (process.env.PLIX_READING_ENABLED === 'false') {
      this.logger.log({ event: 'plix_reading_disabled' });
      return;
    }
    this.job = CronJob.from({ cronTime: '* * * * *', onTick: () => void this.tick(), start: true, timeZone: BUSINESS_TIME_ZONE });
    this.logger.log({ event: 'plix_reading_scheduled' });
  }

  onModuleDestroy() {
    this.job?.stop();
  }

  async tick() {
    const config = getPlixConfig();
    if (this.running || !config) return;
    this.running = true;
    try {
      await withTenant(config.organizationId, async () => {
        // The one's trouble never stops the other.
        for (const [step, run] of [
          ['read', () => this.reader.readIfDue()],
          ['live', () => this.live.stopAbandoned()],
        ] as const)
          try {
            await run();
          } catch (error) {
            this.logger.error({ event: 'plix_tick_failed', step, message: error instanceof Error ? error.message : String(error) });
          }
      });
    } finally {
      this.running = false;
    }
  }
}
