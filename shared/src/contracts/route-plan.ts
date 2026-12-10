/**
 * Ordering a technician's day.
 *
 * `Inspection.scheduledAt` is a date with no time of day, so there are no
 * appointment windows to route around. That is what makes the order of a day's
 * stops genuinely free — and therefore worth choosing well — but it also means
 * nothing here can promise an arrival time. It says how long the driving takes
 * and no more.
 */

/**
 * Above this many stops, stop looking for the exact answer.
 *
 * Exact by dynamic programming over subsets (Held-Karp), not by trying every
 * ordering: thirteen stops is 2^13 subsets with thirteen ends each, about a
 * million steps and a few milliseconds, where trying every ordering would be
 * six billion. A benefit-package day is nine or ten properties (the office,
 * 2026-10-02), which the old limit of seven left to the heuristic below -- and
 * the heuristic is what put a 32-minute leg into a day that had a better order.
 */
export const MAX_EXACT_STOPS = 13;

/**
 * A pair nothing could measure, as the exact search prices it.
 *
 * Google leaves such a pair as `Infinity`. Summed, every order through one
 * would be equally infinite and the search could not tell them apart, so it is
 * priced far above any real day instead: the fewest unmeasured legs first, then
 * the least driving.
 */
const UNMEASURED_SECONDS = 1e9;

/**
 * Travel times between every point, in seconds.
 *
 * Row and column `0` are the technician's current position; `1..n` are the
 * stops in the order they were given. Square, and not necessarily symmetric —
 * one-way systems and turn restrictions mean A→B and B→A genuinely differ, so
 * this must never be collapsed to a triangle.
 */
export type DurationMatrix = readonly (readonly number[])[];

/** Total seconds to visit `order` from the origin, without returning to it. */
export function routeDuration(matrix: DurationMatrix, order: readonly number[]): number {
  if (!order.length) return 0;

  let total = matrix[0]?.[order[0] as number] ?? 0;
  for (let index = 0; index < order.length - 1; index += 1)
    total += matrix[order[index] as number]?.[order[index + 1] as number] ?? 0;

  return total;
}

/**
 * The exact shortest path from the origin through every stop (Held-Karp).
 *
 * `best[set][last]` is the least driving from the origin through exactly the
 * stops in `set`, ending at `last`; each set is built from the sets one stop
 * smaller, and the order is read back from the step that won each one. Stops
 * are `1..count` in the matrix and bits `0..count-1` here.
 */
function exactRouteOrder(matrix: DurationMatrix, count: number): number[] {
  const cost = (from: number, to: number) => {
    const seconds = matrix[from]?.[to];
    return seconds !== undefined && Number.isFinite(seconds) ? seconds : UNMEASURED_SECONDS;
  };
  const sets = 1 << count;
  const best = new Float64Array(sets * count).fill(Number.POSITIVE_INFINITY);
  const previous = new Int8Array(sets * count).fill(-1);
  for (let stop = 0; stop < count; stop += 1) best[(1 << stop) * count + stop] = cost(0, stop + 1);

  for (let set = 1; set < sets; set += 1) {
    for (let last = 0; last < count; last += 1) {
      if (!(set & (1 << last))) continue;
      const here = best[set * count + last]!;
      if (here === Number.POSITIVE_INFINITY) continue;
      for (let next = 0; next < count; next += 1) {
        if (set & (1 << next)) continue;
        const grown = set | (1 << next);
        const through = here + cost(last + 1, next + 1);
        if (through < best[grown * count + next]!) {
          best[grown * count + next] = through;
          previous[grown * count + next] = last;
        }
      }
    }
  }

  const full = sets - 1;
  let last = 0;
  for (let stop = 1; stop < count; stop += 1) if (best[full * count + stop]! < best[full * count + last]!) last = stop;
  const order: number[] = [];
  for (let set = full; last !== -1; ) {
    order.push(last + 1);
    const before = previous[set * count + last]!;
    set &= ~(1 << last);
    last = before;
  }
  return order.reverse();
}

