import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module';
import { StreetDataService } from './street-data.service';

/** The streets of the counties the office works in, for the Address box (2026-12-29). Needs only the database. */
@Module({ imports: [DatabaseModule], providers: [StreetDataService], exports: [StreetDataService] })
export class StreetDataModule {}
