import { Test } from '@nestjs/testing';

import { AdminModule } from '../src/admin/admin.module';
import { ComparisonReportService } from '../src/admin/comparison-report.service';
import { ComparisonService } from '../src/admin/comparison.service';
import { ReportShareService } from '../src/admin/report-share.service';
import { AdminController } from '../src/admin/admin.controller';
import { AiProviderSettingsService } from '../src/admin/ai-provider-settings.service';
import { ChecklistPrefillService } from '../src/technician/checklist-prefill.service';
import { MediaProcessingService } from '../src/technician/media-processing.service';
import { RecordingSummaryService } from '../src/technician/recording-summary.service';
import { JobberAddressSearchService } from '../src/integrations/jobber/jobber-address-search.service';
import { CacheInvalidationService } from '../src/cache/cache-invalidation.service';
import { JobberTaskService } from '../src/integrations/jobber/jobber-task.service';
import { CacheModule } from '../src/cache/cache.module';
import { RedisCacheConnection } from '../src/cache/redis-cache.connection';
import { PrismaService } from '../src/common/prisma.service';
import { DatabaseModule } from '../src/database/database.module';
import { GatewayModule } from '../src/gateway/gateway.module';
import { ApiRateLimitGuard } from '../src/gateway/rate-limit.guard';
import { JobberModule } from '../src/integrations/jobber/jobber.module';
import { InspectionVideoService } from '../src/media/inspection-video.service';
import { MediaModule } from '../src/media/media.module';
import { GroupTemplateChangesService } from '../src/planning/group-template-changes.service';
import { LeaseInspectionService } from '../src/planning/lease-inspections.service';
import { MapboxDirectionsClient } from '../src/routing/mapbox-directions.client';
import { MapboxMonthlyUsage } from '../src/routing/mapbox-monthly-usage';
import { PlanningModule } from '../src/planning/planning.module';
import { CameraLiveService } from '../src/integrations/plix/camera-live.service';
import { PlixModule } from '../src/integrations/plix/plix.module';
import { PlixScheduler } from '../src/integrations/plix/plix.scheduler';
import { TbpPublishService } from '../src/planning/tbp-publish.service';
import { TbpStopEditService } from '../src/planning/tbp-stop-edit.service';
import { TechnicianEventsGateway } from '../src/realtime/technician-events.gateway';
import { JobberSyncWorker } from '../src/workers/jobber-sync/jobber-sync.worker';
import { AuthModule } from '../src/auth/auth.module';
import { PortalSessionService } from '../src/auth/portal/portal-session.service';
import { SessionService } from '../src/auth/session.service';

/**
 * Sign in with TR Staff Portal (2026-11-12). SessionService takes the portal
 * as an optional dependency, so a module that failed to provide it would boot
 * and quietly refuse every portal session's renewal.
 */
describe('the auth module', () => {
  it('gives the session service its portal sessions', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const sessions = moduleRef.get(SessionService) as unknown as { portal?: unknown };
    expect(sessions.portal).toBeInstanceOf(PortalSessionService);
  });
});

/**
 * The wiring, which no other test here touches.
 *
 * Every other suite builds a service with `new`, handing it whatever it needs.
 * That proves the code and says nothing about the module graph -- so on
 * 2026-09-20 a service that injected `AiProviderSettingsService` without
 * `AdminModule` exporting it passed the whole suite, and then the backend threw
 * at boot. Three releases deployed, failed their health check and were rolled
 * back before anybody looked at the container rather than at CI.
 *
 * Compiling the module is what catches it: Nest resolves every provider here,
 * and an unreachable one fails this test instead of production.
 */
describe('the planning module', () => {
  it('resolves every dependency its services ask for', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PlanningModule] })
      // The only thing that would reach outside the process on construction.
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();

    expect(moduleRef.get(TbpStopEditService)).toBeInstanceOf(TbpStopEditService);
    expect(moduleRef.get(TbpPublishService)).toBeInstanceOf(TbpPublishService);
    // A lease call-off tells the technician whose job it was (2026-10-07).
    const lease = moduleRef.get(LeaseInspectionService) as unknown as { technicianEvents?: unknown };
    expect(lease.technicianEvents).toBeInstanceOf(TechnicianEventsGateway);
    // Who left the package and who joined, timed on the road (2026-10-15).
    const changes = moduleRef.get(GroupTemplateChangesService) as unknown as { mapbox?: unknown };
    expect(changes.mapbox).toBeInstanceOf(MapboxDirectionsClient);
    // And the month's cap behind it (2026-12-18).
    expect((changes.mapbox as { month?: unknown }).month).toBeInstanceOf(MapboxMonthlyUsage);
  });
});

/**
 * The media module's frame capture, which files a still from a recording as a
 * photograph ("Add photo", and accepting the AI's suggested frame).
 *
 * It asks for the photo storage as an optional dependency, so a module graph
 * that cannot reach it does not fail at boot -- it hands the service nothing,
 * and on 2026-10-03 every capture in production answered "Photo storage is not
 * configured" with storage configured all along. Optional dependencies are the
 * ones only this kind of test can see.
 */
