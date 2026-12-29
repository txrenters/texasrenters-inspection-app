import { haversineMeters } from './route-plan.js';

/**
 * "Optimize route" for a technician's day (the office, 2026-12-22, of what the
 * Schedule lacked beside Jobber; asked what it may cost: "lets use free ... if
 * user request the same like repeat request we can cache right? or save in
 * database"). The day's Anytime visits put in the order that is the shortest
 * way round them.
 *
 * Free: the distance between two homes is the straight line between them,
 * worked out here. No map provider is asked, so nothing is billed and nothing
 * is capped; a road that goes the long way round is not known. The order found
 * is saved, and asking again for the same stops reads what was saved.
 */

export interface OrderedStop {
  id: string;
  latitude: number;
  longitude: number;
}

/** What "Optimize route" answers. */
export interface RouteOrderResult {
  technicianId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** The day's Anytime visits in the order to drive them; one with no place on the map is last. */
  inspectionIds: string[];
  /** How many of them have a place and were put in order. */
  placed: number;
  /** How many have none, and were left at the end. */
  unplaced: number;
  /** The way round the placed ones, in metres, as the crow flies. */
  meters: number;
  /** The same stops were put in order before: this is what was saved then. */
  reused: boolean;
}

/** The length of a way through the stops in the order given, in metres. */
export function routeMeters(stops: readonly OrderedStop[]): number {
  let total = 0;
  for (let index = 1; index < stops.length; index += 1) total += haversineMeters(stops[index - 1]!, stops[index]!);
  return Math.round(total);
}

/** From `start`, always to the nearest stop not yet visited. */
function nearestFirst(stops: readonly OrderedStop[], start: number): OrderedStop[] {
  const left = [...stops];
  const way = left.splice(start, 1);
  while (left.length) {
    const from = way[way.length - 1]!;
    let best = 0;
    let bestMeters = Infinity;
    left.forEach((stop, index) => {
      const meters = haversineMeters(from, stop);
      if (meters < bestMeters) {
        best = index;
        bestMeters = meters;
      }
    });
    way.push(...left.splice(best, 1));
  }
  return way;
}

/**
 * Shortens the way round until nothing more does: a stretch of it is turned
 * (2-opt), or one stop is taken out and put somewhere else along it. Turning
 * alone left a held first stop with the home next door driven last
 * (2026-12-28). A first or last stop that is held stays where it is: nothing
 * turned or moved reaches it.
 */
function untangled(way: OrderedStop[], held: { first: boolean; last: boolean }): OrderedStop[] {
  let best = way;
  let bestMeters = routeMeters(best);
  const start = held.first ? 1 : 0;
  const take = (tried: OrderedStop[]): boolean => {
    const meters = routeMeters(tried);
    if (meters >= bestMeters) return false;
    best = tried;
    bestMeters = meters;
    return true;
  };
  let improved = true;
  while (improved) {
    improved = false;
    const end = best.length - (held.last ? 1 : 0);
    for (let from = start; from < end - 1; from += 1) {
      for (let to = from + 1; to < end; to += 1) {
        if (take([...best.slice(0, from), ...best.slice(from, to + 1).reverse(), ...best.slice(to + 1)])) improved = true;
      }
    }
    for (let from = start; from < end; from += 1) {
      for (let to = start; to < end; to += 1) {
        if (to === from) continue;
        const without = [...best.slice(0, from), ...best.slice(from + 1)];
        if (take([...without.slice(0, to), best[from]!, ...without.slice(to)])) improved = true;
      }
    }
  }
  return best;
}

/** The most stops whose shortest order is found exactly; a longer day is put in a good order, not a proven one. */
export const MOST_EXACT_ROUTE_STOPS = 13;

/**
 * The shortest way through every stop, proven (Held-Karp): the least way
 * through each set of stops ending on each of them, built from the sets one
 * stop smaller. `first` and `last` are the places in `stops` of the ends
 * held, or -1. A day of thirteen is about a million additions.
 */
