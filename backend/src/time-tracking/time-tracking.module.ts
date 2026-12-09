import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module';
import { JobberModule } from '../integrations/jobber/jobber.module';
import { OpenStreetMapPlacesClient } from './openstreetmap-places.client';
import { StopNamingService } from './stop-naming.service';
import { TimeTrackingController } from './time-tracking.controller';
import { TimeTrackingScheduler } from './time-tracking.scheduler';
import { TimeTrackingService } from './time-tracking.service';

/**
 * Automatic time tracking, read from the technician trail.
 *
 * Deliberately its own module rather than a corner of `technician` or `admin`:
 * it is read by the office, written from a technician's movements, and destined
 * for invoicing, so it belongs to none of them.
 */
@Module({
  // Jobber's stored visits, as places on a technician's day (2026-12-10).
  imports: [DatabaseModule, JobberModule],
  controllers: [TimeTrackingController],
  providers: [TimeTrackingService, TimeTrackingScheduler, StopNamingService, OpenStreetMapPlacesClient],
  exports: [TimeTrackingService],
})
export class TimeTrackingModule {}
