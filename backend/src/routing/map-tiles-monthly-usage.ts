import { Inject, Injectable, Logger } from '@nestjs/common';

import { ceilingFrom } from '../common/daily-allowance';
import { PrismaService } from '../common/prisma.service';
import { usageMonth } from './mapbox-monthly-usage';

/**
 * The most Google map tiles one calendar month may fetch.
 *
 * The office asked that the Home map on the phone cost nothing (2026-12-21:
 * "make sure no cost"). Google gives 100,000 2D tile requests free each month
 * and bills $0.60 for every 1,000 past them, with no spending cap of its own
 * unless somebody sets a quota in the Cloud console. So the stop is here, at
 * nine tenths of what is free, as Mapbox's is: the tenth left over is for what
 * this cannot count, a developer's own machine on the same key.
 * `GOOGLE_MONTHLY_MAP_TILES` overrides it.
 */
export const MONTHLY_MAP_TILES = 90_000;

/** The meter's row. The table is Mapbox's by name and any provider's by shape: a month, a metric, a count. */
const METRIC = 'google-map-tiles';

/**
 * The month's meter for tiles, kept in the database, so a restart does not
 * start it again: `DailyAllowance` alone would allow thirty full days.
 */
@Injectable()
export class MapTilesMonthlyUsage {
  private readonly logger = new Logger(MapTilesMonthlyUsage.name);
  /** The month last turned away in, so the log says so once. */
  private refusedIn = '';

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Takes one tile from the month, or nothing when the month is spent.
   *
   * One statement, so two tiles at once cannot both take the last. A count
   * that cannot be read or written is a refusal: an uncounted tile is the
   * thing this exists to stop, and the map draws its pin without imagery.
   */
  async spend(amount = 1): Promise<boolean> {
    const month = usageMonth(new Date());
    const ceiling = ceilingFrom('GOOGLE_MONTHLY_MAP_TILES', MONTHLY_MAP_TILES);
    let taken: unknown[];
    try {
      taken = await this.prisma.$queryRaw<{ used: number }[]>`
        INSERT INTO "MapboxMonthlyUsage" AS usage ("month", "metric", "used")
        SELECT ${month}::text, ${METRIC}::text, ${amount}::int WHERE ${amount}::int <= ${ceiling}::int
        ON CONFLICT ("month", "metric") DO UPDATE
          SET "used" = usage."used" + EXCLUDED."used", "updatedAt" = CURRENT_TIMESTAMP
          WHERE usage."used" + EXCLUDED."used" <= ${ceiling}::int
        RETURNING usage."used"`;
    } catch (error) {
      this.logger.error({
        event: 'map_tiles_monthly_usage_unavailable',
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
    if (taken.length) return true;
    if (this.refusedIn !== month)
      this.logger.warn({ event: 'monthly_allowance_reached', allowance: METRIC, month, ceiling });
    this.refusedIn = month;
    return false;
  }
}
