import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  SEGMENT_DEFAULTS,
  type GeocodePrecision,
  geocodableAddress,
  geofenceRadiusProblem,
  foundAddress,
  isDemoProperty,
  isOwnOffice,
  type FoundAddress,
  isTbpZone,
  isWorthReplacing,
  needsGeocoding,
  OWN_OFFICE_NAME,
  type PropertyPosition,
  propertyPositionProblem,
  zoneNumberOf,
} from '@texasrenters/shared';

import { CacheInvalidationService } from '../cache/cache-invalidation.service';
import { type AuthenticatedUser, auditActor } from '../common/auth';
import { businessDate } from '../common/business-day';
import { ceilingFrom, DailyAllowance, spendFrom } from '../common/daily-allowance';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { withSystemTenant } from '../database/tenant-context';
import { isTbpEnrolled } from '../integrations/propertyware/propertyware.tenant-report';
import { mostCommon } from '../planning/group-template.service';
import { AddressSuggestionsClient } from './address-suggestions.client';
import { GOOGLE_GEOCODE_SOURCE, GoogleGeocodingClient } from './google-geocoding.client';
import { BUILDING_POSITION_SELECT, POSITION_SET_BY_OFFICE, propertyPosition } from './property-position';
import { leftBenefitPackage, SERVICE_SWITCHES_SELECT } from './property-service-status';
import { TimeTrackingService } from '../time-tracking/time-tracking.service';

/**
 * Turns property addresses into points on a map.
 *
 * The US Census Bureau's geocoder rather than Google or Mapbox, for one
 * decisive reason: it needs no API key, so there is no provider secret to keep
 * out of the client, no billing relationship, and nothing to rotate. Every
 * property in this system is a US address, which is the only thing it handles.
 *
 * It is a street-segment geocoder — it interpolates along a road rather than
 * pointing at a roof — so its answers are recorded as `INTERPOLATED` and never
 * as `ROOFTOP`. That distinction is the whole reason precision is stored: it
 * would be easy, and wrong, to draw an interpolated point as though somebody
 * had surveyed the driveway.
 */
const CENSUS_ENDPOINT = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';

/** The Census benchmark that tracks current data rather than a frozen vintage. */
const BENCHMARK = 'Public_AR_Current';

export const GEOCODE_SOURCE = 'CENSUS';

/**
 * A free public service gets a strict timeout and a pause between calls.
 *
 * This is not rate limiting in the defensive sense — it is being a good guest
 * on infrastructure nobody is paying for. The backfill is not urgent; nothing
 * in the product is waiting on it.
 */
const REQUEST_TIMEOUT_MS = 15_000;
const PAUSE_BETWEEN_REQUESTS_MS = 250;

/**
 * How long an address no geocoder could place is left alone.
 *
 * The hourly pass used to ask about it again every hour, for ever: a billed
 * Google lookup each time, for an answer that changes only when somebody
 * corrects the address -- and a corrected address is asked about at once,
 * because the miss is recorded with the address it was for. A week bounds
 * the other case, a geocoder that has since learned the street. A geocoder
 * that could not be reached at all is not a miss, and is asked again next hour.
 */
export const GEOCODE_MISS_BACKOFF_MS = 7 * 24 * 60 * 60_000;

/** Census could not be asked: an outage, which says nothing about the address. */
const UNAVAILABLE = 'UNAVAILABLE' as const;

/**
 * Whether the pass should leave a row alone because this address missed recently.
 *
 * Exported for its tests.
 */
export function missedRecently(
  row: { geocodeMissFor: string | null; geocodeMissAt: Date | null },
  address: string,
  now: number,
): boolean {
  return (
    row.geocodeMissFor === address &&
    row.geocodeMissAt !== null &&
    now - row.geocodeMissAt.getTime() < GEOCODE_MISS_BACKOFF_MS
  );
}

interface CensusMatch {
  coordinates?: { x?: unknown; y?: unknown };
  matchedAddress?: unknown;
}