/**
 * From the origin, always to the nearest stop not yet visited.
 *
 * A stop no remaining leg reaches -- Google leaves a pair it could not answer as
 * `Infinity` -- is still visited, after the reachable ones and in the order
 * given. An order that leaves a stop out is a day that loses a property, and an
 * empty one broke a whole quarter's routing (2026-09-16).
 */
function nearestNeighbour(matrix: DurationMatrix, stops: readonly number[]): number[] {
  const remaining = new Set(stops);
  const order: number[] = [];
  let current = 0;

  while (remaining.size) {
    let best: number | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (const candidate of remaining) {
      const cost = matrix[current]?.[candidate] ?? Number.POSITIVE_INFINITY;
      if (cost < bestCost) {
        bestCost = cost;
        best = candidate;
      }
    }
    if (best === null) {
      order.push(...remaining);
      break;
    }
    order.push(best);
    remaining.delete(best);
    current = best;
  }

  return order;
}

/**
 * Reverse segments while that shortens the path.
 *
 * Plain 2-opt on an open path rather than a tour: there is no return leg, so a
 * reversal changes the two edges at the segment's ends and nothing else. Runs
 * to a fixed point, which for the sizes this ever sees is a handful of passes.
 */
function twoOpt(matrix: DurationMatrix, initial: readonly number[]): number[] {
  let best = [...initial];
  let bestCost = routeDuration(matrix, best);
  let improved = true;

  while (improved) {
    improved = false;
    for (let i = 0; i < best.length - 1; i += 1) {
      for (let j = i + 1; j < best.length; j += 1) {
        const candidate = [
          ...best.slice(0, i),
          ...best.slice(i, j + 1).reverse(),
          ...best.slice(j + 1),
        ];
        const cost = routeDuration(matrix, candidate);
        if (cost < bestCost - 1e-9) {
          best = candidate;
          bestCost = cost;
          improved = true;
        }
      }
    }
  }

  return best;
}

/**
 * The order to visit the stops in, starting from the technician's position.
 *
 * Returns indices into the matrix (`1..n`), never including the origin. Exact
 * up to `MAX_EXACT_STOPS` because the real sizes are small and an exact answer
 * costs nothing; nearest-neighbour refined by 2-opt beyond that.
 *
 * This is a shortest **path**, not a tour: it does not come back. Nothing in
 * the system knows where a technician goes at the end of the day, and assuming
 * they return to the first property would optimise for a journey nobody makes.
 */
export function shortestRouteOrder(matrix: DurationMatrix): number[] {
  const stops = Array.from({ length: Math.max(0, matrix.length - 1) }, (_, index) => index + 1);
  if (stops.length <= 1) return stops;

  if (stops.length <= MAX_EXACT_STOPS) return exactRouteOrder(matrix, stops.length);

  return twoOpt(matrix, nearestNeighbour(matrix, stops));
}

/**
 * The order to visit the stops in when the day starts at whichever comes first.
 *
 * A planned benefit-package day that does not start at the office -- a trip's
 * later days, which start where the trip is -- starts at its first job, so the
 * best order is the shortest path through the stops from *any* of them. Takes a
 * matrix of the stops alone and returns indices into it (`0..n-1`).
 *
 * The solver above wants an origin, so it is given one that costs nothing to
 * leave: every first stop is then equally cheap to reach and only the drive
 * between stops decides. Beyond `MAX_EXACT_STOPS` a single nearest-neighbour
 * start would always begin at the first stop listed, so every start is tried
 * and the shortest refined path wins.
 */
