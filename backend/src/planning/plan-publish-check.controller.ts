import { Controller, Get, Inject, Param, ParseUUIDPipe, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { ApiAuthGuard, PermissionsGuard, RequirePermissions, type AuthenticatedRequest } from '../common/auth';
import { PlanPublishCheckService } from './plan-publish-check.service';
import { PLANNING_TAG } from './planning.controller';

/**
 * Whether a plan still matches the benefit package, asked by the Publish window
 * (the office, 2026-12-23). With the publisher's own grant: only somebody who
 * can publish the quarter has the window.
 */
@ApiTags(PLANNING_TAG)
@ApiBearerAuth()
@UseGuards(ApiAuthGuard, PermissionsGuard)
@Controller('admin/planning')
export class PlanPublishCheckController {
  constructor(@Inject(PlanPublishCheckService) private readonly checks: PlanPublishCheckService) {}

  @Get('quarters/:planId/publish-check')
  @RequirePermissions('planning:publish')
  get(@Req() request: AuthenticatedRequest, @Param('planId', ParseUUIDPipe) planId: string) {
    return this.checks.check(request.user.organizationId, planId);
  }
}