describe('the media module', () => {
  it('gives frame capture the photo storage', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [MediaModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const service = moduleRef.get(InspectionVideoService);

    // Storage is checked before permission: a caller without the permission is
    // refused for that, not told storage is missing.
    await expect(
      service.captureSnapshot(
        { id: 'user-1', organizationId: 'org-1', permissions: [] } as never,
        'video-1',
        { atMs: 1000 },
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

/**
 * The Jobber sync, which removes an inspection whose visit Jobber deleted and
 * tells its technician (2026-10-07). The gateway and the console's cache
 * refresh are optional dependencies, so only this kind of test sees one go
 * missing -- and a missing gateway would remove jobs from the console without
 * a word to the phone that is driving to them.
 */
describe('the Jobber module', () => {
  it('gives the sync the technician events and the cache refresh', async () => {
    // The global modules the app provides it with; the database is faked below.
    const moduleRef = await Test.createTestingModule({ imports: [DatabaseModule, CacheModule, JobberModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const worker = moduleRef.get(JobberSyncWorker) as unknown as {
      technicianEvents?: unknown;
      cacheInvalidation?: unknown;
      tasks?: unknown;
    };

    expect(worker.technicianEvents).toBeInstanceOf(TechnicianEventsGateway);
    expect(worker.cacheInvalidation).toBeInstanceOf(CacheInvalidationService);
    // Without it the sync runs as before and Jobber's tasks are never read (2026-12-08).
    expect(worker.tasks).toBeInstanceOf(JobberTaskService);
  });
});

/**
 * Report links, which issue and serve the move-in / move-out comparison too
 * (2026-10-06). The comparison services are optional dependencies of the share
 * service, so only this kind of test sees one go missing.
 */
describe('the admin module', () => {
  it('gives report links the comparison services', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AdminModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const service = moduleRef.get(ReportShareService) as unknown as {
      comparisonReport?: unknown;
      comparisons?: unknown;
    };

    expect(service.comparisonReport).toBeInstanceOf(ComparisonReportService);
    expect(service.comparisons).toBeInstanceOf(ComparisonService);
  });
});

/**
 * The checklist filled from the narration (2026-10-07). Optional in both the
 * console's controller and the pipeline, so a graph that cannot reach it would
 * boot fine and answer "not available" -- or never fill anything on review.
 */
describe('the narration pre-fill', () => {
  it('reaches the console and the pipeline', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AdminModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const controller = moduleRef.get(AdminController) as unknown as {
      checklistPrefill?: unknown;
      recordingSummary?: unknown;
      jobberAddressSearch?: unknown;
    };
    const pipeline = moduleRef.get(MediaProcessingService) as unknown as {
      checklistPrefill?: unknown;
      recordingSummary?: unknown;
    };

    expect(controller.checklistPrefill).toBeInstanceOf(ChecklistPrefillService);
    expect(pipeline.checklistPrefill).toBeInstanceOf(ChecklistPrefillService);
    // And the report's summary of each room's recordings (2026-10-07).
    expect(controller.recordingSummary).toBeInstanceOf(RecordingSummaryService);
    // "Search client or address" asking Jobber for an address its copy lacks (2026-12-28): unwired, it is the copy alone.
    expect(controller.jobberAddressSearch).toBeInstanceOf(JobberAddressSearchService);
    expect(pipeline.recordingSummary).toBeInstanceOf(RecordingSummaryService);
    // And the comparison's AI room pairing (2026-10-08), in both modules that
    // provide the comparison: optional, so only this test sees it go missing.
    const comparisons = moduleRef.get(ComparisonService) as unknown as { aiSettings?: unknown };
    expect(comparisons.aiSettings).toBeInstanceOf(AiProviderSettingsService);
    const pipelineComparison = (pipeline as unknown as { comparison?: { aiSettings?: unknown } }).comparison;
    expect(pipelineComparison?.aiSettings).toBeInstanceOf(AiProviderSettingsService);
  });
});

/** The body cameras (2026-12-30): their minute reads the cameras and stops views nobody closed. */
describe('the Plix module', () => {
  it('gives its scheduler both of the things it does each minute', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PlixModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const scheduler = moduleRef.get(PlixScheduler) as unknown as { live?: unknown; reader?: unknown };
    expect(scheduler.live).toBe(moduleRef.get(CameraLiveService));
    expect(scheduler.reader).toBeDefined();
  });
});

/**
 * The API-key rate limit (found 2026-11-12). The guard takes Redis as an
 * optional dependency, and CacheModule did not export it, so every replica
 * counted on its own and a deployment of N containers allowed N times each
 * client's limit -- with nothing failing to say so.
 */
describe('the API gateway', () => {
  it('counts each client’s requests in Redis, shared by every replica', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [CacheModule, GatewayModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const guard = moduleRef.get(ApiRateLimitGuard) as unknown as { redis?: unknown };
    expect(guard.redis).toBeInstanceOf(RedisCacheConnection);
  });
});
