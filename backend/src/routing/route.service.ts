import { Inject, Injectable, Logger } from '@nestjs/common';
import { InspectionStatus } from '@prisma/client';
import {
  type AssignedStop,
  chooseRouteOrigin,
  type DrawnRoute,
  estimatedDriveMinutes,
  haversineMeters,
  maneuverFromGoogle,
  type NavigationLeg,
  type NavigationStep,
  needsReroute,
  OFFICE,
  type RouteLeg,
  type RouteStop,
  type RouteTimingSource,
  shortestRouteOrder,
  type FinishedVisit,
  type StartedVisit,
  type TechnicianAssignments,
  type TechnicianRoute,
} from '@texasrenters/shared';

import { BUILDING_POSITION_SELECT, propertyPosition } from '../admin/property-position';
import { PrismaService } from '../common/prisma.service';
import { businessDayBounds } from '../common/business-day';
import { getJobberConfig } from '../integrations/jobber/jobber.config';
import { GoogleRoutesClient, type GoogleRoute } from './google-routes.client';
import { MapboxDirectionsClient } from './mapbox-directions.client';
import type { GeoPoint, OsrmRoute } from './osrm.client';
import { OsrmClient } from './osrm.client';

/**
 * A technician's day, in the order it should be driven.
 *
 * Two things this deliberately does not do. It does not store the order — there
 * is no `sequence` column, and adding one would assert that the technician is
 * expected to follow this, which is a dispatch policy nobody has set. And it
 * does not promise arrival times: `Inspection.scheduledAt` is a date with no
 * time of day, so no appointment exists to be early or late for. The estimates
 * of when each stop is reached belong to the day's timeline, which knows how
 * long somebody has already been at the stop they are on -- see
 * `projectRemainder`.
 */

/**
 * How many drawn routes are kept before the oldest is forgotten.
 *
 * One per technician per day anybody looked at. Unbounded, the cache only ever
 * grew: every date opened on the map stayed in memory, geometry and all, until
 * a deploy happened to restart the process. A hundred covers every technician's
 * yesterday, today and tomorrow several times over.
 */
export const MAX_DRAWN_ROUTES = 100;

/**
 * How long a draw that failed is remembered before the same day is asked again.
 *
 * A failed draw used to be asked for again on every poll -- the console every
 * 30 or 60 seconds, the phone every two minutes -- and a day that will not draw
 * (a stop off the road network, a provider refusing) fails the same way every
 * time: a Mapbox matrix, n² elements for n points, and a directions request
 * each poll, for an answer that never changed. A change to the day itself, its
 * stops or where it starts, still asks at once (see `needsReroute`); only
 * asking again for nothing waits this long.
 */
export const FAILED_DRAW_RETRY_MS = 15 * 60_000;

/**
 * Work that is finished or abandoned is not somewhere to drive to.
 *
 * `TECHNICIAN_SUBMITTED` and everything after it means the technician has left
 * the property; routing them back to it would pad the day with a journey that
 * has no reason to happen.
 */
const VISITABLE: InspectionStatus[] = [
  InspectionStatus.SCHEDULED,
  InspectionStatus.IN_PROGRESS,
  InspectionStatus.FOLLOW_UP_REQUIRED,
];

/**
 * Work already done that day, read alongside what is left.
 *
 * Not routed to -- see `VISITABLE` -- but no longer dropped either: the map
 * lists it greyed out as the day's history, and draws the drive through it.
 * Cancelled work is neither, and stays out.
 */
const FINISHED: InspectionStatus[] = [
  InspectionStatus.TECHNICIAN_SUBMITTED,
  InspectionStatus.PROCESSING,
  InspectionStatus.REVIEW_REQUIRED,
  InspectionStatus.UNDER_REVIEW,
  InspectionStatus.TBD,
  InspectionStatus.COMPLETED,
];

/**
 * Whether a stop is finished work. Tolerates a missing status, which reads as
 * work still to do -- the conservative answer for a route.
 */
export function isFinished(status: InspectionStatus | null | undefined) {
  return Boolean(status && FINISHED.includes(status));
}

/** When a finished inspection was handed in, as epoch ms, or null. */
export function finishedAtOf(inspection: { submittedAt?: Date | null; completedAt?: Date | null }) {
  const at = inspection.submittedAt ?? inspection.completedAt ?? null;
  return at ? at.getTime() : null;
}

/**
 * Where an inspection's property is, by the one rule every map shares.
 *
 * The synced building at the centre the office corrected, when it has one
 * (`propertyPosition`); the `Property` row's own coordinates for the handful
 * of inspections that have no building. Null when it was never placed.
 */