export interface GeocodeAnswer {
  latitude: number;
  longitude: number;
  precision: GeocodePrecision;
  matchedAddress: string | null;
  /**
   * Which geocoder answered.
   *
   * Stored rather than assumed, because it is the only way to tell a row that
   * has already been offered a rooftop lookup from one that has not -- which
   * is what stops the backfill re-asking Google about the same addresses for
   * ever.
   */
  source: string;
}

/**
 * Reads a Census response without trusting any of it.
 *
 * Exported for its tests. The trap this exists to prevent is the axis swap:
 * Census names its fields `x` and `y`, and `x` is the **longitude**. Reading
 * them positionally puts every Texas property in the Indian Ocean, and the
 * mistake is invisible until somebody looks at a map.
 */
export function parseCensusResponse(body: unknown): GeocodeAnswer | null {
  const matches = (body as { result?: { addressMatches?: unknown } } | null)?.result?.addressMatches;
  if (!Array.isArray(matches) || !matches.length) return null;

  const match = matches[0] as CensusMatch;
  const longitude = Number(match?.coordinates?.x);
  const latitude = Number(match?.coordinates?.y);

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90) return null;
  if (longitude < -180 || longitude > 180) return null;
  // 0,0 is in the Atlantic and is what a geocoder returns when it has nothing.
  // No US address is within a thousand miles of it.
  if (latitude === 0 && longitude === 0) return null;

  return {
    latitude,
    longitude,
    precision: 'INTERPOLATED',
    matchedAddress: typeof match.matchedAddress === 'string' ? match.matchedAddress : null,
    source: GEOCODE_SOURCE,
  };
}

@Injectable()
export class PropertyGeocodingService {
  private readonly logger = new Logger(PropertyGeocodingService.name);

