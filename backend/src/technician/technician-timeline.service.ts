import { Inject, Injectable, Optional } from '@nestjs/common';
import { InspectionStatus } from '@prisma/client';
import {
  dayTotals,
  driveToPlace,
  newestWitness,
  projectRemainder,
  type RemainingWork,
  routeProgress,
  secondsAtPlace,
  segmentDay,
  trailSegments,
  type TechnicianDayTimeline,
  type TechnicianTrail,
  type TimelinePlace,
  type WorkStop,
} from '@texasrenters/shared';

import { BUILDING_POSITION_SELECT, propertyPosition } from '../admin/property-position';
import type { AuthenticatedUser } from '../common/auth';
import { businessDate, businessDayBounds } from '../common/business-day';
import { PrismaService } from '../common/prisma.service';
import { finishedAtOf, isFinished, RouteService } from '../routing/route.service';
import { TimeTrackingService } from '../time-tracking/time-tracking.service';

/**
 * How a technician's day actually went, as opposed to how it was planned.
 *
 * The planner allocates work in **stop counts** — every technician has a
 * `dailyStopCap`, and a fifteen-minute occupied visit spends as much of it as a
 * ninety-minute move-out. Planning in time needs measured time, and until now
 * nothing measured any.
 *
 * Read on demand rather than stored. The trail it is derived from is already
 * durable, the segmentation is pure and cheap, and a stored copy would be a
 * second version of the same day that could disagree with the first the moment
 * a late fix arrived from a handset that had been out of signal.
 */