function placeOf(inspection: {
  propertywareBuilding: Parameters<typeof propertyPosition>[0];
  property: Parameters<typeof propertyPosition>[0];
}): { latitude: number; longitude: number } | null {
  return inspection.propertywareBuilding
    ? propertyPosition(inspection.propertywareBuilding)
    : propertyPosition(inspection.property);
}

/**
 * OSRM's `[lon, lat]` path as `[lat, lng]`, which is what draws a map.
 *
 * Exported for its test. This is the third place in this codebase where the
 * two orders meet -- the Census geocoder puts longitude in `x`, OSRM takes
 * `lon,lat`, and Leaflet wants `lat,lng` -- and each time the failure is
 * silent: the line simply appears somewhere else on Earth.
 */
export function toLatLngPath(
  path: readonly [number, number][],
): [number, number][] {
  return path.map(([longitude, latitude]) => [latitude, longitude]);
}

/**
 * Whether the technician map may take a visit off its technician's day (the
 * office, 2026-10-02: an "x" on each visit in the roster), which it does by
 * unassigning it -- the same action, audit and Jobber push as the inspection
 * page's Unassign.
 *
 * - Only a visit nobody has started. One under way, or handed in, is the
 *   technician's work already, and its record is no place for a quick click.
 * - Not a Jobber visit while console edits are not sent to Jobber: the next
 *   sync would read Jobber's assignee and put the technician straight back,
 *   and the "x" would quietly undo itself.
 */
export function removalOf(
  inspection: { status: InspectionStatus; jobberVisitId: string | null },
  editsReachJobber: boolean,
): Pick<AssignedStop, 'removable' | 'notRemovableBecause'> {
  if (isFinished(inspection.status)) return { removable: false, notRemovableBecause: 'FINISHED' };
  if (inspection.status !== InspectionStatus.SCHEDULED)
    return { removable: false, notRemovableBecause: 'STARTED' };
  if (inspection.jobberVisitId && !editsReachJobber)
    return { removable: false, notRemovableBecause: 'JOBBER_EDITS_OFF' };
  return { removable: true, notRemovableBecause: null };
}

/**
 * The closest stop as the crow flies, and how far that is.
 *
 * Only used when no road route exists, which is the one case where "nearest"
 * cannot be answered by driving time. Null for an empty day, so the console has
 * nothing to draw rather than a line to nowhere.
 */
function nearestByAir(
  origin: { latitude: number; longitude: number },
  stops: readonly RouteStop[],
): TechnicianRoute['airTravel'] {
  let best: TechnicianRoute['airTravel'] = null;

  for (const stop of stops) {
    const distanceMeters = Math.round(haversineMeters(origin, stop));
    if (!best || distanceMeters < best.distanceMeters)
      best = { inspectionId: stop.inspectionId, distanceMeters };
  }

  return best;
}

/**
 * Seconds between every pair as the crow flies, for ordering a day no router
 * would time. Only the order comes from this; the drive drawn through it is
 * still a road route, timed by whichever router draws it.
 */
export function straightLineDurations(points: readonly GeoPoint[]): number[][] {
  return points.map((from) => points.map((to) => Math.round(estimatedDriveMinutes(from, to) * 60)));
}

@Injectable()
export class RouteService {
  private readonly logger = new Logger(RouteService.name);

  /**
   * Routes already drawn, per technician per day.
   *
   * In memory, because there is one backend process and a restart costs one
   * redraw per technician. Held with what it was drawn *from* -- the origin kind
   * and the stops -- which is what `needsReroute` compares against. A draw that
   * failed is held too, marked `failed`, for `FAILED_DRAW_RETRY_MS`.
   */
  private readonly drawn = new Map<
    string,
    { route: TechnicianRoute; drawn: DrawnRoute; failed: boolean }
  >();

  /**
   * Draws already under way, so two callers asking at once share one.
   *
   * The route panel and the day summary both read a technician's route, on
   * their own timers. When those land together on a day that needs redrawing,
   * each would otherwise start its own draw -- two billed Google requests for
   * one answer, on exactly the occasions a redraw happens.
   */
  private readonly inFlight = new Map<string, Promise<TechnicianRoute>>();

