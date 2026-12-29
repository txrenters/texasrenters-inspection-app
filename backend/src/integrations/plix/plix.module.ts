import { Module } from '@nestjs/common';

import { DatabaseModule } from '../../database/database.module';
import { CameraLiveService } from './camera-live.service';
import { CameraRecordingsService } from './camera-recordings.service';
import { CamerasController } from './cameras.controller';
import { CamerasService } from './cameras.service';
import { PlixReaderService } from './plix-reader.service';
import { PlixClient } from './plix.client';
import { PlixScheduler } from './plix.scheduler';

/** The office's Plix body cameras (2026-12-30): docs/integrations/PLIX.md. */
@Module({
  imports: [DatabaseModule],
  controllers: [CamerasController],
  providers: [PlixClient, PlixReaderService, PlixScheduler, CamerasService, CameraLiveService, CameraRecordingsService],
})
export class PlixModule {}