  /**
   * Read from the environment rather than injected, so that every existing
   * caller and test that constructs this with a Prisma double keeps working.
   * Without a key it reports `configured: false` and this class behaves
   * exactly as it did before.
   */
  private readonly google = new GoogleGeocodingClient(process.env.GOOGLE_SERVER_API_KEY);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    /** Reads the stop's day again once the property has a place; absent in unit tests. */
    @Optional() @Inject(TimeTrackingService) private readonly time?: TimeTrackingService,
    /** The property's page is kept for five minutes, and says where the property is; absent in unit tests. */
    @Optional() @Inject(CacheInvalidationService) private readonly cacheInvalidation?: CacheInvalidationService,
  ) {}

  /**
   * One address, one lookup. Returns null when nothing can place it.
   *
   * Google first, Census second. Not because Census is unreliable -- it places
   * these addresses perfectly well -- but because it interpolates along the
   * street, and measured against Google on four live properties it was 18, 18,
   * 61 and 75 metres from the roof. Seventy-five metres is several houses.
   *
   * The fallback is the point of keeping both. A missing key, an exhausted
   * quota or a Google outage degrades to a slightly worse coordinate rather
   * than to none, and no property stops appearing on the map because of a
   * billing problem.
   */
  async geocodeAddress(address: string): Promise<GeocodeAnswer | null> {
    const answer = await this.lookUp(address);
    return answer === UNAVAILABLE ? null : answer;
  }

  /** `geocodeAddress`, telling "nothing matched" (null) from "Census could not be asked". */
  private async lookUp(address: string): Promise<GeocodeAnswer | null | typeof UNAVAILABLE> {
    if (this.google.configured) {
      const answer = await this.google.geocode(address);
      if (answer) return { ...answer, source: GOOGLE_GEOCODE_SOURCE };
    }
    return this.geocodeWithCensus(address);
  }

  /** "Find" lookups a day, across every organization. Free, and capped as every outside call is. */
  private readonly findAllowance = new DailyAllowance('address-find', ceilingFrom('ADDRESS_FIND_DAILY_LOOKUPS', 500));

  /**
   * "Find" on the New client form (2026-12-17): an address typed on one line,
   * read by the Census geocoder into street, city, state and ZIP. The office
   * asked for a free way, so this is Census alone -- never Google -- once per
   * press of Find. It writes nothing. (What is suggested while typing is
   * `suggestAddresses`, another service.)
   *
   * `null` is "nothing matched"; `undefined` is "could not ask" (the day's
   * allowance is spent, or Census is down), which says nothing about the address.
   */
  async findAddress(typed: string): Promise<FoundAddress | null | undefined> {
    const line = typed.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (line.length < 6) return null;
    if (!spendFrom(1, [this.findAllowance], this.logger)) return undefined;
    const answer = await this.geocodeWithCensus(line);
    if (answer === UNAVAILABLE) return undefined;
    return answer?.matchedAddress ? foundAddress(line, answer.matchedAddress) : null;
  }

  /**
   * A whole address OpenStreetMap does not hold, read by Census as Find reads
   * one (2026-12-18: "9086 N Point DR", a home in Beach City, was answered with
   * places that had "Point" in their names). Texas only, as the list is.
   */
  private readonly suggestions = new AddressSuggestionsClient(undefined, async (typed) => {
    const answer = await this.geocodeWithCensus(typed);
    if (answer === UNAVAILABLE) return undefined;
    const found = answer?.matchedAddress ? foundAddress(typed, answer.matchedAddress) : null;
    return found && found.state === 'TX'
      ? {
          name: isOwnOffice(found) ? OWN_OFFICE_NAME : null,
          street1: found.street1,
          city: found.city,
          state: found.state,
          postalCode: found.postalCode,
          kind: isOwnOffice(found) ? 'OFFICE' : null,
        }
      : null;
  });

  /** The list under the Address box, as it is typed: OpenStreetMap's, then Census for a whole address it lacks. Free, capped a day. Writes nothing. */
  suggestAddresses(typed: string) {
    return this.suggestions.suggest(typed);
  }

  /** The keyless fallback, and the only geocoder this used to have. */
  private async geocodeWithCensus(address: string): Promise<GeocodeAnswer | null | typeof UNAVAILABLE> {
    const url = new URL(CENSUS_ENDPOINT);
    url.searchParams.set('address', address);
    url.searchParams.set('benchmark', BENCHMARK);
    url.searchParams.set('format', 'json');

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        this.logger.warn({ event: 'geocode_http_error', status: response.status });
        return UNAVAILABLE;
      }
      return parseCensusResponse(await response.json());
    } catch (error) {
      // A geocoder being down is not an incident. The rows stay null and the
      // next run picks them up, which is why nothing here rethrows.
      this.logger.warn({
        event: 'geocode_request_failed',
        message: error instanceof Error ? error.message : String(error),
      });
      return UNAVAILABLE;
    }
  }

  /** Writes down that nothing could place `address`, so the pass leaves it alone a while. */
  private recordMiss(table: 'property' | 'propertywareBuilding', id: string, address: string) {
    const data = { geocodeMissFor: address, geocodeMissAt: new Date() };
    return table === 'property'
      ? this.prisma.property.update({ where: { id }, data })
      : this.prisma.propertywareBuilding.update({ where: { id }, data });
  }

  /**
   * Looks up properties that have no coordinate, or whose address has changed
   * since the one they do have was derived from.
   *
   * Crosses organizations deliberately — this is maintenance, not work on
   * anybody's behalf — so it is wrapped in `withSystemTenant`. Without that the
   * row-level policies match nothing and it reports "nothing to do" for ever
   * while the map stays empty, which is the failure that would be hardest to
   * notice.
   */
  async geocodePending(limit: number) {
    return withSystemTenant(async () => {
      const candidates = await this.prisma.property.findMany({
        // A `geocodedFor` mismatch cannot be expressed against another column
        // in Prisma, so rows that already have a coordinate are re-checked in
        // memory by `needsGeocoding` below. The partial index covers the null
        // case, which is the one that matters at any size.
        where: { OR: [{ latitude: null }, { longitude: null }, { geocodedFor: null }] },
        select: {
          id: true,
          addressLine1: true,
          city: true,
          state: true,
          postalCode: true,
          latitude: true,
          longitude: true,
          geocodedFor: true,
          geocodeMissFor: true,
          geocodeMissAt: true,
        },
        // Never-missed rows first, then the oldest misses: a pile of addresses
        // nobody can place must not fill every batch ahead of a new property.
        orderBy: [{ geocodeMissAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        take: limit,
      });

      const now = Date.now();
      const pending = candidates.filter(
        (property) =>
          needsGeocoding({
            ...property,
            latitude: property.latitude?.toNumber() ?? null,
            longitude: property.longitude?.toNumber() ?? null,
          }) && !missedRecently(property, geocodableAddress(property), now),
      );
      if (!pending.length) return { examined: candidates.length, geocoded: 0, failed: 0 };

      let geocoded = 0;
      let failed = 0;

      for (const [index, property] of pending.entries()) {
        if (index > 0)
          await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_REQUESTS_MS));

        const address = geocodableAddress(property);
        const answer = await this.lookUp(address);
        if (!answer || answer === UNAVAILABLE) {
          if (!answer) await this.recordMiss('property', property.id, address);
          failed += 1;
          continue;
        }

        await this.prisma.property.update({
          where: { id: property.id },
          data: {
            latitude: answer.latitude,
            longitude: answer.longitude,
            // The address we *sent*, not the one Census echoed back. This is
            // what makes a later edit detectable; storing the normalised match
            // would make every row look permanently stale.
            geocodedFor: address,
            geocodedAt: new Date(),
            geocodeSource: answer.source,
            geocodePrecision: answer.precision,
            geocodeMissFor: null,
            geocodeMissAt: null,
          },
        });
        geocoded += 1;
      }

      this.logger.log({ event: 'properties_geocoded', geocoded, failed });
      return { examined: candidates.length, geocoded, failed };
    });
  }

  /**
   * Every property the console can see that has been placed on a map.
   *
   * Reads `propertywareBuilding`, the same table `AdminService.properties()`
   * lists. It previously read `Property`, which is a different and much
   * smaller set — the rows the inspection workflow happens to have created —
   * so the map showed nine while the page beside it showed five hundred and
   * seventy and neither mentioned the other.
   *
   * `isActive` is what makes removal work. The Propertyware sync deactivates a
   * building that has gone, and it leaves the map on the next read with no
   * deletion path of its own to maintain.
   *
   * Rows without a coordinate are absent rather than sent with nulls: a map has
   * nothing to do with a property it cannot place.
   */
  /**
   * Set how close a technician has to be for this property to count as visited.
   *
   * Until this existed the table had no writer at all, so every property in the
   * portfolio ran on `SEGMENT_DEFAULTS` -- 40 m in, 60 m out -- and an office
   * looking at a ring drawn over a twelve-acre lot or a forty-unit complex had
   * no way to say otherwise. The radius decides what a technician is paid, so
   * it needs to be theirs to set.
   *
   * The centre is optional and separate, and it is **the office's word on where
   * the property is**: `propertyPosition` puts it ahead of the geocoder's pin
   * for every map, the Group maker, the planner and the time on site. So this is
   * also how a property whose address nothing can find gets on the map at all
   * (2026-12-28: two new homes had missed a quarter's groups for want of one).
   * The geocoder's own answer is kept underneath, and the geocoder never writes
   * here, so it cannot undo it.
   *
   * A centre that is not sent is left alone. It used to be cleared, so saving a
   * new arrival distance would have taken such a property off the map again.
   */
  async setGeofence(
    user: AuthenticatedUser,
    buildingId: string,
    input: {
      enterRadiusMeters: number;
      exitRadiusMeters: number;
      latitude?: number | null;
      longitude?: number | null;
    },
  ) {
    const problem = geofenceRadiusProblem(input.enterRadiusMeters, input.exitRadiusMeters);
    if (problem) throw new ApplicationError(422, 'INVALID_GEOFENCE', problem);

    /**
     * A centre is both coordinates or neither.
     *
     * One of the two is not a position. Written half-set it would read as
     * "moved" to `positions`, which tests both -- and a null longitude with a
     * real latitude would put the property in the Gulf of Guinea.
     */
    const hasLatitude = input.latitude !== undefined && input.latitude !== null;
    const hasLongitude = input.longitude !== undefined && input.longitude !== null;
    if (hasLatitude !== hasLongitude)
      throw new ApplicationError(
        422,
        'INVALID_GEOFENCE_CENTRE',
        'Give both a latitude and a longitude, or neither.',
      );

    const building = await this.prisma.propertywareBuilding.findFirst({
      where: { id: buildingId, organizationId: user.organizationId },
      select: { id: true, sourceSystem: true, ...BUILDING_POSITION_SELECT },
    });
    if (!building)
      throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'That property was not found.');

    // A demo property may be anywhere: it is put where whoever is testing is.
    const misplaced =
      hasLatitude && !isDemoProperty(building) ? propertyPositionProblem(input.latitude!, input.longitude!) : null;
    if (misplaced) throw new ApplicationError(422, 'POSITION_OUTSIDE_AREA', misplaced);

    const cleared = input.latitude === null && input.longitude === null;
    const centre = hasLatitude
      ? { latitude: input.latitude!, longitude: input.longitude! }
      : cleared
        ? { latitude: null, longitude: null }
        : {};
    const data = {
      enterRadiusMeters: input.enterRadiusMeters,
      exitRadiusMeters: input.exitRadiusMeters,
      ...centre,
      updatedById: user.id,
    };
    const saved = await this.prisma.propertyGeofence.upsert({
      where: { buildingId },
      create: { organizationId: user.organizationId, buildingId, ...data },
      update: data,
      select: { enterRadiusMeters: true, exitRadiusMeters: true, latitude: true, longitude: true },
    });

    // Audited because it decides what somebody is paid, and where they are sent:
    // a change of position carries both, so a wrong one can be put back.
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action: 'PROPERTY_GEOFENCE_SET',
        entityType: 'PropertywareBuilding',
        entityId: buildingId,
        metadata: {
          enterRadiusMeters: saved.enterRadiusMeters,
          exitRadiusMeters: saved.exitRadiusMeters,
          centreMoved: hasLatitude,
          ...(hasLatitude || cleared
            ? {
                positionFrom: propertyPosition(building),
                positionTo: propertyPosition({ ...building, geofence: saved }),
              }
            : {}),
        },
      },
    });

    await this.cacheInvalidation?.bump('propertyDetails', user.organizationId);

    return {
      enterRadiusMeters: saved.enterRadiusMeters,
      exitRadiusMeters: saved.exitRadiusMeters,
      geofenceMoved: Boolean(saved.latitude && saved.longitude),
    };
  }

  /**
   * Put a property where a technician stood (the canvas the office approved on
   * 2026-12-10): a visit marked done while they stood still at a place the
   * day could not name, at a property with no location on file to time it
   * against.
   *
   * The stop's own coordinates, read here from the timesheet's row -- not
   * sent by the page -- become the property's centre, keeping whatever circle
   * it had. Under `properties:manage` and audited as such, with the stop it
   * came from. The technician's day is read again at once so the map and the
   * timesheet count it as on site; other days at the property are read again
   * by the timesheet's Recalculate.
   */
  async locateFromStop(user: AuthenticatedUser, buildingId: string, segmentId: string) {
    const stop = await this.prisma.timeSegment.findFirst({
      where: { id: segmentId, organizationId: user.organizationId, category: 'STOP' },
      select: { id: true, technicianId: true, startedAt: true, placeLatitude: true, placeLongitude: true },
    });
    if (!stop || stop.placeLatitude === null || stop.placeLongitude === null)
      throw new ApplicationError(404, 'STOP_NOT_FOUND', 'That stop was not found, or has no position.');
    const building = await this.prisma.propertywareBuilding.findFirst({
      where: { id: buildingId, organizationId: user.organizationId },
      select: { id: true, geofence: { select: { enterRadiusMeters: true, exitRadiusMeters: true } } },
    });
    if (!building) throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'That property was not found.');

    const data = {
      enterRadiusMeters: building.geofence?.enterRadiusMeters ?? SEGMENT_DEFAULTS.enterRadiusMeters,
      exitRadiusMeters: building.geofence?.exitRadiusMeters ?? SEGMENT_DEFAULTS.exitRadiusMeters,
      latitude: stop.placeLatitude,
      longitude: stop.placeLongitude,
      updatedById: user.id,
    };
    await this.prisma.propertyGeofence.upsert({
      where: { buildingId },
      create: { organizationId: user.organizationId, buildingId, ...data },
      update: data,
      select: { buildingId: true },
    });
    await this.prisma.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action: 'PROPERTY_LOCATION_FROM_STOP',
        entityType: 'PropertywareBuilding',
        entityId: buildingId,
        metadata: { segmentId: stop.id, technicianId: stop.technicianId },
      },
    });
    await this.cacheInvalidation?.bump('propertyDetails', user.organizationId);

    const day = businessDate(stop.startedAt);
    // Never undoes the location: the day is read again by the sweep anyway.
    await this.time?.recomputeDayAutomatically(user.organizationId, stop.technicianId, day);
    return { located: true as const, technicianId: stop.technicianId, day };
  }

  /**
   * Put a property back on the default distances.
   *
   * Deletes the row rather than writing the defaults into it, so "nobody has
   * decided this" and "somebody decided the default" stay different states --
   * the second is a judgement worth keeping, and a later change to the default
   * should move the first and not the second.
   *
   * Except where the row also holds the position the office gave: that is not a
   * distance, and deleting it would take a property the geocoder cannot find
   * off the map. Those keep the row, with the defaults in it.
   */
  async clearGeofence(user: AuthenticatedUser, buildingId: string) {
    const where = { buildingId, organizationId: user.organizationId };
    const { count: placed } = await this.prisma.propertyGeofence.updateMany({
      where: { ...where, latitude: { not: null }, longitude: { not: null } },
      data: {
        enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
        exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
        updatedById: user.id,
      },
    });
    const count = placed || (await this.prisma.propertyGeofence.deleteMany({ where })).count;
    if (count) {
      await this.prisma.auditLog.create({
        data: {
          organizationId: user.organizationId,
          ...auditActor(user),
          action: 'PROPERTY_GEOFENCE_CLEARED',
          entityType: 'PropertywareBuilding',
          entityId: buildingId,
          metadata: {
            enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
            exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
          },
        },
      });
      await this.cacheInvalidation?.bump('propertyDetails', user.organizationId);
    }
    return {
      enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
      exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
      geofenceMoved: placed > 0,
    };
  }

  async positions(user: AuthenticatedUser): Promise<PropertyPosition[]> {
    const rows = await this.prisma.propertywareBuilding.findMany({
      where: {
        organizationId: user.organizationId,
        isActive: true,
        // Placed by its address, or by the office where the address found nothing.
        OR: [{ latitude: { not: null }, longitude: { not: null } }, POSITION_SET_BY_OFFICE],
      },
      select: {
        id: true,
        name: true,
        addressLine1: true,
        city: true,
        state: true,
        postalCode: true,
        latitude: true,
        longitude: true,
        geocodePrecision: true,
        // Which system this property came from, so the map can mark a demo one.
        // Its address is fictional and its pin sits in the middle of the service
        // area, so an unmarked one is a property somebody will route to.
        sourceSystem: true,
        // The office's own answer for this property, where it has given one.
        geofence: {
          select: { latitude: true, longitude: true, enterRadiusMeters: true, exitRadiusMeters: true },
        },
      },
      orderBy: { name: 'asc' },
    });

    const { zones, enrolled, groups } = await this.portfolioFacts(user);

    // Numbers, not Prisma `Decimal`s: a Decimal serialises to a *string*
    // through JSON, and a map given "-95.4012" plots nothing at all.
    //
    // The address parts are nullable on a synced record and not on the
    // contract, so they fall back to empty rather than being dropped — a pin
    // with a thin popup is still a property somebody can find.
    return rows.map((row) => {
      /**
       * The geofence centre wins over the geocoder's pin.
       *
       * They are usually the same point, and where they are not it is because
       * somebody stood at the property and corrected it -- which is a better
       * answer than an address lookup. The map draws the circle where the time
       * is actually measured, or it would be showing a rule nobody is applying.
       */
      const moved = Boolean(row.geofence?.latitude && row.geofence?.longitude);
      return {
        id: row.id,
        name: row.name,
        addressLine1: row.addressLine1 ?? '',
        city: row.city ?? '',
        state: row.state ?? '',
        postalCode: row.postalCode ?? '',
        // The one rule, from the one place every other reader asks it.
        latitude: propertyPosition(row)?.latitude ?? 0,
        longitude: propertyPosition(row)?.longitude ?? 0,
        geocodePrecision: (row.geocodePrecision as GeocodePrecision | null) ?? null,
        enterRadiusMeters: row.geofence?.enterRadiusMeters ?? SEGMENT_DEFAULTS.enterRadiusMeters,
        exitRadiusMeters: row.geofence?.exitRadiusMeters ?? SEGMENT_DEFAULTS.exitRadiusMeters,
        geofenceMoved: moved,
        isDemo: isDemoProperty(row),
        zone: zones.get(row.id) ?? null,
        ...(enrolled && groups
          ? { tbpEnrolled: enrolled.has(row.id), tbpGroup: groups.get(row.id) ?? null }
          : {}),
      };
    });
  }

  /**
   * What the map colours a property by: its zone, whether it is on the benefit
   * package, and its group in the office's active group template -- the Group
   * maker's colours on every map (the office, 2026-10-01).
   *
   * The package and the groups are planning facts, so they are read only for
   * somebody who may read the planning; `properties:read` alone gets the zones.
   */
  private async portfolioFacts(user: AuthenticatedUser) {
    const planning = user.permissions.includes('planning:read');
    const [tenancies, members] = await Promise.all([
      this.prisma.propertywareTenant.findMany({
        where: { organizationId: user.organizationId, isActive: true, propertywareBuildingId: { not: null } },
        select: {
          propertywareBuildingId: true,
          zone: true,
          tbpEnrollment: true,
          building: { select: { serviceStatus: { select: SERVICE_SWITCHES_SELECT } } },
        },
      }),
      planning
        ? this.prisma.tbpGroupTemplateMember.findMany({
            where: { organizationId: user.organizationId, template: { isActive: true, archivedAt: null } },
            select: { buildingId: true, group: { select: { position: true, name: true, color: true } } },
          })
        : Promise.resolve(null),
    ]);

    const zonesOf = new Map<string, (string | null)[]>();
    const enrolled = new Set<string>();
    for (const tenancy of tenancies) {
      const building = tenancy.propertywareBuildingId!;
      zonesOf.set(building, [...(zonesOf.get(building) ?? []), zoneNumberOf(tenancy.zone)]);
      // Zone 5 is not part of the package (2026-10-02): drawn as any other property, not as TBP.
      // Nor is one the office switched out of the package or out of management (2026-10-08).
      if (isTbpEnrolled(tenancy.tbpEnrollment) && isTbpZone(tenancy.zone) && !leftBenefitPackage(tenancy.building?.serviceStatus))
        enrolled.add(building);
    }
    return {
      // The zone most of its tenancies are filed under, as the Group maker reads it.
      zones: new Map([...zonesOf].map(([building, zones]) => [building, mostCommon(zones)])),
      enrolled: planning ? enrolled : null,
      groups: members ? new Map(members.map((member) => [member.buildingId, member.group])) : null,
    };
  }

  /**
   * Look up buildings that have never been placed, or whose address changed.
   *
   * The map's source, so this is the one that matters for coverage. Same rules
   * and the same `withSystemTenant` as the property pass below: maintenance
   * crosses organizations, and without the system tenant the row-level
   * policies match nothing and it reports "nothing to do" for ever.
   */
  async geocodePendingBuildings(limit: number, options: { upgradeCensus?: boolean } = {}) {
    /**
     * `upgradeCensus` re-asks about rows that already have a coordinate.
     *
     * Off by default and never set by the scheduler, deliberately. A row that
     * Google declines to place falls back to Census and keeps its CENSUS
     * source, so it would match again on the next pass -- harmless when a
     * person runs a bounded backfill, an endless loop if a cron does it.
     *
     * Pointless without a key, so it is ignored when there is none rather than
     * re-geocoding six hundred addresses with the geocoder that already
     * answered them.
     */
    const upgrading = Boolean(options.upgradeCensus) && this.google.configured;

    return withSystemTenant(async () => {
      const candidates = await this.prisma.propertywareBuilding.findMany({
        where: {
          isActive: true,
          addressLine1: { not: null },
          // The office has said where it is: an answer would not be used, and each ask may be billed.
          NOT: POSITION_SET_BY_OFFICE,
          OR: [
            { latitude: null },
            { longitude: null },
            { geocodedFor: null },
            ...(upgrading ? [{ geocodeSource: GEOCODE_SOURCE }] : []),
          ],
        },
        select: {
          id: true,
          addressLine1: true,
          city: true,
          state: true,
          postalCode: true,
          latitude: true,
          longitude: true,
          geocodedFor: true,
          geocodeSource: true,
          geocodePrecision: true,
          geocodeMissFor: true,
          geocodeMissAt: true,
        },
        // As the property pass: never-missed rows first, then the oldest misses.
        orderBy: [{ geocodeMissAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        take: limit,
      });

      const addressOf = (building: (typeof candidates)[number]) =>
        geocodableAddress({
          addressLine1: building.addressLine1 ?? '',
          city: building.city ?? '',
          state: building.state ?? '',
          postalCode: building.postalCode ?? '',
        });
      const now = Date.now();
      const pending = candidates.filter(
        (building) =>
          // An upgrade candidate has a perfectly good coordinate, so
          // `needsGeocoding` says no about it -- correctly, for the question it
          // is answering. This is a different question: not "is this placed"
          // but "is this placed as well as it could be".
          ((upgrading && building.geocodeSource === GEOCODE_SOURCE) ||
            needsGeocoding({
              addressLine1: building.addressLine1 ?? '',
              city: building.city ?? '',
              state: building.state ?? '',
              postalCode: building.postalCode ?? '',
              latitude: building.latitude?.toNumber() ?? null,
              longitude: building.longitude?.toNumber() ?? null,
              geocodedFor: building.geocodedFor,
            })) &&
          !missedRecently(building, addressOf(building), now),
      );
      if (!pending.length) return { examined: candidates.length, geocoded: 0, failed: 0 };

      let geocoded = 0;
      let failed = 0;

      for (const [index, building] of pending.entries()) {
        if (index > 0)
          await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_REQUESTS_MS));

        const address = addressOf(building);
        const answer = await this.lookUp(address);
        if (!answer || answer === UNAVAILABLE) {
          // Only "nothing matched" is written down. A Census outage says
          // nothing about the address, so that row is asked again next hour.
          if (!answer) await this.recordMiss('propertywareBuilding', building.id, address);
          failed += 1;
          continue;
        }

        /**
         * Never write a worse answer over a better one.
         *
         * Only reachable on the upgrade path, where the row already has a
         * coordinate. Google answering an address it cannot find with the area
         * centroid moved one building 7.2km off a good Census match before this
         * existed; `TRUSTWORTHY_PRECISIONS` would then refuse to draw it at all,
         * so the property would leave the map entirely.
         */
        if (!isWorthReplacing(answer.precision, building.geocodePrecision as GeocodePrecision)) {
          this.logger.warn({
            event: 'geocode_downgrade_refused',
            buildingId: building.id,
            stored: building.geocodePrecision,
            offered: answer.precision,
          });
          continue;
        }

        await this.prisma.propertywareBuilding.update({
          where: { id: building.id },
          data: {
            latitude: answer.latitude,
            longitude: answer.longitude,
            geocodedFor: address,
            geocodedAt: new Date(),
            geocodeSource: answer.source,
            geocodePrecision: answer.precision,
            geocodeMissFor: null,
            geocodeMissAt: null,
          },
        });
        geocoded += 1;
      }

      this.logger.log({ event: 'buildings_geocoded', geocoded, failed });
      return { examined: candidates.length, geocoded, failed };
    });
  }
}
