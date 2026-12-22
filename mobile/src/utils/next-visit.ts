import type { Inspection } from '@/src/domain/models';
import type { TechnicianDayRoute } from '@/src/repositories/contracts';

/**
 * Home's map and the visits it can point at (the office, 2026-12-21, with
 * Jobber's home screen: "that map only points to the new visit that
 * technician's assigned thats it", then "in upcoming can we make it like swipe
 * to right if there is multiple visit? then the map responses to it").
 */

/** A point on the map, as the day's route and a job's property both carry it. */
export interface VisitPlace {
  latitude: number;
  longitude: number;
}

/** A pair of numbers that is a place: not missing, and not the 0,0 a missing one becomes. */
function placed(latitude: unknown, longitude: unknown): VisitPlace | null {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { latitude, longitude };
}

/**
 * The visits Home swipes through, in the order it shows them: a job already
 * started first, then what is assigned and not started, in the order the
 * server gave (by day). One list, each job once.
 */
export function upcomingVisits(
  started: readonly Inspection[],
  assigned: readonly Inspection[],
): Inspection[] {
  const seen = new Set<string>();
  return [...started, ...assigned].filter((visit) => {
    if (seen.has(visit.id)) return false;
    seen.add(visit.id);
    return true;
  });
}

/**
 * Where a visit is. The job's own property says, from a server that sends it;
 * otherwise the day's route does, for a visit that is one of today's stops.
 * Null when neither can: the map then says so rather than pin the wrong place.
 */
export function visitPlace(
  visit: Pick<Inspection, 'id' | 'property'> | null | undefined,
  route?: Pick<TechnicianDayRoute, 'stops'> | null,
): VisitPlace | null {
  if (!visit) return null;
  const own = placed(visit.property.latitude, visit.property.longitude);
  if (own) return own;
  const stop = route?.stops.find((candidate) => candidate.inspectionId === visit.id);
  return stop ? placed(stop.latitude, stop.longitude) : null;
}

/**
 * Which card a swipe came to rest on. `interval` is one card and the gap after
 * it; the answer never leaves the list, however far the scroll overshoots.
 */
export function settledCard(offset: number, interval: number, count: number): number {
  if (!(interval > 0) || count <= 0 || !Number.isFinite(offset)) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(offset / interval)));
}

/**
 * Street level, a whole number so the tiles are drawn at their own size, and
 * the same for every visit so a pin's tiles are the same tiles each time Home
 * opens: the phone keeps them, and each one not kept is a billed request.
 */
export const NEXT_VISIT_ZOOM = 15;

/** The map's height on Home, in points. With the zoom, what bounds its tiles at six. */
export const NEXT_VISIT_MAP_HEIGHT = 180;