export function shortestOpenPathOrder(matrix: DurationMatrix): number[] {
  const size = matrix.length;
  if (size <= 1) return size === 1 ? [0] : [];

  const freeStart = [
    Array.from({ length: size + 1 }, () => 0),
    ...matrix.map((row) => [0, ...row]),
  ];
  if (size <= MAX_EXACT_STOPS) return shortestRouteOrder(freeStart).map((index) => index - 1);

  let best: number[] = [];
  let bestCost = Number.POSITIVE_INFINITY;
  for (let first = 1; first <= size; first += 1) {
    const rest = Array.from({ length: size }, (_, index) => index + 1).filter((stop) => stop !== first);
    const start = [first, ...nearestNeighbourFrom(freeStart, first, rest)];
    const refined = twoOpt(freeStart, start);
    const cost = routeDuration(freeStart, refined);
    if (cost < bestCost) {
      bestCost = cost;
      best = refined;
    }
  }
  return best.map((index) => index - 1);
}

function nearestNeighbourFrom(matrix: DurationMatrix, from: number, stops: readonly number[]): number[] {
  const remaining = new Set(stops);
  const order: number[] = [];
  let current = from;
  while (remaining.size) {
    let next: number | null = null;
    let nextCost = Number.POSITIVE_INFINITY;
    for (const candidate of remaining) {
      const cost = matrix[current]?.[candidate] ?? Number.POSITIVE_INFINITY;
      if (next === null || cost < nextCost) {
        nextCost = cost;
        next = candidate;
      }
    }
    order.push(next!);
    remaining.delete(next!);
    current = next!;
  }
  return order;
}

/** Mean Earth radius, in metres. */
const EARTH_RADIUS_M = 6_371_008.8;

/**
 * Straight-line distance over the Earth's surface, in metres.
 *
 * A real, exact quantity -- unlike a flight time, which needs airports,
 * schedules and connections we do not have. When a technician cannot be routed
 * to a property by road, this is the most that can honestly be said about how
 * far away they are, and it is what the console shows rather than an invented
 * duration.
 *
 * Haversine rather than the spherical law of cosines: the latter loses
 * precision for short distances through floating point, and short distances are
 * the common case everywhere else this might get reused.
 */
