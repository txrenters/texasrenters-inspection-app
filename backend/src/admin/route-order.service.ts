import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus } from '@prisma/client';
import { orderStops, routeMeters, type OrderedStop, type RouteOrderResult } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/**
 * "Optimize route" for a technician's day (the office, 2026-12-22: "lets use
 * free ... if user request the same like repeat request we can cache right? or
 * save in database"). The day's Anytime visits that are theirs, put in the
 * shortest order round them and saved; the Schedule's day reads that order.
 *
 * Billed calls: none. The distance between two homes is the straight line
 * between the places this app already holds for them. The stops are named by
 * a key; asked again for the same stops, the saved order is read and nothing
 * is worked out or written.
 *
 * A visit with a clock time is not moved: its hour is its place in the day.
 * A cancelled one is not driven to. One finished keeps its place, so the
 * order of a day half done does not shift under whoever is reading it.
 */
@Injectable()
export class RouteOrderService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async optimize(user: AuthenticatedUser, input: { technicianId: string; date: string }): Promise<RouteOrderResult> {
    const organizationId = user.organizationId;
    const date = new Date(`${input.date}T00:00:00.000Z`);
    // Somebody of this organization: another's is not found, and none of its visits is read.
    const technician = await this.prisma.userProfile.findFirst({
      where: { id: input.technicianId, memberships: { some: { organizationId } } },
      select: { id: true },
    });
    if (!technician) throw new ApplicationError(404, 'TECHNICIAN_NOT_FOUND', 'That technician was not found.');

    const visits = await this.prisma.inspection.findMany({
      where: {
        organizationId,
        scheduledAt: date,
        scheduledStartAt: null,
        jobberCompanionOfId: null,
        status: { not: InspectionStatus.CANCELLED },
        assignments: { some: { isCurrent: true, technicianId: input.technicianId } },
      },
      orderBy: { id: 'asc' },
      select: { id: true, propertywareBuilding: { select: { latitude: true, longitude: true } } },
    });
    const placed: OrderedStop[] = [];
    const unplaced: string[] = [];
    for (const visit of visits) {
      const latitude = visit.propertywareBuilding?.latitude;
      const longitude = visit.propertywareBuilding?.longitude;
      if (latitude == null || longitude == null) unplaced.push(visit.id);
      else placed.push({ id: visit.id, latitude: Number(latitude), longitude: Number(longitude) });
    }
    const stopsKey = createHash('sha256')
      .update([...placed.map((stop) => `${stop.id}:${stop.latitude},${stop.longitude}`), ...unplaced.map((id) => `${id}:-`)].join('|'))
      .digest('hex');

    const where = { organizationId_technicianId_date: { organizationId, technicianId: input.technicianId, date } };
    const saved = await this.prisma.visitRouteOrder.findUnique({ where, select: { stopsKey: true, inspectionIds: true, placed: true, meters: true } });
    const answer = (inspectionIds: string[], meters: number, reused: boolean): RouteOrderResult => ({
      technicianId: input.technicianId,
      date: input.date,
      inspectionIds,
      placed: placed.length,
      unplaced: unplaced.length,
      meters,
      reused,
    });
    // The same stops as last time: what was saved then, with nothing worked out and nothing written.
    if (saved && saved.stopsKey === stopsKey) return answer(saved.inspectionIds, saved.meters, true);

    const way = orderStops(placed);
    const inspectionIds = [...way.map((stop) => stop.id), ...unplaced];
    const meters = routeMeters(way);
    const data = { inspectionIds, stopsKey, placed: placed.length, meters };
    await this.prisma.$transaction(async (tx) => {
      await tx.visitRouteOrder.upsert({ where, create: { organizationId, technicianId: input.technicianId, date, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'ROUTE_ORDER_OPTIMIZED',
          entityType: 'UserProfile',
          entityId: input.technicianId,
          metadata: { date: input.date, stops: inspectionIds.length, placed: placed.length, meters },
        },
      });
    });
    return answer(inspectionIds, meters, false);
  }

  /**
   * The order the office dragged a technician's Anytime cards into (2026-12-23, with a column of visits and
   * a task only this app has: "why i cant drag? it keeps on coming back"). Jobber's visits had a place to
   * be dragged to; a visit made here and a task had none, and fell back where they were.
   *
   * Kept where "Optimize route" keeps its order, and read the same way: the visits and tasks named, in the
   * order given, are first on that technician's day. Only this organization's own visits and tasks are
   * kept; anything else named is left out. Nothing is sent to Jobber and no map provider is asked.
   */
  async setByHand(user: AuthenticatedUser, input: { technicianId: string; date: string; ids: string[] }): Promise<{ saved: number }> {
    const organizationId = user.organizationId;
    const date = new Date(`${input.date}T00:00:00.000Z`);
    const technician = await this.prisma.userProfile.findFirst({
      where: { id: input.technicianId, memberships: { some: { organizationId } } },
      select: { id: true },
    });
    if (!technician) throw new ApplicationError(404, 'TECHNICIAN_NOT_FOUND', 'That technician is not one of yours.');
    const named = [...new Set(input.ids)];
    const [visits, tasks] = await Promise.all([
      this.prisma.inspection.findMany({ where: { organizationId, id: { in: named } }, select: { id: true } }),
      this.prisma.scheduleItem.findMany({ where: { organizationId, id: { in: named } }, select: { id: true } }),
    ]);
    const own = new Set([...visits, ...tasks].map((row) => row.id));
    const ids = named.filter((id) => own.has(id));
    const where = { organizationId_technicianId_date: { organizationId, technicianId: input.technicianId, date } };
    const data = { inspectionIds: ids, stopsKey: 'by-hand', placed: 0, meters: 0 };
    await this.prisma.$transaction(async (tx) => {
      await tx.visitRouteOrder.upsert({ where, create: { organizationId, technicianId: input.technicianId, date, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'ROUTE_ORDER_SET_BY_HAND',
          entityType: 'UserProfile',
          entityId: input.technicianId,
          metadata: { date: input.date, stops: ids.length },
        },
      });
    });
    return { saved: ids.length };
  }

  /** Back to the order the day had before: the saved one is deleted. Nothing to do, and nothing written, when there is none. */
  async clear(user: AuthenticatedUser, input: { technicianId: string; date: string }): Promise<{ cleared: boolean }> {
    const organizationId = user.organizationId;
    const date = new Date(`${input.date}T00:00:00.000Z`);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.visitRouteOrder.deleteMany({ where: { organizationId, technicianId: input.technicianId, date } });
      if (count)
        await tx.auditLog.create({
          data: {
            organizationId,
            ...auditActor(user),
            action: 'ROUTE_ORDER_CLEARED',
            entityType: 'UserProfile',
            entityId: input.technicianId,
            metadata: { date: input.date },
          },
        });
      return { cleared: count > 0 };
    });
  }
}
