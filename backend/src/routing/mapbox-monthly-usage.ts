import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MapboxMetric } from '@texasrenters/shared';

import { ceilingFrom } from '../common/daily-allowance';
import { PrismaService } from '../common/prisma.service';

/**
 * The most of each thing Mapbox bills that one calendar month may use.
 *
 * The office asked that Mapbox never cost more than $20 a month (2026-12-18).
 * Mapbox has no spending cap -- its usage notifications "never pause your
 * service" -- so the stop has to be here. Each ceiling is nine tenths of what
 * Mapbox gives free every month (100,000 matrix elements, 100,000 directions
 * requests, 50,000 map loads), so a month that reaches all three still bills
 * nothing. The tenth left over, and the $20 past it, are for what this cannot
 * count: a map opened just as the month ran out, a developer's own machine.
 *
 * `MAPBOX_MONTHLY_MATRIX_ELEMENTS`, `MAPBOX_MONTHLY_DIRECTIONS_REQUESTS` and
 * `MAPBOX_MONTHLY_MAP_LOADS` override them. Past the free amount every 1,000
 * costs $2 of matrix or directions, or $5 of map loads.
 */
export const MONTHLY_CEILINGS: Record<MapboxMetric, number> = {
  matrix: 90_000,
  directions: 90_000,
  'map-loads': 45_000,
};

const SETTINGS: Record<MapboxMetric, string> = {
  matrix: 'MAPBOX_MONTHLY_MATRIX_ELEMENTS',
  directions: 'MAPBOX_MONTHLY_DIRECTIONS_REQUESTS',
  'map-loads': 'MAPBOX_MONTHLY_MAP_LOADS',
};

/** `2026-12`: the UTC month, which is the one Mapbox's own usage page counts in. */
export const usageMonth = (at: Date) => at.toISOString().slice(0, 7);

/**
 * The month's meter, kept in the database.
 *
 * `DailyAllowance` bounds a runaway in one day and starts again with every
 * release; thirty full days of it would still have billed some $1,500. This is
 * the count that survives a restart and that the console's own calls, made
 * straight from the browser, are added to as well.
 */
@Injectable()
export class MapboxMonthlyUsage {
  private readonly logger = new Logger(MapboxMonthlyUsage.name);
  /** The month each metric was last turned away in, which is all `paused` needs to know. */
  private readonly refusedIn = new Map<MapboxMetric, string>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Takes `amount` from the month, or nothing when it does not fit.
   *
   * One statement, so two requests at once cannot both take the last of it.
   * A count that cannot be read or written is a refusal: the caller draws a
   * straight line, and an uncounted call is the thing this exists to stop.
   */
  async spend(metric: MapboxMetric, amount: number): Promise<boolean> {
    const month = usageMonth(new Date());
    const ceiling = ceilingFrom(SETTINGS[metric], MONTHLY_CEILINGS[metric]);
    let taken: unknown[];
    try {
      taken = await this.prisma.$queryRaw<{ used: number }[]>`
        INSERT INTO "MapboxMonthlyUsage" AS usage ("month", "metric", "used")
        SELECT ${month}::text, ${metric}::text, ${amount}::int WHERE ${amount}::int <= ${ceiling}::int
        ON CONFLICT ("month", "metric") DO UPDATE
          SET "used" = usage."used" + EXCLUDED."used", "updatedAt" = CURRENT_TIMESTAMP
          WHERE usage."used" + EXCLUDED."used" <= ${ceiling}::int
        RETURNING usage."used"`;
    } catch (error) {
      this.logger.error({
        event: 'mapbox_monthly_usage_unavailable',
        metric,
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
    if (taken.length) return true;
    // Once a month for each metric, which is the one worth a log line.
    if (this.refusedIn.get(metric) !== month)
      this.logger.warn({
        event: 'monthly_allowance_reached',
        allowance: `mapbox-${metric}`,
        month,
        ceiling,
      });
    this.refusedIn.set(metric, month);
    return false;
  }

  /**
   * Whether this month has already turned the metric away.
   *
   * What a caller asks before going to Google instead: a month's cap on Mapbox
   * that moved the same calls to a provider that also bills would only move
   * the bill.
   */
  paused(metric: MapboxMetric): boolean {
    return this.refusedIn.get(metric) === usageMonth(new Date());
  }
}
