/* DTO classes are runtime imports required by Nest metadata. */
import { Body, Controller, Delete, Inject, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MOST_ROUTE_ORDERS } from '@texasrenters/shared';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsUUID, Matches, ValidateNested } from 'class-validator';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { RouteOrderService } from './route-order.service';

export class RouteOrderDto {
  @IsUUID() technicianId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
}

/** One person's day to put in order, with the visit to keep first and the one to keep last when the office holds them. */
export class RouteOrderOptimizeDto extends RouteOrderDto {
  @IsOptional() @IsUUID() keepFirstId?: string;
  @IsOptional() @IsUUID() keepLastId?: string;
}

/** The days of the people ticked in the Schedule's "Optimize anytime appointments" window. */
export class RouteOrderManyDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MOST_ROUTE_ORDERS)
  @ValidateNested({ each: true })
  @Type(() => RouteOrderOptimizeDto)
  routes!: RouteOrderOptimizeDto[];
}

/** A technician's Anytime cards of a day, in the order the office dragged them into: visits and tasks of this app. */
export class RouteOrderByHandDto extends RouteOrderDto {
  @IsArray() @ArrayMaxSize(200) @IsUUID(undefined, { each: true }) ids!: string[];
}

/**
 * "Optimize route" on the Schedule: a technician's Anytime visits of a day put
 * in the shortest order, and that order taken off again. For whoever may give
 * work to a person, since it changes the order somebody drives their day in.
 * No map provider is asked by either.
 */
@ApiTags('Administrator application')
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/schedule/route-order')
export class RouteOrderController {
  constructor(@Inject(RouteOrderService) private readonly routes: RouteOrderService) {}

  @Post('optimize')
  @RequirePermissions('inspections:assign')
  optimize(@Req() request: AuthenticatedRequest, @Body() body: RouteOrderOptimizeDto) {
    return this.routes.optimize(request.user, body);
  }

  @Post('optimize-many')
  @RequirePermissions('inspections:assign')
  optimizeMany(@Req() request: AuthenticatedRequest, @Body() body: RouteOrderManyDto) {
    return this.routes.optimizeMany(request.user, body.routes);
  }

  @Post('by-hand')
  @RequirePermissions('inspections:assign')
  setByHand(@Req() request: AuthenticatedRequest, @Body() body: RouteOrderByHandDto) {
    return this.routes.setByHand(request.user, body);
  }

  @Delete()
  @RequirePermissions('inspections:assign')
  clear(@Req() request: AuthenticatedRequest, @Query() query: RouteOrderDto) {
    return this.routes.clear(request.user, query);
  }
}
