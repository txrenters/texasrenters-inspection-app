import { Module } from '@nestjs/common';

import { ApiAuthGuard, PermissionsGuard } from '../common/auth';
import { PurchasingFileStorageService } from '../common/purchasing-file-storage.service';
import { DatabaseModule } from '../database/database.module';
import { JobCostsController } from './job-costs.controller';
import { JobCostsService } from './job-costs.service';

/**
 * Time and expenses entered on a Jobber job's page in this app (2026-12-10).
 * Its own module: it is neither the Jobber integration -- nothing here calls
 * Jobber -- nor the Timesheet, which is GPS-tracked time. Receipts are kept in
 * the same private bucket as the purchasing files.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [JobCostsController],
  providers: [JobCostsService, PurchasingFileStorageService, ApiAuthGuard, PermissionsGuard],
})
export class JobCostsModule {}
