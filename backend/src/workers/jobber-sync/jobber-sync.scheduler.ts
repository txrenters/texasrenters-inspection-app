import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';

import { withTenant } from '../../database/tenant-context';
import { getJobberConfig } from '../../integrations/jobber/jobber.config';
import { JobberInvoiceFileWorker } from './jobber-invoice-files.worker';
import { JobberInvoiceWorker } from './jobber-invoice.worker';
import { JobberMirrorFileWorker } from './jobber-mirror-files.worker';
import { JobberMirrorWorker } from './jobber-mirror.worker';
import { JobberOutboundWorker } from './jobber-outbound.worker';
import { JobberSyncWorker } from './jobber-sync.worker';
import { JobberVisitChangeWorker } from './jobber-visit-change.worker';

/**
 * Runs the Jobber pull on a schedule.
 *
 * Starts nothing unless `JOBBER_SYNC_ENABLED` is exactly "true", a cron
 * expression is set, and an organization is named — the same fail-closed shape
 * the Propertyware scheduler uses. A half-configured deployment does nothing
 * rather than syncing an unexpected organization's calendar.
 */
@Injectable()
export class JobberSyncScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobberSyncScheduler.name);
  private readonly config = getJobberConfig();
  private job: CronJob | null = null;

  /**
   * Guards against a run that outlives its interval.
   *
   * A calendar large enough to be paced by the rate limiter can take longer
   * than the cron period, and two overlapping runs would both try to import the
   * same visits — surviving on the unique index, but wasting the whole budget
   * losing those races.
   */
  private running = false;

  constructor(
    @Inject(JobberSyncWorker) private readonly worker: JobberSyncWorker,
    @Inject(JobberOutboundWorker) private readonly outbound: JobberOutboundWorker,
    @Inject(JobberVisitChangeWorker) private readonly visitChanges: JobberVisitChangeWorker,
    @Inject(JobberInvoiceWorker) private readonly invoices: JobberInvoiceWorker,
    @Inject(JobberInvoiceFileWorker) private readonly invoiceFiles: JobberInvoiceFileWorker,
    @Inject(JobberMirrorWorker) private readonly mirror: JobberMirrorWorker,
    @Inject(JobberMirrorFileWorker) private readonly mirrorFiles: JobberMirrorFileWorker,
  ) {}

  onModuleInit() {
    const { syncEnabled, incrementalSyncCron, schedulerOrganizationId } = this.config;
    if (!syncEnabled || !incrementalSyncCron || !schedulerOrganizationId) {
      this.logger.log('Jobber sync scheduler is off.');
      return;
    }
    this.job = new CronJob(incrementalSyncCron, () => void this.tick(schedulerOrganizationId));
    this.job.start();
    this.logger.log(`Jobber sync scheduled (${incrementalSyncCron}).`);
  }

  /**
   * What the console needs to say whether background syncing is alive.
   *
   * Without this the page can only report the *last* run, which is
   * indistinguishable from a scheduler that died three hours ago — and this one
   * is off unless three environment variables agree, so "nothing has synced
   * lately" is a state somebody has to be able to see.
   *
   * `nextRunAt` comes from the CronJob rather than from lastRun + interval: the
   * expression fires on wall-clock boundaries, so adding the period to the last
   * run drifts away from the truth as soon as a run is slow or skipped.
   */
  describeSchedule() {
    if (!this.job) return { enabled: false, cron: null, nextRunAt: null, running: false };
    return {
      enabled: true,
      cron: this.config.incrementalSyncCron ?? null,
      nextRunAt: this.job.nextDate().toJSDate(),
      // A run that outlives its interval is why this flag exists at all; the
      // console showing "syncing now" is the same fact from the other side.
      running: this.running,
    };
  }

  onModuleDestroy() {
    this.job?.stop();
    this.job = null;
  }

  private async tick(organizationId: string) {
    if (this.running) {
      this.logger.warn('Skipping Jobber sync: the previous run has not finished.');
      return;
    }
    this.running = true;
    // Reset however the tick ends, so one unexpected throw can never leave
    // every later tick skipped as "still running".
    try {
      // Two independent try blocks, not one. The pull and the push fail for
      // different reasons, and a pull that dies on an unexpected visit shape must
      // not also strand completed inspections that Jobber is still owed.
      //
      // Both swallow: an unhandled rejection out of a cron callback takes the
      // process down, and each failure is already recorded — the pull's on the
      // connection, the push's on the task it belongs to.
      /**
       * Every tick runs inside a tenant context, and without one this whole
       * scheduler is inert.
       *
       * Row-level security is on for `Inspection`, `OrganizationMember` and
       * `InspectionAssignment`. A request gets its context from the interceptor;
       * a cron has no request, so an unwrapped background run reads an empty
       * database and reports a clean, busy-looking result — 215 seen, nothing
       * done. It cost a while to find precisely because nothing errors: the reads
       * simply return nothing and every branch takes the "no change" path.
       *
       * The Propertyware coordinator has always done this. This one did not.
       */
      try {
        const result = await withTenant(organizationId, () => this.worker.run(organizationId));
        this.logger.log(
          `Jobber sync ${result.correlationId}: ${result.visitsSeen} seen, ${result.imported} imported, ` +
            `${result.rescheduled} rescheduled, ${result.unmatched} unmatched, ${result.rejected} rejected, ` +
            `${result.alreadyComplete} already complete, ${result.notSynced} not synced, ` +
            `${result.assigned} assigned, ${result.completedFromJobber} completed from Jobber, ` +
            `${result.withdrawn} off Jobber's calendar.`,
        );
      } catch (error) {
        this.logger.error(
          `Jobber sync failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      try {
        // Drained on the same tick rather than its own schedule: the outbox is
        // small, and one cadence means one place to look when Jobber is quiet.
        const pushed = await withTenant(organizationId, () => this.outbound.run(organizationId));
        if (pushed.processed)
          this.logger.log(
            `Jobber push: ${pushed.sent} sent, ${pushed.failed} retrying, ${pushed.abandoned} abandoned.`,
          );
      } catch (error) {
        this.logger.error(
          `Jobber push failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      try {
        // The office's changes from the Schedule's windows, on the same tick and
        // after the outbox: still one writer to Jobber at a time. Sends nothing
        // unless JOBBER_SCHEDULE_EDITS is `live`.
        const changed = await withTenant(organizationId, () => this.visitChanges.run(organizationId));
        if (changed.processed)
          this.logger.log(
            `Schedule changes: ${changed.sent} sent, ${changed.failed} retrying, ${changed.abandoned} abandoned.`,
          );
      } catch (error) {
        this.logger.error(
          `Schedule changes failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      try {
        // Last, and bounded: the visits are what technicians drive to, so they
        // never wait behind the invoices' first read (JobberInvoiceWorker).
        const invoices = await withTenant(organizationId, () => this.invoices.run(organizationId));
        if (invoices.pages || (invoices.problem && !invoices.skipped))
          this.logger.log(
            `Jobber invoices (${invoices.mode}): ${invoices.pages} pages, ${invoices.created} new, ` +
              `${invoices.updated} updated, ${invoices.readAlone} read alone` +
              `${invoices.caughtUp ? ', caught up' : ''}${invoices.problem ? `, stopped: ${invoices.problem}` : ''}` +
              (invoices.paymentPages
                ? `; payments: ${invoices.paymentPages} pages, ${invoices.paired} paired, ${invoices.unpaired} unpaired` +
                  `${invoices.paymentsCaughtUp ? ', caught up' : ''}`
                : '') +
              '.',
          );
        // Their files, copied into the console's own storage (2026-11-06, phase 7):
        // only once the first read is done and Jobber answered, a couple of dozen a
        // run, so the copying never holds up the invoices.
        if (invoices.mode === 'changed' && !invoices.problem && !invoices.skipped) {
          try {
            const files = await withTenant(organizationId, () => this.invoiceFiles.run(organizationId));
            if (files.copied || files.failed)
              this.logger.log(`Jobber invoice files: ${files.copied} copied, ${files.failed} not copied.`);
          } catch (error) {
            this.logger.error(
              `Jobber invoice file copy failed: ${error instanceof Error ? error.message : 'unknown error'}`,
            );
          }
        }
      } catch (error) {
        this.logger.error(
          `Jobber invoice read failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      // The read-only copy of every Jobber record (2026-11-24): last on the tick,
      // so visits, the outbox and invoices always have the bucket first.
      if (this.config.mirrorEnabled) {
        try {
          const mirrored = await withTenant(organizationId, () => this.mirror.run(organizationId));
          if (mirrored.pages || mirrored.kinds.some((k) => k.problem))
            this.logger.log(
              `Jobber mirror: ${mirrored.pages} pages; ` +
                mirrored.kinds
                  .map((k) => `${k.kind} ${k.mode} ${k.saved} saved${k.caughtUp ? ', caught up' : ''}${k.problem ? `, ${k.problem}` : ''}`)
                  .join('; ') +
                '.',
            );
          if (!mirrored.skipped && !mirrored.kinds.some((k) => k.problem === 'THROTTLED')) {
            const files = await withTenant(organizationId, () => this.mirrorFiles.run(organizationId));
            if (files.copied || files.failed)
              this.logger.log(`Jobber mirror files: ${files.copied} copied, ${files.failed} not copied.`);
          }
        } catch (error) {
          this.logger.error(`Jobber mirror failed: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
