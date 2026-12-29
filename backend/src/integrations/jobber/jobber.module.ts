import { Module } from '@nestjs/common';

import { ApiAuthGuard, PermissionsGuard } from '../../common/auth';
import { InvoiceFileStorageService } from '../../common/invoice-file-storage.service';
import { RealtimeModule } from '../../realtime/realtime.module';
import { JobberInvoiceFileWorker } from '../../workers/jobber-sync/jobber-invoice-files.worker';
import { JobberInvoiceWorker } from '../../workers/jobber-sync/jobber-invoice.worker';
import { JobberMirrorFileWorker } from '../../workers/jobber-sync/jobber-mirror-files.worker';
import { JobberMirrorWorker } from '../../workers/jobber-sync/jobber-mirror.worker';
import { JobberMismatchCheckScheduler } from '../../workers/jobber-sync/jobber-mismatch-check.scheduler';
import { JobberOutboundWorker } from '../../workers/jobber-sync/jobber-outbound.worker';
import { JobberSyncScheduler } from '../../workers/jobber-sync/jobber-sync.scheduler';
import { JobberSyncWorker } from '../../workers/jobber-sync/jobber-sync.worker';
import { JobberVisitChangeWorker } from '../../workers/jobber-sync/jobber-visit-change.worker';
import { InvoiceTakeoverController } from './invoice-takeover.controller';
import { InvoiceTakeoverService } from './invoice-takeover.service';
import { JobberClient } from './jobber.client';
import { JobberDayActionsService } from './jobber-day-actions.service';
import { JobberVisitChangeService } from './jobber-visit-change.service';
import { JobberVisitDetailsService } from './jobber-visit-details.service';
import { JobberAddressSearchService } from './jobber-address-search.service';
import { JobberDayService } from './jobber-day.service';
import { JobberUnscheduledService } from './jobber-unscheduled.service';
import { JobberClientService } from './jobber-client.service';
import { JobberJobService } from './jobber-job.service';
import { JobberSchemaCheckService } from './jobber-schema-check.service';
import { JobberMirrorService } from './jobber-mirror.service';
import { JobberMismatchCheckService } from './jobber-mismatch-check.service';
import { JOBBER_CONFIG, getJobberConfig } from './jobber.config';
import { JobberIntegrationController, JobberOAuthCallbackController } from './jobber.controller';
import { JobberWebhookController } from './jobber.webhook.controller';
import { JobberWebhookGuard } from './jobber-webhook.guard';
import { JobberWebhookService } from './jobber.webhook.service';
import { JobberMappingService } from './jobber.mapping.service';
import { JobberOAuthService } from './jobber.oauth.service';
import { JobberService } from './jobber.service';
import { JobberTokenService } from './jobber.tokens.service';
import { JobberTaskPlaceService } from './jobber-task-place.service';
import { JobberTaskService } from './jobber-task.service';
import { ScheduleItemService } from './schedule-item.service';
import { InspectionMediaStorageService } from '../../technician/inspection-media-storage.service';
import { JobberJobVisitsService } from './jobber-job-visits.service';
import { ScheduleJobberJobService } from './schedule-jobber-job.service';
import { ScheduleJobberRequestService } from './schedule-jobber-request.service';

@Module({
  // The sync tells a technician when a job of theirs is removed (2026-10-07).
  imports: [RealtimeModule],
  controllers: [JobberIntegrationController, JobberOAuthCallbackController, JobberWebhookController, InvoiceTakeoverController],
  providers: [
    { provide: JOBBER_CONFIG, useFactory: getJobberConfig },
    JobberTokenService,
    JobberOAuthService,
    JobberClient,
    JobberMappingService,
    JobberService,
    JobberDayService,
    // Jobber's Unscheduled list, from the copies this app holds (2026-12-10).
    JobberUnscheduledService,
    // The daily check that work here and in Jobber agree (2026-12-04).
    JobberMismatchCheckService,
    JobberMismatchCheckScheduler,
    JobberDayActionsService,
    JobberJobService,
    JobberSchemaCheckService,
    JobberClientService,
    JobberVisitDetailsService,
    JobberVisitChangeService,
    // "Search client or address" for an address made in Jobber since the copy's daily walk (2026-12-28).
    JobberAddressSearchService,
    ScheduleItemService,
    // Where a task's photographs are kept (2026-12-08): the inspection media's own private storage, which has no dependencies.
    InspectionMediaStorageService,
    // Jobber's own tasks on the Schedule (2026-12-08): read by the sync, shown by the day.
    JobberTaskPlaceService,
    JobberTaskService,
    ScheduleJobberJobService,
    JobberJobVisitsService,
    ScheduleJobberRequestService,
    JobberSyncWorker,
    JobberOutboundWorker,
    JobberVisitChangeWorker,
    JobberInvoiceWorker,
    JobberInvoiceFileWorker,
    JobberMirrorWorker,
    JobberMirrorFileWorker,
    JobberMirrorService,
    InvoiceFileStorageService,
    InvoiceTakeoverService,
    JobberWebhookService,
    JobberWebhookGuard,
    JobberSyncScheduler,
    ApiAuthGuard,
    PermissionsGuard,
  ],
  exports: [JobberClient, JobberTokenService, JobberMappingService, JobberSyncWorker, JobberOutboundWorker, JobberDayService, JobberAddressSearchService],
})
export class JobberModule {}