@Injectable()
export class TechnicianTimelineService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RouteService) private readonly routes: RouteService,
    /** The timesheet's reading of the same day (2026-12-10). Optional so a test can leave it out. */
    @Optional() @Inject(TimeTrackingService) private readonly time?: TimeTrackingService,
  ) {}

  /**
   * One technician, one Texas day.
   *
   * The day is bounded in `America/Chicago`, not UTC. UTC midnight is 6 or 7pm
   * Texas the previous evening, so a UTC-bounded day would cut an evening shift
   * in half and file the back end of it under tomorrow.
   */
  async dayFor(user: AuthenticatedUser, technicianId: string, date: Date) {
    const { start, end } = businessDayBounds(date);

    /**
     * The stops are the places. Keyed by building rather than by inspection,
     * because two inspections at one address on one day are **one visit** —
     * attributing the time to each separately would report it twice and put
     * the average visit length out by a factor nobody could see.
     */
    const assignments = await this.prisma.inspectionAssignment.findMany({
      where: {
        isCurrent: true,
        technicianId,
        inspection: {
          organizationId: user.organizationId,
          scheduledAt: { gte: start, lt: end },
          // A cancelled visit is not a place on their day (2026-10-07): it
          // counted towards their on-site and driving time, and as a stop
          // "that could not be timed".
          status: { not: InspectionStatus.CANCELLED },
        },
      },
      select: {
        inspection: {
          select: {
            id: true,
            // A visit started and not handed in is where they are, by the app,
            // until one finished somewhere else since says otherwise.
            status: true,
            startedAt: true,
            submittedAt: true,
            completedAt: true,
            propertywareBuildingId: true,
            // At the centre the office corrected, as the map's disc and the
            // route's stop are (2026-12-09): the arrival radius was measured
            // from the geocoder's pin, a different point from the one drawn.
            propertywareBuilding: {
              select: { id: true, name: true, ...BUILDING_POSITION_SELECT },
            },
          },
        },
      },
    });

    const places = new Map<
      string,
      { propertyName: string; latitude: number; longitude: number; inspectionIds: string[] }
    >();
    /** Assigned, but with no coordinate to time them against. */
    const unplaceable: string[] = [];
    /** The visit under way by the app: started that day, not handed in. The newest. */
    let started: { placeId: string; startedAt: string } | null = null;
    /** The last visit finished that day, in the app or in Jobber. */
    let lastFinished: { placeId: string; at: number } | null = null;
    for (const row of assignments) {
      const building = row.inspection.propertywareBuilding;
      const position = propertyPosition(building);
      // A stop with no coordinate cannot be a place on a trail. It is still a
      // real inspection, and it is carried out separately rather than silently
      // dropped, so "you have five stops and I can time four" is visible.
      if (!building || !position) {
        unplaceable.push(row.inspection.id);
        continue;
      }
      const existing = places.get(building.id);
      if (existing) existing.inspectionIds.push(row.inspection.id);
      else
        places.set(building.id, {
          propertyName: building.name,
          latitude: position.latitude,
          longitude: position.longitude,
          inspectionIds: [row.inspection.id],
        });

      const { status, startedAt } = row.inspection;
      if (
        status === InspectionStatus.IN_PROGRESS &&
        startedAt &&
        startedAt >= start &&
        startedAt < end &&
        (!started || startedAt.toISOString() > started.startedAt)
      )
        started = { placeId: building.id, startedAt: startedAt.toISOString() };

      const finishedAt = isFinished(status) ? finishedAtOf(row.inspection) : null;
      if (
        finishedAt !== null &&
        finishedAt >= start.getTime() &&
        finishedAt < end.getTime() &&
        (!lastFinished || finishedAt > lastFinished.at)
      )
        lastFinished = { placeId: building.id, at: finishedAt };
    }

    /**
     * A Start left behind is not where they are (2026-12-10). A visit finished
     * at another property after it is newer news, by the rule the route's
     * start follows (`newestWitness`): on production a work order done 74 km
     * away at 12:51 left the map saying "here since 9:56" at the Start, with
     * three and a half hours on site and counting.
     */
    if (
      started &&
      lastFinished &&
      newestWitness({
        position: Number.NaN,
        started: Date.parse(started.startedAt),
        finished: lastFinished.at,
        finishedWhereStarted: lastFinished.placeId === started.placeId,
      }) === 'FINISHED'
    )
      started = null;

    const fixes = await this.prisma.technicianLocationPing.findMany({
      where: {
        organizationId: user.organizationId,
        technicianId,
        recordedAt: { gte: start, lt: end },
      },
      select: { latitude: true, longitude: true, recordedAt: true },
      orderBy: { recordedAt: 'asc' },
    });

    const timelinePlaces: TimelinePlace[] = [...places.entries()].map(([id, place]) => ({
      id,
      latitude: place.latitude,
      longitude: place.longitude,
    }));

    const segments = segmentDay(
      // Numbers, not Prisma `Decimal`s: a Decimal is not a number to arithmetic
      // and would make every distance NaN, which reads as "never near anything".
      fixes.map((fix) => ({
        latitude: fix.latitude.toNumber(),
        longitude: fix.longitude.toNumber(),
        recordedAt: fix.recordedAt.toISOString(),
      })),
      timelinePlaces,
    );

    const inspectionToBuilding = new Map<string, string>();
    for (const [buildingId, place] of places)
      for (const inspectionId of place.inspectionIds)
        inspectionToBuilding.set(inspectionId, buildingId);

    const stops = [...places.entries()].map(([buildingId, place]) => ({
      buildingId,
      propertyName: place.propertyName,
      inspectionIds: place.inspectionIds,
      onSiteSeconds: secondsAtPlace(segments, buildingId),
      driveToSeconds: driveToPlace(segments, buildingId),
    }));

    /**
     * Real drive times, in the order the route would drive them.
     *
     * `planDay` orders the remainder from where the technician is now, which is
     * the only ordering a projection should use -- the planned order stopped
     * being the truth the moment they deviated from it. Routing being
     * unavailable leaves the legs empty, and each stop falls back to the
     * per-visit figure, which the projection says it is doing.
     */
    const [route, reading] = await Promise.all([
      this.routes.planDay(user.organizationId, technicianId, date).catch(() => null),
      this.time ? this.time.readingFor(user.organizationId, technicianId, businessDate(date)) : null,
    ]);

    const toWork = (inspectionId: string): WorkStop => ({
      inspectionId,
      placeId: inspectionToBuilding.get(inspectionId) ?? null,
    });

    /**
     * The work still to do.
     *
     * The route holds only inspections that are still to visit, so it is the
     * list; the trail then says which of those were visited already, inside
     * `projectRemainder`. Read from the trail rather than from inspection status
     * on purpose: an inspection can sit un-submitted for hours after the
     * technician has driven away, and a projection built on paperwork would keep
     * a finished property in the remaining work all afternoon.
     *
     * Without a route there is no list, and the day's places stand in for it,
     * in no order -- the trail still takes out the ones already visited.
     */
    const work: RemainingWork = route
      ? {
          ordered: route.stops.map((stop) => toWork(stop.inspectionId)),
          legs: route.legs,
          progress: routeProgress(route),
          unordered: route.unroutable.map((stop) => toWork(stop.inspectionId)),
        }
      : {
          ordered: [],
          legs: [],
          progress: 0,
          unordered: stops.flatMap((stop) => stop.inspectionIds.map(toWork)),
        };

    // Arrivals and a finish count from now, which only means something on the
    // day that is actually happening.
    const now = Date.now();

    return {
      technicianId,
      segments,
      totals: dayTotals(segments),
      stops,
      projection: projectRemainder(segments, work, {
        now,
        underway: start.getTime() <= now && now < end.getTime(),
        // Read by a phone that gives no location too: see `projectRemainder`.
        started,
      }),
      /** Assigned, but with no coordinate to time them against. */
      untimedInspectionIds: unplaceable,
      reading,
    } satisfies TechnicianDayTimeline;
  }

  /**
   * Where they actually went on one Texas day, as lines for the map.
   *
   * The same fixes the timeline reads, in the same organization and day
   * bounds, behind the same `technicians:locate` grant as their live position
   * (the office, 2026-10-02). Cleaned and broken at signal gaps by
   * `trailSegments`, so the map is handed a path rather than a cloud of fixes.
   */
  async trailFor(user: AuthenticatedUser, technicianId: string, date: Date): Promise<TechnicianTrail> {
    const { start, end } = businessDayBounds(date);
    const [fixes, stops] = await Promise.all([
      this.prisma.technicianLocationPing.findMany({
        where: {
          organizationId: user.organizationId,
          technicianId,
          recordedAt: { gte: start, lt: end },
        },
        select: { latitude: true, longitude: true, recordedAt: true, accuracyMeters: true },
        orderBy: { recordedAt: 'asc' },
      }),
      // The timesheet's own stops, so the map says what the hours say. One
      // whose position has gone with the trail has nowhere to be drawn.
      this.prisma.timeSegment.findMany({
        where: {
          organizationId: user.organizationId,
          technicianId,
          category: 'STOP',
          startedAt: { gte: start, lt: end },
          placeLatitude: { not: null },
          placeLongitude: { not: null },
        },
        select: {
          id: true,
          startedAt: true,
          endedAt: true,
          durationSeconds: true,
          placeLatitude: true,
          placeLongitude: true,
          placeKind: true,
          placeName: true,
          placeAddress: true,
        },
        orderBy: { startedAt: 'asc' },
      }),
    ]);
    return {
      technicianId,
      fixes: fixes.length,
      stops: stops.flatMap((stop) =>
        stop.placeLatitude && stop.placeLongitude
          ? [
              {
                id: stop.id,
                startedAt: stop.startedAt.toISOString(),
                endedAt: stop.endedAt.toISOString(),
                durationSeconds: stop.durationSeconds,
                latitude: stop.placeLatitude.toNumber(),
                longitude: stop.placeLongitude.toNumber(),
                kind: stop.placeKind,
                name: stop.placeName,
                address: stop.placeAddress,
              },
            ]
          : [],
      ),
      segments: trailSegments(
        fixes.map((fix) => ({
          latitude: fix.latitude.toNumber(),
          longitude: fix.longitude.toNumber(),
          recordedAt: fix.recordedAt.toISOString(),
          accuracyMeters: fix.accuracyMeters,
        })),
      ),
    };
  }
}