function exactOrder(stops: readonly OrderedStop[], first: number, last: number): OrderedStop[] {
  const count = stops.length;
  const meters = stops.map((from) => stops.map((to) => haversineMeters(from, to)));
  const sets = 1 << count;
  const full = sets - 1;
  const best = new Float64Array(sets * count).fill(Number.POSITIVE_INFINITY);
  const previous = new Int8Array(sets * count).fill(-1);
  for (let stop = 0; stop < count; stop += 1) if (first < 0 || stop === first) best[(1 << stop) * count + stop] = 0;
  for (let set = 1; set < sets; set += 1) {
    for (let at = 0; at < count; at += 1) {
      const here = best[set * count + at]!;
      if (here === Number.POSITIVE_INFINITY) continue;
      for (let next = 0; next < count; next += 1) {
        if (set & (1 << next)) continue;
        const grown = set | (1 << next);
        // The stop held last is driven to only once every other has been.
        if (next === last && grown !== full) continue;
        const through = here + meters[at]![next]!;
        if (through < best[grown * count + next]!) {
          best[grown * count + next] = through;
          previous[grown * count + next] = at;
        }
      }
    }
  }
  let end = last >= 0 ? last : 0;
  if (last < 0) for (let stop = 1; stop < count; stop += 1) if (best[full * count + stop]! < best[full * count + end]!) end = stop;
  const way: OrderedStop[] = [];
  for (let set = full; end !== -1; ) {
    way.push(stops[end]!);
    const before = previous[set * count + end]!;
    set &= ~(1 << end);
    end = before;
  }
  return way.reverse();
}

/** The stops a day's order starts and ends on, by id, when the office keeps them (2026-12-28). */
export interface RouteEnds {
  first?: string | null;
  last?: string | null;
}

/**
 * The stops in the shortest order. A day of up to thirteen stops gets the
 * order proven shortest; a longer one, the shortest found from each stop as a
 * first one, nearest first, then untangled. The same stops in any order give
 * the same answer: they are sorted by id before anything is tried.
 *
 * With `ends` (Jobber's "Keep first appointment(s) as start of route(s)" and
 * "Keep last appointment(s) as end", the office, 2026-12-28) the stop named
 * first is driven first and the one named last is driven last, and the others
 * are put in the shortest order between them. An id that is none of the stops
 * is not held; one stop named as both is the first.
 */
export function orderStops(stops: readonly OrderedStop[], ends: RouteEnds = {}): OrderedStop[] {
  const sorted = [...stops].sort((a, b) => a.id.localeCompare(b.id));
  const first = ends.first ? sorted.find((stop) => stop.id === ends.first) : undefined;
  const last = ends.last && ends.last !== first?.id ? sorted.find((stop) => stop.id === ends.last) : undefined;
  if (!first && !last) {
    if (sorted.length < 3) return sorted;
  } else if (sorted.length < 3) {
    return [...(first ? [first] : []), ...sorted.filter((stop) => stop !== first && stop !== last), ...(last ? [last] : [])];
  }
  if (sorted.length <= MOST_EXACT_ROUTE_STOPS)
    return exactOrder(sorted, first ? sorted.indexOf(first) : -1, last ? sorted.indexOf(last) : -1);
  const held = { first: Boolean(first), last: Boolean(last) };
  // Everything but a held last stop; a held first one leads it.
  const free = sorted.filter((stop) => stop !== first && stop !== last);
  const toOrder = first ? [first, ...free] : free;
  const starts = first ? [0] : toOrder.map((_, index) => index);
  let best = [...toOrder, ...(last ? [last] : [])];
  let bestMeters = Infinity;
  for (const start of starts) {
    const way = untangled([...nearestFirst(toOrder, start), ...(last ? [last] : [])], held);
    const meters = routeMeters(way);
    if (meters < bestMeters) {
      best = way;
      bestMeters = meters;
    }
  }
  return best;
}

/** One technician's day to put in order, of the several the Schedule's window sends at once (2026-12-28). */
export interface RouteOrderRequest {
  technicianId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** The visit to keep first, and the one to keep last: what is first and last on the Schedule now. */
  keepFirstId?: string | null;
  keepLastId?: string | null;
}

/** The most days of people one press of Optimize puts in order. */
export const MOST_ROUTE_ORDERS = 400;

/** What the Schedule's "Optimize anytime appointments" answers: each day of each person asked, as it now stands. */
export interface RouteOrdersResult {
  routes: RouteOrderResult[];
}