export function haversineMeters(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

  const lat1 = toRadians(from.latitude);
  const lat2 = toRadians(to.latitude);
  const deltaLat = lat2 - lat1;
  const deltaLon = toRadians(to.longitude - from.longitude);

  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Statuses that mean the technician has been and done the visit.
 *
 * Everything from submission on: the office's review states, and completion.
 * Kept on the day rather than dropped, so the map's list reads as a history
 * of the day and not only as what is left of it.
 */
export const FINISHED_INSPECTION_STATUSES = [
  'TECHNICIAN_SUBMITTED',
  'PROCESSING',
  'REVIEW_REQUIRED',
  'UNDER_REVIEW',
  'TBD',
  'COMPLETED',
] as const;

/** Whether a stop is one already finished. Unknown or missing status is not. */
export function isFinishedStatus(status: string | null | undefined): boolean {
  return (FINISHED_INSPECTION_STATUSES as readonly string[]).includes(status ?? '');
}

export interface RouteStop {
  inspectionId: string;
  propertyId: string;
  propertyName: string;
  addressLine1: string;
  city: string;
  latitude: number;
  longitude: number;
}

export interface RouteLeg {
  /** Null on the first leg, which starts from the technician rather than a stop. */
  fromStopId: string | null;
  toStopId: string;
  distanceMeters: number;
  durationSeconds: number;
}

/**
 * Which router timed a drawn route. See `TechnicianRoute.source`.
 *
 * The three are not interchangeable and the difference is worth carrying:
 * Google's times include traffic, and the other two are free-flow -- the road
 * network at its speed limits. Mapbox is free-flow because it is asked for
 * `driving` rather than `driving-traffic`: a plan for November should not be
 * shaped by whatever a Tuesday afternoon on I-45 happens to look like, and a
 * quarter rebuilt twice should come back the same.
 *
 * ## Adding one is a change to every installed phone
 *
 * The phone's schema named two of these. `MAPBOX_FREE_FLOW` was added here and
 * the server began sending it; every handset refused the whole route over the
 * one unknown word, and from 2026-11-06 no technician had a day route on the
 * phone (834 logged errors by 2026-12-04). So the list is a value, not only a
 * type: the phone's tests parse a route with every member, and the server's
 * test checks each one reaches a phone as a value installed builds accept.
 */
export const ROUTE_TIMING_SOURCES = ['GOOGLE_TRAFFIC', 'OSRM_FREE_FLOW', 'MAPBOX_FREE_FLOW'] as const;

export type RouteTimingSource = (typeof ROUTE_TIMING_SOURCES)[number];

/**
 * A technician's day, in the order it should be driven.
 *
 * `unroutable` is carried rather than dropped. A property that never geocoded
 * cannot be routed to, and silently omitting it would turn "you have five
 * inspections" into a route of four with nothing to say why — the one failure
 * mode here that nobody would report.
 */
export interface TechnicianRoute {
  technicianId: string;
  /**
   * Where the route starts, and when that position was true.
   *
   * `recordedAt` is null for the office, which is where the day starts rather
   * than where somebody was at a moment.
   */
  origin: { latitude: number; longitude: number; recordedAt: string | null } | null;
  /**
   * Which kind of starting point the route was drawn from.
   *
   * Carried so the console can say so. A route from the office and a route
   * from where they are standing are different claims, and drawing them
   * identically invites a dispatcher to act on the wrong one.
   */
  originKind: RouteOriginKind | null;
  stops: RouteStop[];
  legs: RouteLeg[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  unroutable: {
    inspectionId: string;
    propertyName: string;
    /**
     * `NO_COORDINATES` never geocoded. `OUTSIDE_SERVICE_AREA` has a coordinate
     * that no road in the routing extract is near -- an address geocoded into
     * open water, or one outside the region the extract covers at all.
     */
    reason: 'NO_COORDINATES' | 'OUTSIDE_SERVICE_AREA';
  }[];
  /**
   * The technician's position exists but is nowhere near a road we can route on.
   *
   * Distinct from `origin: null`, which means no handset has reported at all.
   * Here a position was reported and had to be refused, so the panel can say
   * why the day has no suggested order instead of showing nothing.
   *
   * This exists because OSRM does **not** refuse such a point on its own. Given
   * a coordinate outside its extract it snaps to the nearest road it does know,
   * however far away, and answers `code: Ok`. A position in the Philippines was
   * silently moved to a road in east Texas and reported as a four-hour drive to
   * Houston -- a route that looked entirely plausible and was wholly invented.
   */
  originOutsideServiceArea: boolean;
  /**
   * The straight line to the nearest stop, when no road route is possible.
   *
   * Present only alongside `originOutsideServiceArea`, and deliberately holds
   * **no duration**. A flight time needs airports, schedules and connections
   * none of which this system has; deriving one from distance would be off by
   * hours and would hide every layover. Distance over the ground is a fact.
   * "How long will it take" is not one we can answer yet.
   */
  airTravel: {
    inspectionId: string;
    distanceMeters: number;
  } | null;
  /**
   * The drive itself, as `[latitude, longitude]` along the road.
   *
   * **Latitude first**, flipped from what OSRM returns. OSRM speaks
   * `lon,lat`; Leaflet, and every coordinate elsewhere in this system, is
   * `lat,lng`. Passing OSRM's order straight through draws a line through the
   * Indian Ocean, which is the same axis mistake the Census geocoder invites in
   * the opposite direction -- so the flip happens once, at the edge, and is
   * tested.
   *
   * Empty when the route could not be drawn. The stops and legs may still be
   * present: knowing the order and the times is useful without the line.
   */
  geometry: [number, number][];
  /**
   * The day so far: the stops already finished, in the order they were
   * finished, and the drive through them from the office.
   *
   * `geometry` is empty with fewer than two points to join, or when it could
   * not be drawn; the stops are still there to mark. The map draws this grey
   * under the orange line of what is left.
   */
  history: { stops: RouteStop[]; geometry: [number, number][] };
  /**
   * Which router timed the drive, or null when nothing was drawn.
   *
   * `GOOGLE_TRAFFIC` is timed against the traffic on the roads when the route
   * was drawn. `OSRM_FREE_FLOW` is the fallback, used when Google is not
   * configured or does not answer: the road network's speed limits with no
   * traffic data, which is optimistic in Houston at five o'clock -- so every
   * surface that shows those times must say so.
   *
   * This replaced `estimated: true`, which described the free-flow router on
   * every route long after Google had become the one answering. The caveat it
   * drove, "without traffic", was false on every route production drew.
   */
  source: RouteTimingSource | null;
}

/**
 * Who is working today, and which properties are theirs.
 *
 * Deliberately only ids and a name. The console already holds every position
 * and every property for its map, so sending those again would be a second
 * copy to disagree with the first -- the panel joins what it has rather than
 * being told twice.
 *
 * `buildingIds` point at `propertyware_buildings`, the same table the map
 * draws. A real inspection carries that id; `Property` rows exist only where
 * the inspection workflow happened to create one, so matching on those would
 * highlight almost nothing.
 */
/** One inspection on somebody's day, as the console panel lists it. */
export interface AssignedStop {
  inspectionId: string;
  /**
   * The map marker this stop belongs to, or null when the inspection has no
   * synced building.
   *
   * Nullable rather than filtered out: the technician still has to go, and a
   * stop that cannot be highlighted is worth showing in the list with nothing
   * to click. Dropping it would make the panel disagree with the workload.
   */
  buildingId: string | null;
  propertyName: string;
  inspectionType: string;
  status: string;
  /**
   * ISO 8601. When a finished stop was submitted or completed; null for one
   * still to do. Orders the day's history.
   */
  finishedAt: string | null;
  /**
   * ISO 8601. When the technician started the inspection in the app, and when
   * they submitted it. Null when that has not happened -- or never happened in
   * the app, for an inspection Jobber closed.
   *
   * The actual time of a visit, which the location trail can only estimate:
   * it goes quiet whenever a phone stops reporting, and on 14 September it
   * called a day of ten visits "1 min driving". Optional so a console built
   * before this still reads the response.
   */
  startedAt?: string | null;
  submittedAt?: string | null;
  /**
   * Whether taking this visit off the technician's day from the map would
   * stick (the office, 2026-10-02: an "x" on each visit in the roster).
   *
   * Decided by the API because the console cannot see the half that matters:
   * a Jobber visit whose console edits are not sent to Jobber is put back on
   * the technician by the next sync, so the "x" would quietly undo itself.
   * Optional so a console built before this still reads the response.
   */
  removable?: boolean;
  /** Why not, when `removable` is false: already started, or a Jobber visit Jobber would put back. */
  notRemovableBecause?: 'STARTED' | 'FINISHED' | 'JOBBER_EDITS_OFF' | null;
}

/**
 * A visit Jobber has on somebody's day that is not one of their stops here.
 *
 * The office, 2026-12-03: Jobber had six visits on one technician's day and
 * the map showed two. Turnovers, maintenance work orders and sign placements
 * are never imported as inspections, and a visit whose inspection sits on
 * another day or with another person here was not his either -- so the map
 * hid most of where he actually went. These are listed beside the stops,
 * from what the sync last stored: nothing asks Jobber, and none of them joins
 * the drawn route, which is billed per point.
 */
export interface JobberOnlyStop {
  jobberVisitId: string;
  /** The inspection here the visit is linked to, or null when it has none. */
  inspectionId: string | null;
  /** The map marker, or null when the Jobber property is not linked to one. */
  buildingId: string | null;
  propertyName: string;
  /** Jobber's title for the visit. */
  title: string | null;
  jobNumber: string | null;
  /** Completed in Jobber. */
  completed: boolean;
  /** Why it is not on their day here, in words. */
  why: string;
}

export interface TechnicianAssignments {
  technicianId: string;
  displayName: string;
  stops: AssignedStop[];
  /**
   * Jobber's visits for them on the day that are not among `stops`
   * (2026-12-03). Optional so a console built before this still reads the
   * response.
   */
  jobberOnly?: JobberOnlyStop[];
}

/**
 * Where every technician's day starts: the office (2026-10-22).
 *
 * It was each technician's home until the crew started setting out from the
 * office. A route before the day's first fix, the line through the stops
 * already finished, and a planned benefit-package day's first drive all start
 * here. Mapbox's rooftop point for the building.
 */
export const OFFICE: { readonly latitude: number; readonly longitude: number } = {
  latitude: 29.776627,
  longitude: -95.413955,
};

/** The office's address, as the map's "From" pin names it. */
export const OFFICE_ADDRESS = '5225 Katy Fwy, Suite 545, Houston, TX 77007';

/**
 * Where a day's route starts.
 *
 * - `LIVE` — the handset reported in the last few minutes, so this is where
 *   they are.
 * - `LAST_KNOWN` — they have reported today but gone quiet. They are out in the
 *   field somewhere, most likely indoors at a property, and the last place they
 *   were seen is a far better start than the office.
 * - `STARTED_VISIT` — the visit they started in the app and have not handed
 *   in, when no position is fresher than that Start (2026-12-09). A phone that
 *   gives no location still says where its technician is each time they press
 *   Start: the route ahead was drawn from the office for somebody who had been
 *   at their fifth property for twenty minutes.
 * - `FINISHED_VISIT` — the last visit they finished, by Submit in the app or
 *   by completing it in Jobber, when nothing is fresher (2026-12-10). On
 *   production one technician finished a work order 74 km away at 12:51 and
 *   the route still ran from the visit they had started at 9:56; another
 *   finished one at 1:26 and theirs ran from the office.
 * - `OFFICE` — nothing today yet. They have not set off, so the day starts
 *   where the crew sets out from (`OFFICE`).
 */
export type RouteOriginKind = 'LIVE' | 'LAST_KNOWN' | 'STARTED_VISIT' | 'FINISHED_VISIT' | 'OFFICE';

/** The visit under way by the app: started, not handed in, and placed on the map. */
export interface StartedVisit {
  inspectionId: string;
  latitude: number;
  longitude: number;
  /** ISO 8601. When they pressed Start. */
  startedAt: string;
  /** The property, so a visit finished at the same one later does not move them. */
  placeId?: string | null;
}

/** The last visit of the day they finished, in the app or in Jobber, placed on the map. */
export interface FinishedVisit {
  inspectionId: string;
  latitude: number;
  longitude: number;
  /** ISO 8601. When it was submitted, or completed in Jobber. */
  finishedAt: string;
  placeId?: string | null;
}

/** Which of the day's witnesses last said where somebody was. */
export type PlaceWitness = 'POSITION' | 'STARTED' | 'FINISHED';

/**
 * Which of today's three witnesses to where somebody is spoke last: their
 * newest position, the visit they started and have not handed in, or the
 * last visit they finished (2026-12-10). Times are epoch ms; NaN for one
 * that has nothing to say today.
 *
 * The newest wins, and a position wins a tie: it is a measurement, the other
 * two are paperwork. A visit finished at the property where the open one was
 * started does not move them -- two inspections at one house, one handed in
 * -- so the Start still says where they are.
 *
 * One rule for the route's start, the day's projection and the map's pin, so
 * the three never disagree about where somebody is.
 */
export function newestWitness(witnesses: {
  position: number;
  started: number;
  finished: number;
  /** Whether the finished visit is at the property the open one was started at. */
  finishedWhereStarted?: boolean;
}): PlaceWitness | null {
  const { position, started, finished } = witnesses;
  let app: PlaceWitness | null = null;
  let appAt = Number.NaN;
  if (Number.isFinite(started)) {
    app = 'STARTED';
    appAt = started;
  }
  if (Number.isFinite(finished) && (!app || (finished > appAt && !witnesses.finishedWhereStarted))) {
    app = 'FINISHED';
    appAt = finished;
  }
  if (Number.isFinite(position) && (!app || position >= appAt)) return 'POSITION';
  return app;
}

/**
 * How recent a fix must be to count as where somebody *is*.
 *
 * Five minutes. The tracker delivers every fifteen seconds while moving and the
 * re-arm restores a stopped one within two, so a healthy handset is never quiet
 * this long while travelling. Tighter would flap between live and last-known
 * every time somebody stood still in a hallway; looser would route from a
 * position that stopped being true a while ago.
 */
export const LIVE_POSITION_WITHIN_MS = 5 * 60_000;

/**
 * The starting point for a route.
 *
 * Not "the newest position, however old". That was the previous rule, and it
 * started Monday's route from wherever a phone happened to be at four in the
 * morning on Saturday.
 *
 * Only a fix from **today** can be a live or last-known origin: yesterday's
 * last position describes yesterday. Before the first fix of the day the route
 * starts at the office, where the crew sets out from.
 *
 * Never falls back from a position today to the office. A technician whose
 * phone has gone quiet mid-afternoon inside a property is not at the office,
 * and redrawing their remaining route from there would be confidently wrong.
 *
 * **A visit started in the app counts as a place they are** (`started`), when
 * it is the freshest thing known: later than today's newest position, or on a
 * day with none. A live position still wins -- it is where they are this
 * minute -- and so does a position newer than the Start, because an inspection
 * can sit unsubmitted for hours after its technician has driven away.
 * `inspectionId` says which visit, so a second Start moves the route's start.
 *
 * **So does the last visit they finished** (`finished`, 2026-12-10), by the
 * same rule: when it is newer than the position and the Start. A work order
 * completed in Jobber at 12:51 says where they were at 12:51, and an open
 * Start from 9:56 says less. See `newestWitness`.
 */
export function chooseRouteOrigin(
  latestFix: { latitude: number; longitude: number; recordedAt: string } | null,
  dayStart: Date,
  now: number = Date.now(),
  started: StartedVisit | null = null,
  finished: FinishedVisit | null = null,
): {
  point: { latitude: number; longitude: number; recordedAt: string | null };
  kind: RouteOriginKind;
  /** The visit a `STARTED_VISIT` or `FINISHED_VISIT` start is at; null for every other kind. */
  inspectionId: string | null;
} {
  const today = (at: number) => Number.isFinite(at) && at >= dayStart.getTime() && at <= now;
  const fixAt = latestFix ? Date.parse(latestFix.recordedAt) : Number.NaN;
  const fixToday = today(fixAt);
  const live = fixToday && now - fixAt <= LIVE_POSITION_WITHIN_MS;

  const startedAt = started ? Date.parse(started.startedAt) : Number.NaN;
  const finishedAt = finished ? Date.parse(finished.finishedAt) : Number.NaN;
  const witness = live
    ? 'POSITION'
    : newestWitness({
        position: fixToday ? fixAt : Number.NaN,
        started: today(startedAt) ? startedAt : Number.NaN,
        finished: today(finishedAt) ? finishedAt : Number.NaN,
        finishedWhereStarted: Boolean(started?.placeId && started.placeId === finished?.placeId),
      });

  if (witness === 'STARTED' && started) {
    return {
      point: {
        latitude: started.latitude,
        longitude: started.longitude,
        recordedAt: started.startedAt,
      },
      kind: 'STARTED_VISIT',
      inspectionId: started.inspectionId,
    };
  }

  if (witness === 'FINISHED' && finished) {
    return {
      point: {
        latitude: finished.latitude,
        longitude: finished.longitude,
        recordedAt: finished.finishedAt,
      },
      kind: 'FINISHED_VISIT',
      inspectionId: finished.inspectionId,
    };
  }

  if (latestFix && fixToday) {
    return {
      point: {
        latitude: latestFix.latitude,
        longitude: latestFix.longitude,
        recordedAt: latestFix.recordedAt,
      },
      kind: live ? 'LIVE' : 'LAST_KNOWN',
      inspectionId: null,
    };
  }

  return { point: { ...OFFICE, recordedAt: null }, kind: 'OFFICE', inspectionId: null };
}
