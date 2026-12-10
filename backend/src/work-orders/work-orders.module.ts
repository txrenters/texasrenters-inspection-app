import { Module } from '@nestjs/common';

import { AdminModule } from '../admin/admin.module';
import { AiProviderSettingsService } from '../admin/ai-provider-settings.service';
import { ApiAuthGuard, PermissionsGuard } from '../common/auth';
import { TechnicianScopeSheetService } from './technician-scope-sheet';
import { WorkOrderCrewService } from './work-order-crew';
import { WorkOrderDoneReaderService } from './work-order-done-reader';
import { WorkOrderIntakeService } from './work-order-intake.service';
import { WorkOrderMatchingController } from './work-order-matching.controller';
import { WorkOrderSuggestionAssignService } from './work-order-suggestion-assign.service';
import { WorkOrderSuggestionsService } from './work-order-suggestions.service';
import { WorkOrderTriageService } from './work-order-triage.service';

/**
 * Work orders handed over by the maintenance app. The hand-off route lives on
 * the gateway controller, where every third-party route is; this module
 * provides what files them, and what matches each to the technician who fits.
 */
@Module({
  imports: [AdminModule],
  controllers: [WorkOrderMatchingController],
  providers: [
    WorkOrderIntakeService,
    WorkOrderTriageService,
    WorkOrderDoneReaderService,
    WorkOrderSuggestionsService,
    WorkOrderSuggestionAssignService,
    TechnicianScopeSheetService,
    WorkOrderCrewService,
    AiProviderSettingsService,
    ApiAuthGuard,
    PermissionsGuard,
  ],
  exports: [WorkOrderIntakeService],
})
export class WorkOrdersModule {}
