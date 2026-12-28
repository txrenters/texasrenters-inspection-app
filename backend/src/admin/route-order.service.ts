import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus } from '@prisma/client';
import {
  orderStops,
  routeMeters,
  type OrderedStop,
  type RouteOrderRequest,
  type RouteOrderResult,
  type RouteOrdersResult,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { BUILDING_POSITION_SELECT, propertyPosition } from './property-position';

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
 *
 * The office can hold the day's first visit, its last, or both (Jobber's "Keep
 * first appointment(s) as start of route(s)", 2026-12-28): the visit named
 * stays at that end and the others are put in order between. Which visit is
 * first or last is what the Schedule shows, so the Schedule names it.
 */
@Injectable()
export class RouteOrderService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Several days of several people in one press (Jobber's "Optimize anytime appointments" window,
   * 2026-12-28), one after another: each is the same small work as one, asks no map provider, and is
   * written and audited as one. A day whose stops are as they were last time is read, not worked out.
   */
  async optimizeMany(user: AuthenticatedUser, routes: readonly RouteOrderRequest[]): Promise<RouteOrdersResult> {
    const seen = new Set<string>();
    const done: RouteOrderResult[] = [];
    for (const route of routes) {
      const key = `${route.technicianId}|${route.date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      done.push(await this.optimize(user, route));
    }
    return { routes: done };
  }

  async optimize(user: AuthenticatedUser, input: RouteOrderRequest): Promise<RouteOrderResult> {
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
      select: { id: true, propertywareBuilding: { select: BUILDING_POSITION_SELECT } },
    });
    const placed: OrderedStop[] = [];
    const unplaced: string[] = [];
    for (const visit of visits) {
      const at = propertyPosition(visit.propertywareBuilding);
      if (at) placed.push({ id: visit.id, ...at });
      else unplaced.push(visit.id);
    }
    // The ends the office holds: only a visit that is one of these counts, and one named as both is the first.
    const ofTheDay = new Set(visits.map((visit) => visit.id));
    const keepFirst = input.keepFirstId && ofTheDay.has(input.keepFirstId) ? input.keepFirstId : null;
    const keepLast = input.keepLastId && input.keepLastId !== keepFirst && ofTheDay.has(input.keepLastId) ? input.keepLastId : null;
    // The key is as it was when no end is held, so an order saved before this is still read.
    const stopsKey = createHash('sha256')
      .update(
        [
          ...placed.map((stop) => `${stop.id}:${stop.latitude},${stop.longitude}`),
          ...unplaced.map((id) => `${id}:-`),
          ...(keepFirst ? [`first:${keepFirst}`] : []),
          ...(keepLast ? [`last:${keepLast}`] : []),
        ].join('|'),
      )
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
    // Nobody to drive to and nothing saved: nothing to write. "Select All" names people with an empty day.
    if (!visits.length && !saved) return answer([], 0, false);

    const way = orderStops(placed, { first: keepFirst, last: keepLast });
    const meters = routeMeters(way);
    // One with no place on the map is last, as before -- but never after a visit held as the day's end, and a
    // held one with no place is at its end all the same.
    const inspectionIds = [
      ...(keepFirst ? [keepFirst] : []),
      ...way.map((stop) => stop.id).filter((id) => id !== keepFirst && id !== keepLast),
      ...unplaced.filter((id) => id !== keepFirst && id !== keepLast),
      ...(keepLast ? [keepLast] : []),
    ];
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
          metadata: {
            date: input.date,
            stops: inspectionIds.length,
            placed: placed.length,
            meters,
            ...(keepFirst ? { keptFirst: true } : {}),
            ...(keepLast ? { keptLast: true } : {}),
          },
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
