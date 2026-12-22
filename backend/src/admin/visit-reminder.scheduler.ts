import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';

import { SYSTEM_TENANT, withTenant } from '../database/tenant-context';
import { VisitReminderService } from './visit-reminder.service';

/**
 * Looks once a minute for team reminders whose moment has come (2026-12-22).
 *
 * One small read of this app's own rows -- only visits somebody set a
 * reminder on -- and a push for each that is due. It calls no provider that
 * bills. `VISIT_REMINDERS_ENABLED=false` stops it; it never runs under test.
 */
@Injectable()
export class VisitReminderScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VisitReminderScheduler.name);
  private job: CronJob | null = null;
  private running = false;

  constructor(@Inject(VisitReminderService) private readonly reminders: VisitReminderService) {}

  onModuleInit() {
    if (process.env.VISIT_REMINDERS_ENABLED === 'false' || process.env.NODE_ENV === 'test') {
      this.logger.log({ event: 'visit_reminders_off' });
      return;
    }
    this.job = CronJob.from({ cronTime: '* * * * *', onTick: () => void this.tick(), start: true });
  }

  onModuleDestroy() {
    this.job?.stop();
    this.job = null;
  }

  async tick() {
    // A slow minute is not overtaken by the next.
    if (this.running) return;
    this.running = true;
    try {
      // A cron has no request, so no tenant: without one every read comes back empty.
      await withTenant(SYSTEM_TENANT, () => this.reminders.sendDue());
    } catch (error) {
      // Never throw out of a cron callback: an unhandled rejection takes the process down.
      this.logger.error({ event: 'visit_reminders_failed', message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.running = false;
    }
  }
}
