import { Module } from '@nestjs/common';

import { ApiAuthGuard, PermissionsGuard } from '../common/auth';
import { PurchasingFileStorageService } from '../common/purchasing-file-storage.service';
import { DatabaseModule } from '../database/database.module';
import { JobCostsController } from './job-costs.controller';
import { JobCostsService } from './job-costs.service';
import { JobPageNotesController } from './job-page-notes.controller';
import { JobPageNotesService } from './job-page-notes.service';

/**
 * Time and expenses entered on a Jobber job's page in this app (2026-12-10).
 * Its own module: it is neither the Jobber integration -- nothing here calls
 * Jobber -- nor the Timesheet, which is GPS-tracked time. Receipts are kept in
 * the same private bucket as the purchasing files. The notes left on the same
 * page (2026-12-28) are here too: kept the same way, with their files.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [JobCostsController, JobPageNotesController],
  providers: [JobCostsService, JobPageNotesService, PurchasingFileStorageService, ApiAuthGuard, PermissionsGuard],
})
export class JobCostsModule {}
