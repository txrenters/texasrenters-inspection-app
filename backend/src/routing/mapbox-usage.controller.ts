import { Body, Controller, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
  MAPBOX_MAX_SPEND,
  MAPBOX_METRICS,
  type MapboxMetric,
  type MapboxSpendAnswer,
  type MapboxSpendRequest,
} from '@texasrenters/shared';
import { IsIn, IsInt, Max, Min } from 'class-validator';

import { ApiAuthGuard, PermissionsGuard, RequireAnyPermission } from '../common/auth';
import { MapboxMonthlyUsage } from './mapbox-monthly-usage';

export class SpendMapboxDto implements MapboxSpendRequest {
  @ApiProperty({ enum: MAPBOX_METRICS })
  @IsIn(MAPBOX_METRICS)
  metric!: MapboxMetric;

  /** Capped at one full matrix, so a single request cannot empty the month. */
  @ApiProperty({ minimum: 1, maximum: MAPBOX_MAX_SPEND })
  @IsInt()
  @Min(1)
  @Max(MAPBOX_MAX_SPEND)
  amount!: number;
}

/**
 * The console asks Mapbox from the browser -- its maps, the Group maker's road
 * routes and its drive times -- so those calls never pass through here to be
 * counted. It asks for them first instead. Open to anybody who may open a page
 * with a map on it: the technician map, the Schedule, planning, properties.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@RequireAnyPermission('technicians:locate', 'inspections:read', 'planning:read', 'properties:read')
@Controller('admin/mapbox-usage')
export class MapboxUsageController {
  constructor(@Inject(MapboxMonthlyUsage) private readonly usage: MapboxMonthlyUsage) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Take part of the month’s Mapbox allowance before a browser asks Mapbox',
  })
  async spend(@Body() body: SpendMapboxDto): Promise<MapboxSpendAnswer> {
    return { allowed: await this.usage.spend(body.metric, body.amount) };
  }
}
