import { Inject, Injectable, Logger } from '@nestjs/common';

import { ceilingFrom, DailyAllowance, spendFrom } from '../../common/daily-allowance';
import { PrismaService } from '../../common/prisma.service';
import { jobberTaskSchema, type JobberTaskPayload } from './jobber.schemas';

/**
 * Where one of Jobber's tasks is, for the Schedule's map (the office,
 * 2026-12-29, with a "Pick up Materials" task at a Home Depot: "when i
 * highlight in jobber it shows the address of the home depot ... in inspection
 * not").
 *
 * A task's address is Jobber's own and is usually not a property here -- a
 * supply store -- so the map, which pins properties, had nowhere to put it.
 * The address is looked up and the answer kept on the task's row.
 *
 * **Lookups, and how they are bounded.** Both services are free and public,
 * and are asked only what the address is -- no client, no person, nothing that
 * says whose application asks:
 *
 * - OpenStreetMap (Photon) first: for a store it answers with the building
 *   itself. Taken only when the house number is the one asked for.
 * - The Census geocoder otherwise, which reads any street address.
 *
 * Asked **only by the scheduled sync**, after it has stored the tasks: never
 * on a read of the Schedule, a poll or a refetch. Once per address: an answer
 * is kept with the address it is for, another task at the same address copies
 * it without asking, and an address found nowhere is asked about again only
 * after a week. At most MOST_A_RUN addresses a run and
 * `JOBBER_TASK_PLACE_DAILY_LOOKUPS` (100) a day across every organization; an
 * outage writes nothing and the next run asks again.
 */

const PHOTON = 'https://photon.komoot.io/api/';
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const REQUEST_TIMEOUT_MS = 5_000;
/** Texas, roughly: the same box the address suggestions are asked within. */
const WITHIN = '-106.65,25.84,-93.51,36.5';
const MOST_A_RUN = 5;
const DAILY_LOOKUPS = 100;
const MISS_KEPT_MS = 7 * 24 * 60 * 60_000;
const DAY_MS = 86_400_000;
/** Tasks read a run: the window's, today onwards. */
const MOST_TASKS = 300;

export interface TaskPlace {
  latitude: number;
  longitude: number;
}

type TaskAddress = NonNullable<NonNullable<JobberTaskPayload['property']>['address']>;

/** A task's address on one line, as the Schedule shows it; null for none. */
export function taskAddressLine(address: TaskAddress | null | undefined): string | null {
  if (!address) return null;
  const cityState = [address.city, address.province].filter(Boolean).join(', ');
  const locality = [cityState, address.postalCode].filter(Boolean).join(' ');
  return [address.street1, address.street2, locality].filter(Boolean).join(', ') || null;
}

const usable = (latitude: number, longitude: number) =>
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  latitude >= -90 &&
  latitude <= 90 &&
  longitude >= -180 &&
  longitude <= 180 &&
  !(latitude === 0 && longitude === 0);

/**
 * OpenStreetMap's answer, taken only for the house number asked for (and the
 * ZIP, where both give one): its nearest guess for another number is another
 * building. GeoJSON puts the longitude first.
 */
export function placeFromPhoton(body: unknown, houseNumber: string, postalCode: string | null): TaskPlace | null {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return null;
  for (const feature of features) {
    const { properties, geometry } = (feature ?? {}) as {
      properties?: { housenumber?: unknown; postcode?: unknown };
      geometry?: { coordinates?: unknown };
    };
    if (String(properties?.housenumber ?? '').trim().toLowerCase() !== houseNumber.toLowerCase()) continue;
    const theirZip = typeof properties?.postcode === 'string' ? properties.postcode.trim().slice(0, 5) : '';
    if (postalCode && theirZip && theirZip !== postalCode.trim().slice(0, 5)) continue;
    const [longitude, latitude] = Array.isArray(geometry?.coordinates) ? (geometry.coordinates as unknown[]).map(Number) : [];
    if (latitude !== undefined && longitude !== undefined && usable(latitude, longitude)) return { latitude, longitude };
  }
  return null;
}

/** The Census geocoder's first match. It names its fields `x` and `y`, and `x` is the longitude. */
export function placeFromCensus(body: unknown): TaskPlace | null {
  const matches = (body as { result?: { addressMatches?: unknown } } | null)?.result?.addressMatches;
  if (!Array.isArray(matches) || !matches.length) return null;
  const coordinates = (matches[0] as { coordinates?: { x?: unknown; y?: unknown } } | null)?.coordinates;
  const longitude = Number(coordinates?.x);
  const latitude = Number(coordinates?.y);
  return usable(latitude, longitude) ? { latitude, longitude } : null;
}

