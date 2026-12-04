import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';

import { BUSINESS_TIME_ZONE } from '../../common/business-day';
import { withTenant } from '../../database/tenant-context';
import { JobberMismatchCheckService } from '../../integrations/jobber/jobber-mismatch-check.service';
import { getJobberConfig } from '../../integrations/jobber/jobber.config';

/** 6 a.m. in Texas, every day: the list is ready before the office opens at 7. */
const DEFAULT_CRON = '0 6 * * *';

/**
 * Runs the daily check that work here and in Jobber agree (2026-12-04).
 *
 * On wherever the Jobber sync is on, for the organization it syncs: the check
 * compares what the sync stored, so it means nothing without it. Reads only;
 * set `JOBBER_MISMATCH_CHECK_ENABLED=false` to stop it, and
 * `JOBBER_MISMATCH_CHECK_CRON` (Texas time) to move it.
 */
@Injectable()
export class JobberMismatchCheckScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobberMismatchCheckScheduler.name);
  private job: CronJob | null = null;
  private running = false;

  constructor(@Inject(JobberMismatchCheckService) private readonly checks: JobberMismatchCheckService) {}

  onModuleInit() {
    const { syncEnabled, schedulerOrganizationId } = getJobberConfig();
    if (process.env.JOBBER_MISMATCH_CHECK_ENABLED === 'false' || !syncEnabled || !schedulerOrganizationId) {
      this.logger.log({ event: 'jobber_mismatch_check_off' });
      return;
    }
    const expression = process.env.JOBBER_MISMATCH_CHECK_CRON?.trim() || DEFAULT_CRON;
    this.job = CronJob.from({
      cronTime: expression,
      onTick: () => void this.tick(schedulerOrganizationId),
      timeZone: BUSINESS_TIME_ZONE,
      start: true,
    });
    this.logger.log({ event: 'jobber_mismatch_check_scheduled', cron: expression, timeZone: BUSINESS_TIME_ZONE });
  }

  onModuleDestroy() {
    this.job?.stop();
    this.job = null;
  }

  async tick(organizationId: string) {
    if (this.running) return;
    this.running = true;
    try {
      // A cron has no request, so no tenant: without one every read comes back empty.
      await withTenant(organizationId, () => this.checks.run(organizationId, 'SCHEDULE'));
    } catch (error) {
      // Never throw out of a cron callback: an unhandled rejection takes the process down.
      this.logger.error({
        event: 'jobber_mismatch_check_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running = false;
    }
  }
}
