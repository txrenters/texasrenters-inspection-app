import { Module } from '@nestjs/common';

import { ApiAuthGuard, RolesGuard } from '../common/auth';
import { AreaChecklistAiService } from '../admin/area-checklist-ai.service';
import { AiGuidanceService } from '../admin/ai-guidance.service';
import { AiProviderSettingsService } from '../admin/ai-provider-settings.service';
import { ChargeService } from '../admin/charge.service';
import { ComparisonService } from '../admin/comparison.service';
import { FloorPlanStorageService } from '../admin/floor-plan-storage.service';
import { RealtimeModule } from '../realtime/realtime.module';
import { RoutingModule } from '../routing/routing.module';
import { TimeTrackingModule } from '../time-tracking/time-tracking.module';
import { InspectionMediaStorageService } from './inspection-media-storage.service';
import { TechnicianTasksController } from './technician-tasks.controller';
import { TechnicianTasksService } from './technician-tasks.service';
import { TechnicianVisitNotesController } from './technician-visit-notes.controller';
import { OfficeJobNotesService } from './office-job-notes.service';
import { OtherMaterialsService } from './other-materials.service';
import { VisitNotesService } from './visit-notes.service';
import { ChecklistAnswersService } from '../admin/checklist-answers.service';
import { ChecklistPrefillService } from './checklist-prefill.service';
import { RecordingSummaryService } from './recording-summary.service';
import { MediaProcessingService } from './media-processing.service';
import { VisualReviewService } from './visual-review.service';
import { CloudflareStreamService } from '../media/cloudflare-stream.service';
import { StockCountsService } from '../admin/stock-counts.service';
import { StockSlipsService } from '../admin/stock-slips.service';
import { TruckStockService } from '../admin/truck-stock.service';
import { TechnicianCountsController } from './technician-counts.controller';
import { TechnicianCountsService } from './technician-counts.service';
import { TechnicianStockController } from './technician-stock.controller';
import { TechnicianStockService } from './technician-stock.service';
import { TechnicianController } from './technician.controller';
import { LocationRetentionScheduler } from './location-retention.scheduler';
import { PropertyGeocodingService } from '../admin/property-geocoding.service';
import { TechnicianHomeService } from './technician-home.service';
import { TechnicianLocationService } from './technician-location.service';
import { TechnicianService } from './technician.service';
import { TrackingStatusStore } from './tracking-status.store';

@Module({
  // TimeTracking so a submitted job's hours are read from the trail without
  // anybody asking. It imports only the database, so there is no cycle.
  imports: [RealtimeModule, RoutingModule, TimeTrackingModule],
  controllers: [TechnicianController, TechnicianStockController, TechnicianCountsController, TechnicianTasksController, TechnicianVisitNotesController],
  providers: [
    TechnicianService,
    // The Schedule's tasks on the phone of whoever they are for (2026-12-08).
    TechnicianTasksService,
    // A work order's notes, photographs and checklists while its visit runs (2026-12-28). The checklist
    // answers need only Prisma: provided here, as the admin module imports this one.
    VisitNotesService,
    OtherMaterialsService,
    OfficeJobNotesService,
    ChecklistAnswersService,
    TechnicianLocationService,
    TrackingStatusStore,
    TechnicianHomeService,
    // Its only dependency is Prisma. Provided here rather than importing the
    // whole admin module into the technician one for a single geocoder.
    PropertyGeocodingService,
    LocationRetentionScheduler,
    FloorPlanStorageService,
    InspectionMediaStorageService,
    MediaProcessingService,
    // The AI's look at a recording's frames, after the narration's analysis.
    VisualReviewService,
    // The condition checklist filled from the narration where nobody ticked it.
    ChecklistPrefillService,
    // Each room's recordings summarized for the report.
    RecordingSummaryService,
    // Lets the pipeline ask Cloudflare for a media URL when a recording lives
    // there rather than in the bucket.
    CloudflareStreamService,
    AiProviderSettingsService,
    // The office's house rules and its recent decisions, which both the
    // narration's analysis and the look at the video are given. Prisma only.
    AiGuidanceService,
    // Stateless and dependency-free, so it is provided here rather than
    // imported from AdminModule — which imports MediaModule, which imports this
    // one. A second instance costs nothing and avoids the cycle.
    AreaChecklistAiService,
    ComparisonService,
    ChargeService,
    // A job's materials on the phone. The office's own posting, which needs only Prisma: provided here, as the
    // admin module imports this one. A posting can fill a truck's ask (2026-11-24), so the asks come with it.
    StockSlipsService,
    TruckStockService,
    TechnicianStockService,
    StockCountsService,
    TechnicianCountsService,
    ApiAuthGuard,
    RolesGuard,
  ],
  // Exported so the Cloudflare Stream webhook can start the pipeline. A video
  // uploaded straight to Stream never passes through this module's controller,
  // so without this nothing queued transcription or analysis for it.
  // `TechnicianLocationService` too, so the console's map can read the same
  // positions the handsets write without a second copy of the query.
  //
  // `InspectionMediaStorageService` for the media module's frame capture, which
  // files a still from a recording as a photograph. It injected the service as
  // optional and nothing exported it, so Nest passed undefined and every "Add
  // photo" and accepted frame suggestion answered "Photo storage is not
  // configured" (2026-10-03) -- with storage configured all along.
  //
  // `ChecklistPrefillService` for the console's "Fill from narration".
  exports: [
    MediaProcessingService,
    TechnicianLocationService,
    InspectionMediaStorageService,
    ChecklistPrefillService,
    RecordingSummaryService,
    // For the console's read of a visit's notes and photographs.
    VisitNotesService,
    OtherMaterialsService,
  ],
})
export class TechnicianModule {}