@Injectable()
export class JobberTaskPlaceService {
  private readonly logger = new Logger(JobberTaskPlaceService.name);
  private readonly today = new DailyAllowance('jobber-task-place', ceilingFrom('JOBBER_TASK_PLACE_DAILY_LOOKUPS', DAILY_LOOKUPS));

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Gives the organization's coming tasks a place, where they have an address
   * and no answer for it yet. Called by the sync, after the tasks are stored.
   */
  async placePending(organizationId: string, now: Date = new Date()): Promise<{ placed: number; asked: number }> {
    const rows = await this.prisma.jobberTask.findMany({
      where: { organizationId, startAt: { gte: new Date(now.getTime() - DAY_MS) } },
      orderBy: { startAt: 'asc' },
      take: MOST_TASKS,
      select: { id: true, payload: true, placeAddress: true, placeLatitude: true, placeCheckedAt: true },
    });

    const wanting = new Map<string, { ids: string[]; address: TaskAddress }>();
    for (const row of rows) {
      const parsed = jobberTaskSchema.safeParse(row.payload);
      const address = parsed.success ? parsed.data.property?.address : null;
      const line = taskAddressLine(address);
      if (!address || !line) continue;
      const answered = row.placeAddress === line;
      const missedLately = row.placeCheckedAt !== null && now.getTime() - row.placeCheckedAt.getTime() < MISS_KEPT_MS;
      if (answered && (row.placeLatitude !== null || missedLately)) continue;
      const held = wanting.get(line) ?? { ids: [], address };
      held.ids.push(row.id);
      wanting.set(line, held);
    }
    if (!wanting.size) return { placed: 0, asked: 0 };

    // An address another task already has an answer for is copied, not asked about again.
    const known = await this.prisma.jobberTask.findMany({
      where: { organizationId, placeAddress: { in: [...wanting.keys()] }, placeLatitude: { not: null }, placeLongitude: { not: null } },
      select: { placeAddress: true, placeLatitude: true, placeLongitude: true },
    });
    const answers = new Map(
      known.map((row) => [row.placeAddress!, { latitude: Number(row.placeLatitude), longitude: Number(row.placeLongitude) }] as const),
    );

    let placed = 0;
    let asked = 0;
    for (const [line, { ids, address }] of wanting) {
      let place: TaskPlace | null | undefined = answers.get(line);
      if (!place) {
        if (asked >= MOST_A_RUN || !spendFrom(1, [this.today], this.logger)) continue;
        asked += 1;
        place = await this.lookUp(line, address);
        // Could not be asked: nothing is written, and the next run asks again.
        if (place === undefined) continue;
      }
      await this.prisma.jobberTask.updateMany({
        where: { organizationId, id: { in: ids } },
        data: {
          placeAddress: line,
          placeLatitude: place ? place.latitude : null,
          placeLongitude: place ? place.longitude : null,
          placeCheckedAt: now,
        },
      });
      if (place) placed += ids.length;
    }
    if (placed || asked) this.logger.log({ event: 'jobber_tasks_placed', placed, asked });
    return { placed, asked };
  }

  /** A place, `null` for "found nowhere", `undefined` for "neither could be asked". Never throws. */
  async lookUp(line: string, address: TaskAddress): Promise<TaskPlace | null | undefined> {
    const houseNumber = /^\s*(\d+[a-z]?)\s+\S/i.exec(address.street1 ?? '')?.[1] ?? null;
    const photon = houseNumber
      ? await this.ask(PHOTON, { q: line, limit: '5', lang: 'en', layer: 'house', bbox: WITHIN })
      : null;
    const building = photon && houseNumber ? placeFromPhoton(photon, houseNumber, address.postalCode ?? null) : null;
    if (building) return building;
    const census = await this.ask(CENSUS, { address: line, benchmark: 'Public_AR_Current', format: 'json' });
    if (census === undefined) return undefined;
    return placeFromCensus(census);
  }

  /** The service's answer as JSON; `undefined` when it could not be asked. */
  private async ask(endpoint: string, query: Record<string, string>): Promise<unknown | undefined> {
    const url = new URL(endpoint);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { accept: 'application/json' } });
      if (!response.ok) {
        this.logger.warn({ event: 'jobber_task_place_http_error', host: url.host, status: response.status });
        return undefined;
      }
      return await response.json();
    } catch (error) {
      this.logger.warn({ event: 'jobber_task_place_request_failed', host: url.host, message: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }
}