  /**
   * Drives already drawn through a day's finished stops, keyed by exactly what
   * they join.
   *
   * A day's history only changes when another stop is finished -- a handful of
   * times a day -- so the map can poll every thirty seconds without asking
   * Google again each time.
   */
  private readonly histories = new Map<string, { geometry: [number, number][]; at: number }>();
  private readonly historiesInFlight = new Map<string, Promise<[number, number][]>>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OsrmClient) private readonly osrm: OsrmClient,
    @Inject(GoogleRoutesClient) private readonly google: GoogleRoutesClient,
    @Inject(MapboxDirectionsClient) private readonly mapbox: MapboxDirectionsClient,
  ) {}

  /**
   * Travel times between every pair, from whichever router answers.
   *
   * Mapbox first, as `driveFor` asks it. The drive moved to Mapbox in v2.5.119
   * when Google's billing lapsed, and this matrix stayed on Google -- so a lapsed
   * bill still emptied every route ahead. On 2 October the map showed a
   * technician with three stops left, every one placed, and no line to any of
   * them: no matrix, so no order, so `drawRoute` gave up before the drive was
   * ever asked for. The quarter planner already orders its days through
   * Mapbox's matrix; this is the same call. Google behind it, then OSRM, which
   * has never been configured on this deployment.
   */
  private async durationsFor(points: readonly GeoPoint[]): Promise<number[][] | null> {
    if (this.mapbox.configured) {
      const matrix = await this.mapbox.matrix(points);
      if (matrix) return matrix.durations;
    }
    // Not when it is the month's cap that Mapbox stopped at: Google bills too.
    if (this.google.configured && !this.mapbox.matrixPaused) {
      const matrix = await this.google.matrix(points, new Date());
      if (matrix) return matrix.durations;
      // Falling through rather than failing: a quota or an outage should drop
      // to the free router, not to no route.
    }
    return this.osrm.durations(points);
  }

  /**
   * The drawn line and its legs, and which router drew them.
   *
   * The source travels with the route because the two answer different
   * questions: Google's times include traffic, and OSRM's are an empty road at
   * the speed limit. The console used to describe every route as the second,
   * whichever had answered.
   */
  private async driveFor(
    points: readonly GeoPoint[],
  ): Promise<{ drive: GoogleRoute | OsrmRoute; source: RouteTimingSource } | null> {
    /**
     * Mapbox first.
     *
     * It draws the same roads the console's maps are drawn on, it needs no
     * billing account beyond the one already paying for the tiles, and -- the
     * reason it is first rather than last -- it answers when Google's does
     * not. This deployment spent days with Google's billing lapsed and every
     * route silently empty.
     */
    if (this.mapbox.configured) {
      const drive = await this.mapbox.route(points);
      if (drive) return { drive, source: 'MAPBOX_FREE_FLOW' };
    }
    if (this.google.configured && !this.mapbox.directionsPaused) {
      const drive = await this.google.route(points);
      if (drive) return { drive, source: 'GOOGLE_TRAFFIC' };
    }
    const drive = await this.osrm.route(points);
    return drive ? { drive, source: 'OSRM_FREE_FLOW' } : null;
  }

  /**
   * Everyone with work today, and which properties it is at.
   *
   * One query for the whole roster rather than a route each: the console panel
   * needs to list people and highlight their properties, which is a grouping
   * problem, not a routing one. Planning a route per technician to answer it
   * would call OSRM once per person to draw a list.
   *
   * Technicians with nothing scheduled are absent rather than listed empty --
   * a dispatcher scanning the panel wants the people who are working, and a
   * row saying "no stops" for everyone off that day is noise.
   */
  async assignmentsByTechnician(
    organizationId: string,
    date: Date,
  ): Promise<TechnicianAssignments[]> {
    // The same Texas day `planDay` reads. The list of who is on the day and
    // the route drawn for each of them must never disagree about which stops
    // that is -- the map now hides anybody this list has no stops for.
    const { start: dayStart, end: dayEnd } = businessDayBounds(date);

    const assignments = await this.prisma.inspectionAssignment.findMany({
      where: {
        isCurrent: true,
        inspection: {
          organizationId,
          status: { in: [...VISITABLE, ...FINISHED] },
          scheduledAt: { gte: dayStart, lt: dayEnd },
        },
      },
      select: {
        technicianId: true,
        technician: { select: { displayName: true } },
        inspection: {
          select: {
            id: true,
            propertywareBuildingId: true,
            inspectionType: true,
            status: true,
            // The visit's actual start and end, as the app recorded them.
            startedAt: true,
            submittedAt: true,
            completedAt: true,
            // Whether the map's "x" would stick -- see `removalOf`.
            jobberVisitId: true,
            // Both, for the same reason the route planner reads both: a real
            // inspection names a synced building, and `Property` exists only
            // where the inspection workflow happened to create one.
            propertywareBuilding: { select: { name: true } },
            property: { select: { name: true } },
          },
        },
      },
    });

    const editsReachJobber = getJobberConfig().pushEditsEnabled;
    const byTechnician = new Map<string, TechnicianAssignments>();
    for (const assignment of assignments) {
      const existing = byTechnician.get(assignment.technicianId) ?? {
        technicianId: assignment.technicianId,
        displayName: assignment.technician?.displayName ?? 'Unknown technician',
        stops: [],
      };

      const inspection = assignment.inspection;
      existing.stops.push({
        inspectionId: inspection.id,
        // Null is carried rather than filtered. The technician still has to go
        // there; it simply cannot be pointed at on a map.
        buildingId: inspection.propertywareBuildingId,
        propertyName:
          inspection.propertywareBuilding?.name ??
          inspection.property?.name ??
          'Unknown property',
        inspectionType: inspection.inspectionType,
        status: inspection.status,
        finishedAt: isFinished(inspection.status)
          ? (() => {
              const at = finishedAtOf(inspection);
              return at === null ? null : new Date(at).toISOString();
            })()
          : null,
        startedAt: inspection.startedAt?.toISOString() ?? null,
        submittedAt: inspection.submittedAt?.toISOString() ?? null,
        ...removalOf(inspection, editsReachJobber),
      });

      byTechnician.set(assignment.technicianId, existing);
    }

    for (const entry of byTechnician.values())
      // By property, because the day has no order of its own: `scheduledAt` is
      // a date with no clock value, so any sequence beyond alphabetical would
      // be invented. The suggested driving order lives on the route endpoint,
      // where it is computed rather than implied.
      entry.stops.sort((left, right) => left.propertyName.localeCompare(right.propertyName));

    return [...byTechnician.values()].sort((left, right) =>
      left.displayName.localeCompare(right.displayName),
    );
  }

  /**
   * One technician's work on one Texas day, with where each stop is.
   *
   * Extracted so `navigateLeg` resolves a stop through *exactly* the same query
   * the day route is built from. That is a security property, not tidiness: the
   * navigation endpoint takes an inspection id from the handset, and the only
   * thing that makes taking one safe is that the id is looked up inside this
   * result -- scoped to the caller's own organization, their own current
   * assignments, and their own day -- rather than fetched directly. Two copies
   * of this `where` clause would be two chances for one of them to drift.
   */
  private dayAssignments(
    organizationId: string,
    technicianId: string,
    dayStart: Date,
    dayEnd: Date,
  ) {
    return this.prisma.inspectionAssignment.findMany({
      where: {
        technicianId,
        isCurrent: true,
        inspection: {
          organizationId,
          status: { in: [...VISITABLE, ...FINISHED] },
          scheduledAt: { gte: dayStart, lt: dayEnd },
        },
      },
      select: {
        inspection: {
          select: {
            id: true,
            status: true,
            // When they pressed Start: a visit under way is a place they are.
            startedAt: true,
            submittedAt: true,
            completedAt: true,
            // Both, and the building first.
            //
            // A real inspection carries `propertywareBuildingId` and leaves
            // `propertyId` null -- `Property` rows only exist where the
            // inspection workflow happened to create one. Reading only the
            // `property` relation therefore found nothing on real data and
            // reported every stop as unplaceable, while passing a test built
            // on fabricated rows that had `propertyId` set.
            //
            // The building is also what the map draws, so a route and a pin
            // now refer to the same record rather than two views of a
            // property that may not agree.
            //
            // With its geofence, for `propertyPosition` (2026-12-09): the
            // map's disc stands at the centre the office corrected, and the
            // numbered stop and the line to it stood at the geocoder's pin --
            // two marks for one property wherever a centre had been moved.
            propertywareBuilding: {
              select: {
                id: true,
                name: true,
                addressLine1: true,
                city: true,
                ...BUILDING_POSITION_SELECT,
              },
            },
            property: {
              select: {
                id: true,
                name: true,
                addressLine1: true,
                city: true,
                latitude: true,
                longitude: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Plan one technician's day.
   *
   * `date` is a plain calendar day because that is the only granularity the
   * schema has. Everything scheduled for it and still worth visiting is a stop.
   */
  async planDay(
    organizationId: string,
    technicianId: string,
    date: Date,
    /**
     * `follow: false` for a route drawn as context rather than followed --
     * redrawn only when the day changes, never for position. See
     * `needsReroute`.
     */
    options: { follow?: boolean } = {},
  ): Promise<TechnicianRoute> {
    /**
     * The day in Texas, not in UTC.
     *
     * UTC midnight is 6 or 7pm Texas the previous evening, so from dinner time
     * onward a UTC-bounded "today" held tomorrow's stops -- the same bug the
     * technician dashboard had and lost in #196. It also decides which
     * positions count as today's, which is now what picks the route's origin.
     */
    const { start: dayStart, end: dayEnd } = businessDayBounds(date);

    const assignments = await this.dayAssignments(organizationId, technicianId, dayStart, dayEnd);

    const routable: RouteStop[] = [];
    const unroutable: TechnicianRoute['unroutable'] = [];
    const finished: { stop: RouteStop; finishedAt: number | null }[] = [];
    let started: StartedVisit | null = null;
    /** The last visit of the day they finished, in the app or in Jobber. */
    let lastFinished: FinishedVisit | null = null;

    for (const { inspection } of assignments) {
      const done = isFinished(inspection.status);
      // The synced building is the truth for where a property is; the
      // `Property` row is a fallback for the handful of inspections created
      // through the floor-plan or technician paths.
      const property = inspection.propertywareBuilding ?? inspection.property;
      const placed = placeOf(inspection);
      // Carried, not dropped. A property that never geocoded cannot be routed
      // to, and quietly omitting it turns "you have five inspections" into a
      // route of four with nothing to explain the difference.
      if (!property || !placed) {
        // A finished stop with no coordinate is simply not drawn. It is not
        // somewhere left to go, so it is no concern of `unroutable`.
        if (done) continue;
        unroutable.push({
          inspectionId: inspection.id,
          propertyName: property?.name ?? 'Unknown property',
          reason: 'NO_COORDINATES',
        });
        continue;
      }
      const stop: RouteStop = {
        inspectionId: inspection.id,
        propertyId: property.id,
        propertyName: property.name,
        // Nullable on a synced record and not on the contract. An empty string
        // rather than dropping the stop: a thin label is still a place to
        // drive to, a missing stop is a property nobody is told about.
        addressLine1: property.addressLine1 ?? '',
        city: property.city ?? '',
        latitude: placed.latitude,
        longitude: placed.longitude,
      };
      const finishedAt = done ? finishedAtOf(inspection) : null;
      if (done) finished.push({ stop, finishedAt });
      else routable.push(stop);

      // The newest finished that day (2026-12-10): where they were at that
      // moment, by the app's Submit or Jobber's completion.
      if (
        finishedAt !== null &&
        finishedAt >= dayStart.getTime() &&
        finishedAt < dayEnd.getTime() &&
        (!lastFinished || finishedAt > Date.parse(lastFinished.finishedAt))
      )
        lastFinished = {
          inspectionId: inspection.id,
          latitude: placed.latitude,
          longitude: placed.longitude,
          finishedAt: new Date(finishedAt).toISOString(),
          placeId: property.id,
        };

      // The visit under way by the app: started today, not handed in. The
      // newest, for somebody who left one open and started the next.
      if (
        inspection.status === InspectionStatus.IN_PROGRESS &&
        inspection.startedAt &&
        inspection.startedAt >= dayStart &&
        inspection.startedAt < dayEnd &&
        (!started || inspection.startedAt.toISOString() > started.startedAt)
      )
        started = {
          inspectionId: inspection.id,
          latitude: placed.latitude,
          longitude: placed.longitude,
          startedAt: inspection.startedAt.toISOString(),
          placeId: property.id,
        };
    }

    // In the order they were handed in. One with no time sorts last rather
    // than being guessed into the middle of the day.
    const finishedStops = finished
      .sort(
        (left, right) =>
          (left.finishedAt ?? Number.POSITIVE_INFINITY) - (right.finishedAt ?? Number.POSITIVE_INFINITY),
      )
      .map((entry) => entry.stop);

    const now = Date.now();
    const position = await this.prisma.technicianLocationPing.findFirst({
      // That day's newest position, not the newest there is. Opening last
      // Tuesday must not start its route from wherever somebody is today.
      where: { organizationId, technicianId, recordedAt: { gte: dayStart, lt: dayEnd } },
      orderBy: { recordedAt: 'desc' },
      select: { latitude: true, longitude: true, recordedAt: true },
    });

    /**
     * Where the day starts -- see `chooseRouteOrigin`.
     *
     * This was "the newest position, however old", which started Monday's route
     * from wherever a phone happened to be at four in the morning on Saturday.
     */
    const chosen = chooseRouteOrigin(
      position
        ? {
            latitude: position.latitude.toNumber(),
            longitude: position.longitude.toNumber(),
            recordedAt: position.recordedAt.toISOString(),
          }
        : null,
      dayStart,
      now,
      // The same start for every caller -- the map, the day's timeline and the
      // phone share one drawn route, and two answers to "where does it start"
      // would have each of them redrawing the other's, on every poll.
      started,
      lastFinished,
    );
    const origin = chosen.point;
    const originKind = chosen.kind;
    const originId = chosen.inspectionId;

    const key = `${organizationId}:${technicianId}:${dayStart.toISOString()}`;
    const history = await this.historyFor(key, finishedStops);

    const empty: TechnicianRoute = {
      technicianId,
      origin,
      originKind,
      stops: routable,
      legs: [],
      totalDistanceMeters: 0,
      totalDurationSeconds: 0,
      unroutable,
      geometry: [],
      history,
      originOutsideServiceArea: false,
      airTravel: null,
      // Nothing drawn, so nothing was timed.
      source: null,
    };

    // Without at least one stop there is nothing to order. The stops come back
    // unordered rather than as an error: the day is still known, it simply has
    // no route yet.
    if (!routable.length) return empty;

    /**
     * Reuse the drawn route unless the day has changed enough to redraw it.
     *
     * Asking Google is a billed request, and the console used to make two of
     * them every two minutes for as long as a technician was selected --
     * whether or not anything about their day had moved. `needsReroute`
     * decides. The origin is refreshed on every call regardless, so a reused
     * line can still be timed from where somebody now stands -- which costs
     * nothing, and is the timeline's job.
     */
    const stopIds = routable.map((stop) => stop.inspectionId);
    const cached = this.drawn.get(key);
    const decision = needsReroute(
      cached?.drawn ?? null,
      { originKind, originId, stopIds, position: originKind === 'LIVE' ? origin : null },
      now,
      options,
    );
    /**
     * A failed draw waits out `FAILED_DRAW_RETRY_MS` unless the day itself
     * changed. Age and leaving the line are reasons to redraw a line that
     * exists; a failure has none, and asking again sooner gets the same failure.
     */
    const reuse = cached?.failed
      ? decision.reason !== 'ORIGIN_CHANGED' &&
        decision.reason !== 'STOPS_CHANGED' &&
        now - cached.drawn.computedAt < FAILED_DRAW_RETRY_MS
      : !decision.reroute;
    if (reuse && cached)
      // The history is the fresh one: it is read every call and cached on its own.
      return { ...cached.route, origin, originKind, history };

    /**
     * Callers share a draw only when they are asking for the same one.
     *
     * Keyed by the day alone, a caller whose stop had just been finished could
     * join a draw still under way for the old stops, get that route back, and
     * remember it as drawn for the new ones -- after which nothing noticed the
     * finished stop was still on it. An office route never redraws for age, so
     * that lasted the rest of the day.
     */
    const flightKey = `${key}:${originKind}:${originId ?? ''}:${[...stopIds].sort().join(',')}`;
    const pending =
      this.inFlight.get(flightKey) ??
      this.drawRoute(technicianId, origin, originKind, routable, unroutable, empty).finally(() =>
        this.inFlight.delete(flightKey),
      );
    this.inFlight.set(flightKey, pending);
    const route = await pending;

    /**
     * A draw that failed is remembered too, as failed.
     *
     * An outage, a quota, a stop off the network: it comes back with no legs.
     * It was once never remembered, so that an empty route would not stay
     * pinned after the router recovered -- and every poll of a day that would
     * not draw bought another matrix and another directions request. Now it is
     * kept for `FAILED_DRAW_RETRY_MS`: at most that long showing no line after a
     * recovery, against a billed draw every thirty seconds until one.
     */
    // Deleted and re-added rather than overwritten, so the map stays in drawn
    // order and the bound below forgets the longest-untouched day.
    this.drawn.delete(key);
    this.drawn.set(key, {
      route,
      drawn: { originKind, originId, stopIds, geometry: route.geometry, computedAt: Date.now() },
      failed: !route.legs.length,
    });
    for (const oldest of this.drawn.keys()) {
      if (this.drawn.size <= MAX_DRAWN_ROUTES) break;
      this.drawn.delete(oldest);
    }

    return route;
  }

  /**
   * The drive to one of the technician's own stops, turn by turn.
   *
   * ## Why the id is safe to accept here
   *
   * Every other technician endpoint that takes an id is guarded in the service
   * that owns the record. This one is guarded by *resolution*: the id is never
   * used to fetch anything. It is looked for inside `dayAssignments`, which is
   * already scoped to the caller's organization, the caller's own current
   * assignments and the caller's own Texas day. An id belonging to a colleague,
   * to another organization, or to tomorrow simply is not in that list, and the
   * answer is the same as for an id that does not exist: nothing to draw.
   *
   * Finished work is refused too. It is not somewhere left to drive to, for the
   * same reason `VISITABLE` excludes it from the day route -- navigating back
   * to a property the technician has already handed in would pad the day with a
   * journey that has no reason to happen.
   *
   * ## Nothing is cached
   *
   * Unlike `planDay`, which reuses a drawn route until the day changes, a
   * navigation leg is a statement about *right now*: it is drawn from a live
   * position, timed against current traffic, and re-asked for the moment the
   * driver leaves the line. A cache here would hand somebody who has just taken
   * a wrong turn the route they were on before they took it -- which is the one
   * answer that is certainly wrong.
   *
   * Null for every failure, so the phone can show its "no route to draw"
   * screen. Nothing here throws.
   */
  async navigateLeg(
    organizationId: string,
    technicianId: string,
    toInspectionId: string,
    from: GeoPoint,
  ): Promise<NavigationLeg | null> {
    if (!toInspectionId) return null;
    if (!Number.isFinite(from.latitude) || !Number.isFinite(from.longitude)) return null;

    // Today, always. A leg is driven now; there is no such thing as navigating
    // a Tuesday from a Thursday, so this takes no date from the caller.
    const { start: dayStart, end: dayEnd } = businessDayBounds(new Date());
    const assignments = await this.dayAssignments(
      organizationId,
      technicianId,
      dayStart,
      dayEnd,
    );

    const match = assignments.find(({ inspection }) => inspection.id === toInspectionId);
    if (!match || isFinished(match.inspection.status)) {
      // Worth a line: a phone asking to navigate to something that is not on
      // its day is either a stale screen or somebody trying an id, and the two
      // look identical from here. Never the id itself -- it names a property.
      this.logger.warn({
        event: 'navigation_leg_refused',
        reason: match ? 'ALREADY_FINISHED' : 'NOT_ON_THIS_TECHNICIANS_DAY',
        technicianId,
      });
      return null;
    }

    // The same place the day's route puts the stop at -- see `placeOf`.
    const to: GeoPoint | null = placeOf(match.inspection);
    if (!to) return null;

    /**
     * Google only, in practice and by configuration.
     *
     * OSRM can produce steps (`steps=true` on `/route`), and
     * `maneuverFromOsrm` exists in `@texasrenters/shared` to normalise them --
     * but `OsrmClient` has no steps-bearing call, and OSRM is not configured on
     * this deployment at all (see `routing-runs-on-google-not-osrm`). So the
     * fallback would be dead code on every environment that exists today. When
     * a deployment does run OSRM, the wiring is: a `routeWithSteps` on
     * `OsrmClient` and a second branch here.
     */
    const drawn = this.google.configured ? await this.google.routeWithSteps(from, to) : null;
    if (!drawn) return null;

    const steps: NavigationStep[] = drawn.steps.map((step, index) => ({
      // `isLast` is how ARRIVE happens: Google has no arrival maneuver and
      // leaves the field unset on the final step, which mapped naively would
      // make the last instruction of every drive an unknown one.
      maneuver: maneuverFromGoogle(step.maneuver, index === drawn.steps.length - 1),
      instruction: step.instruction,
      // Google does not name the road separately -- the name is inside the
      // instruction sentence ("Turn left onto Kirby Drive"). Pulling it back
      // out with a pattern would invent a field on every sentence that did not
      // match, so this stays null and the screen reads the instruction.
      roadName: null,
      distanceMeters: Math.round(step.distanceMeters),
      durationSeconds: Math.round(step.durationSeconds),
      // The one flip. `decodePolyline` emits `[lon, lat]` for both routers, and
      // `toLatLngPath` turns it into the `[lat, lng]` everything downstream --
      // including every constant in `navigation.ts` -- is written in.
      polyline: toLatLngPath(step.geometry),
    }));

    return {
      toStopId: match.inspection.id,
      from: [from.latitude, from.longitude],
      to: [to.latitude, to.longitude],
      distanceMeters: Math.round(drawn.distanceMeters),
      durationSeconds: Math.round(drawn.durationSeconds),
      steps,
      // The leg's own line when Google drew one, and the steps laid end to end
      // when it did not. Drawing only: `buildLegPath` measures progress against
      // the steps regardless, and it drops the duplicated endpoints this
      // concatenation leaves behind.
      polyline: drawn.geometry.length
        ? toLatLngPath(drawn.geometry)
        : steps.flatMap((step) => step.polyline),
      source: 'GOOGLE_TRAFFIC',
      drawnAt: new Date().toISOString(),
    };
  }

  /**
   * The drive through a day's finished stops, from the office.
   *
   * Drawn in the order the stops were handed in, which is the order they were
   * driven -- close enough for a line that says "this part of the day is done".
   * Nothing to join (fewer than two points) or nothing drawn leaves the line
   * empty and the stops still marked; a failed draw is remembered for
   * `FAILED_DRAW_RETRY_MS`, for the same reason as the route's.
   */
  private async historyFor(dayKey: string, stops: RouteStop[]): Promise<TechnicianRoute['history']> {
    if (!stops.length) return { stops, geometry: [] };
    const points: GeoPoint[] = [OFFICE, ...stops];

    const cacheKey = [dayKey, ...stops.map((stop) => stop.inspectionId)].join('|');
    const cached = this.histories.get(cacheKey);
    if (cached && (cached.geometry.length || Date.now() - cached.at < FAILED_DRAW_RETRY_MS))
      return { stops, geometry: cached.geometry };

    const pending =
      this.historiesInFlight.get(cacheKey) ??
      this.driveFor(points)
        .then((timed) => (timed?.drive.legs.length ? toLatLngPath(timed.drive.geometry) : []))
        .catch(() => [] as [number, number][])
        .finally(() => this.historiesInFlight.delete(cacheKey));
    this.historiesInFlight.set(cacheKey, pending);
    const geometry = await pending;

    this.histories.delete(cacheKey);
    this.histories.set(cacheKey, { geometry, at: Date.now() });
    for (const oldest of this.histories.keys()) {
      if (this.histories.size <= MAX_DRAWN_ROUTES) break;
      this.histories.delete(oldest);
    }
    return { stops, geometry };
  }

  /** Orders and draws the route through Google or OSRM. The expensive part. */
  private async drawRoute(
    technicianId: string,
    origin: NonNullable<TechnicianRoute['origin']>,
    originKind: TechnicianRoute['originKind'],
    routable: RouteStop[],
    unroutable: TechnicianRoute['unroutable'],
    empty: TechnicianRoute,
  ): Promise<TechnicianRoute> {
    let stops = routable;
    let matrix = await this.durationsFor([origin, ...stops]);

    if (!matrix) {
      // The matrix refuses the whole request when any one point is off the
      // road network, and does not say which. Ask per point.
      //
      // This is the branch that used to not exist, and its absence is what
      // drew a four-hour drive from a technician who was on another continent:
      // OSRM answered `Ok` for a point it had quietly relocated, so there was
      // never a failure to handle.
      const reachable = await this.osrm.snappable([origin, ...stops]);

      // Null means OSRM could not be asked, which is an outage rather than a
      // fact about any of these points. Blaming the technician's position for
      // it would be a confident wrong answer of exactly the kind this whole
      // change is about -- so nothing is set aside, and the order falls back to
      // the straight line below.
      if (reachable) {
        // The origin first, because a route without a starting point is not a
        // shorter route -- it is a different question. Starting from the first
        // stop instead would silently answer that different question.
        if (!reachable[0])
          return {
            ...empty,
            originOutsideServiceArea: true,
            // The nearest stop, so the console can draw one line and give one
            // number rather than a fan of them. Nearest by great-circle because
            // there is no road distance to sort by -- that is the whole problem.
            airTravel: nearestByAir(origin, stops),
          };

        const kept: RouteStop[] = [];
        stops.forEach((stop, index) => {
          if (reachable[index + 1]) kept.push(stop);
          else
            // Moved rather than dropped, so the panel still lists the property
            // and can say why it is not in the drive. A geocode that landed in
            // open water is a data fault worth seeing, not one worth hiding.
            unroutable.push({
              inspectionId: stop.inspectionId,
              propertyName: stop.propertyName,
              reason: 'OUTSIDE_SERVICE_AREA',
            });
        });

        if (!kept.length) return { ...empty, stops: [], unroutable };

        stops = kept;
        matrix = await this.durationsFor([origin, ...stops]);
      }

      /**
       * Nothing could time the pairs: order by the straight line, and still
       * ask for the drive.
       *
       * This used to give up here, and that is how a lapsed Google bill hid
       * every route ahead: the matrix is only the order, and the drive is a
       * separate call that Mapbox so often answers when the matrices do not.
       * `estimatedDriveMinutes` is the planner's own straight-line rule, so a
       * day ordered this way is ordered the way a quarter falls back to.
       */
      matrix ??= straightLineDurations([origin, ...stops]);
    }

    const order = shortestRouteOrder(matrix);
    const ordered = order.map((index) => stops[index - 1]).filter(Boolean) as RouteStop[];

    const timed = await this.driveFor([origin, ...ordered]);
    if (!timed) return { ...empty, stops: ordered, unroutable };
    const { drive, source } = timed;

    // OSRM returns one leg per consecutive pair, so leg `i` arrives at stop
    // `i`. The first has no `fromStopId` because it starts at the technician.
    const legs: RouteLeg[] = drive.legs.map((leg, index) => ({
      fromStopId: index === 0 ? null : (ordered[index - 1]?.inspectionId ?? null),
      toStopId: ordered[index]?.inspectionId ?? '',
      distanceMeters: Math.round(leg.distanceMeters),
      durationSeconds: Math.round(leg.durationSeconds),
    }));

    return {
      technicianId,
      origin,
      originKind,
      stops: ordered,
      legs,
      totalDistanceMeters: Math.round(drive.distanceMeters),
      totalDurationSeconds: Math.round(drive.durationSeconds),
      unroutable,
      geometry: toLatLngPath(drive.geometry),
      history: empty.history,
      // False by construction: getting here means the origin snapped to a road.
      originOutsideServiceArea: false,
      airTravel: null,
      source,
    };
  }
}
