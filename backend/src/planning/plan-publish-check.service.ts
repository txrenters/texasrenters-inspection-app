import { Inject, Injectable } from '@nestjs/common';
import { TbpStopStatus } from '@prisma/client';
import type { PlanPublishCheck } from '@texasrenters/shared';

import { packageMembership } from '../common/benefit-package';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { QuarterCoverageService } from './quarter-coverage.service';
import { hasLeftPackage, PUBLISHABLE } from './tbp-publish.service';

/**
 * What the Publish window says about a plan the package has changed under (the
 * office, 2026-12-23). See `PlanPublishCheck`.
 *
 * Who joined is the Coverage tab's own reading, and who left is asked with the
 * rule publishing books by (`hasLeftPackage`, over `PUBLISHABLE`), so the
 * window never promises what publishing does not do.
 *
 * Read only, from the database alone: no map, routing or Jobber call, however
 * often the window is opened.
 */
@Injectable()
export class PlanPublishCheckService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(QuarterCoverageService) private readonly coverage: QuarterCoverageService,
  ) {}

  async check(organizationId: string, planId: string): Promise<PlanPublishCheck> {
    const plan = await this.prisma.tbpQuarterPlan.findFirst({
      where: { id: planId, organizationId },
      select: { id: true, generatedAt: true },
    });
    if (!plan) throw new ApplicationError(404, 'PLAN_NOT_FOUND', 'This plan does not exist.');

    const [coverage, stops] = await Promise.all([
      this.coverage.coverage(organizationId, planId),
      this.prisma.tbpQuarterPlanStop.findMany({
        where: {
          planId,
          organizationId,
          inspectionId: null,
          // A visit that failed goes back to planned as publishing starts, and is tried again.
          OR: [...PUBLISHABLE, { status: TbpStopStatus.FAILED }],
        },
        orderBy: { sequence: 'asc' },
        select: { id: true, propertywareBuildingId: true, tenant: { select: { isActive: true } } },
      }),
    ]);
    const membership = await packageMembership(this.prisma, organizationId, [
      ...new Set(stops.flatMap((stop) => stop.propertywareBuildingId ?? [])),
    ]);
    const left = stops.filter((stop) => hasLeftPackage(membership, stop.propertywareBuildingId));
    const staying = stops.filter((stop) => !hasLeftPackage(membership, stop.propertywareBuildingId));

    return {
      planId: plan.id,
      builtAt: plan.generatedAt.toISOString(),
      bookable: staying.length,
      joined: coverage.properties.filter((property) => property.detail === 'NOT_PLANNED').length,
      left: {
        properties: new Set(left.map((stop) => stop.propertywareBuildingId)).size,
        stopIds: left.map((stop) => stop.id),
      },
      previousLease: staying.filter((stop) => !stop.tenant.isActive).length,
    };
  }
}
