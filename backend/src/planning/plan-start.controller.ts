/* DTO classes and guards are runtime imports required by Nest metadata. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { type Quarter, quarterLabel } from '@texasrenters/shared';

import {
  ApiAuthGuard,
  PermissionsGuard,
  RequirePermissions,
  type AuthenticatedRequest,
} from '../common/auth';
import { ApplicationError } from '../common/errors';
import { holdRequestOpen } from '../common/long-request';
import { PrismaService } from '../common/prisma.service';
import { PlanBuildGuard } from './plan-build-guard';
import { PlanStartService } from './plan-start.service';
import { PLANNING_TAG } from './planning.controller';
import { PlanStartDto, PlanStartPreviewQueryDto } from './planning.dto';

/**
 * The day a quarter's plan starts on (the office, 2026-12-19). See `PlanStartService`.
 *
 * Its own controller, as unscheduling's is, so `PlanningController`'s
 * constructor -- built positionally in its specs -- stays as it is. It moves
 * only what is not booked yet, so it takes the planner's grant and no other,
 * and runs under the build guard: a build lays out the very days this moves.
 */
@ApiTags(PLANNING_TAG)
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/planning')
export class PlanStartController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PlanBuildGuard) private readonly builds: PlanBuildGuard,
    @Inject(PlanStartService) private readonly starts: PlanStartService,
  ) {}

  /** What starting on a day would do, changing nothing. */
  @Get('quarters/:planId/start')
  @RequirePermissions('planning:publish')
  preview(
    @Req() request: AuthenticatedRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Query() query: PlanStartPreviewQueryDto,
  ) {
    return this.starts.preview(request.user.organizationId, planId, {
      startsOn: query.startsOn,
      useMondays: query.useMondays,
    });
  }

  /** Starts it there: the days not booked yet go one after another from it, each with the visits it has. */
  @Post('quarters/:planId/start')
  @RequirePermissions('planning:publish')
  @HttpCode(200)
  async move(
    @Req() request: AuthenticatedRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() body: PlanStartDto,
  ) {
    const { organizationId } = request.user;
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { quarterYear: true, quarterNumber: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');
    holdRequestOpen(request);
    return this.builds.run(
      organizationId,
      quarterLabel({ year: plan.quarterYear, quarter: plan.quarterNumber as Quarter['quarter'] }),
      () =>
        this.starts.move(request.user, planId, {
          startsOn: body.startsOn,
          useMondays: body.useMondays,
        }),
    );
  }
}
