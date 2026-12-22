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

/** Turns a stretch of the way round while doing so shortens it (2-opt), until nothing does. */
function untangled(way: OrderedStop[]): OrderedStop[] {
  let best = way;
  let bestMeters = routeMeters(best);
  let improved = true;
  while (improved) {
    improved = false;
    for (let from = 0; from < best.length - 1; from += 1) {
      for (let to = from + 1; to < best.length; to += 1) {
        const tried = [...best.slice(0, from), ...best.slice(from, to + 1).reverse(), ...best.slice(to + 1)];
        const meters = routeMeters(tried);
        if (meters < bestMeters) {
          best = tried;
          bestMeters = meters;
          improved = true;
        }
      }
    }
  }
  return best;
}

/**
 * The stops in the shortest order found: from each as a first stop, nearest
 * first, then untangled; the shortest of those. A day has a handful of stops,
 * so this is a few thousand additions. The same stops in any order give the
 * same answer: they are sorted by id before anything is tried.
 */
export function orderStops(stops: readonly OrderedStop[]): OrderedStop[] {
  const sorted = [...stops].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length < 3) return sorted;
  let best = sorted;
  let bestMeters = Infinity;
  sorted.forEach((_, start) => {
    const way = untangled(nearestFirst(sorted, start));
    const meters = routeMeters(way);
    if (meters < bestMeters) {
      best = way;
      bestMeters = meters;
    }
  });
  return best;
}
