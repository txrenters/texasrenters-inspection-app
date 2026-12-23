import { Module } from '@nestjs/common';

import { AdminModule } from '../admin/admin.module';
import { DatabaseModule } from '../database/database.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { RoutingModule } from '../routing/routing.module';
import { GroupTemplateChangesController } from './group-template-changes.controller';
import { GroupTemplateChangesService } from './group-template-changes.service';
import { QuarterCoverageController } from './quarter-coverage.controller';
import { QuarterCoverageService } from './quarter-coverage.service';
import { QuarterPackageChangesService } from './quarter-package-changes.service';
import { GroupTemplateController } from './group-template.controller';
import { GroupTemplateGateway } from './group-template.gateway';
import { GroupTemplateService } from './group-template.service';
import { LeaseInspectionsController } from './lease-inspections.controller';
import { LeaseInspectionScheduler } from './lease-inspections.scheduler';
import { LateMoveOutService } from './late-move-outs.service';
import { LeaseInspectionService } from './lease-inspections.service';
import { TbpPlanScheduler } from './tbp-plan.scheduler';
import { PlanBuildGuard } from './plan-build-guard';
import { PlanDayMoveService } from './plan-day-move.service';
import { PlanDayRouteController } from './plan-day-route.controller';
import { PlanPublishCheckController } from './plan-publish-check.controller';
import { PlanPublishCheckService } from './plan-publish-check.service';
import { PlanStartController } from './plan-start.controller';
import { PlanStartService } from './plan-start.service';
import { PlanningController } from './planning.controller';
import { PlanUnscheduleController } from './plan-unschedule.controller';
import { PropertyServiceStatusController } from './property-service-status.controller';
import { PropertyServiceStatusService } from './property-service-status.service';
import { QuarterPlannerService } from './quarter-planner.service';
import { TbpGroupFileController } from './tbp-group-file.controller';
import { TbpPlanService } from './tbp-plan.service';
import { TbpPublishService } from './tbp-publish.service';
import { TbpStopEditService } from './tbp-stop-edit.service';
import { TbpUnscheduleService } from './tbp-unschedule.service';

@Module({
  // Realtime: a lease call-off tells the technician whose job it was (2026-10-07).
  imports: [DatabaseModule, RoutingModule, AdminModule, RealtimeModule],
  controllers: [
    PlanningController,
    TbpGroupFileController,
    GroupTemplateController,
    LeaseInspectionsController,
    PlanDayRouteController,
    // The office's switches on a property: they run the lease schedule (2026-10-08).
    PropertyServiceStatusController,
    // Who left the package and who joined, under a template (2026-10-15).
    GroupTemplateChangesController,
    // A published quarter's visits taken off their days, to be grouped again (2026-10-15).
    PlanUnscheduleController,
    // The day a quarter starts on, moved with its days as they are (2026-12-19).
    PlanStartController,
    // Who joined and left the package since a quarter was built, before it is published (2026-12-23).
    PlanPublishCheckController,
    // Where every property in the package stands for the quarter (2026-11-20).
    QuarterCoverageController,
  ],
  providers: [
    TbpPlanService,
    QuarterPlannerService,
    TbpPublishService,
    TbpPlanScheduler,
    TbpStopEditService,
    PlanBuildGuard,
    LeaseInspectionService,
    LeaseInspectionScheduler,
    GroupTemplateService,
    GroupTemplateGateway,
    LateMoveOutService,
    PlanDayMoveService,
    PropertyServiceStatusService,
    GroupTemplateChangesService,
    QuarterPackageChangesService,
    QuarterCoverageService,
    TbpUnscheduleService,
    PlanStartService,
    PlanPublishCheckService,
  ],
  exports: [TbpPlanService, QuarterPlannerService, TbpPublishService, TbpPlanScheduler],
})
export class PlanningModule {}
