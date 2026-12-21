import type { DayRouteStop, TechnicianDayRoute } from '@/src/repositories/contracts';

/**
 * The one visit Home's map points at (the office, 2026-12-21, with Jobber's
 * home screen: "that map only points to the new visit that technician's
 * assigned thats it").
 *
 * The job already started, when it is among the day's stops; otherwise the
 * first stop of the day's suggested order, which is the next one to drive to.
 * Null when the day has no stop that can be placed on a map: the map is then
 * not drawn at all.
 */
export function nextVisitStop(
  route: Pick<TechnicianDayRoute, 'stops'> | null | undefined,
  startedInspectionIds: readonly string[] = [],
): DayRouteStop | null {
  const stops = (route?.stops ?? []).filter(
    (stop) =>
      Number.isFinite(stop.latitude) &&
      Number.isFinite(stop.longitude) &&
      // 0,0 is what a missing coordinate becomes on its way through a number.
      !(stop.latitude === 0 && stop.longitude === 0),
  );
  return stops.find((stop) => startedInspectionIds.includes(stop.inspectionId)) ?? stops[0] ?? null;
}

/**
 * Street level, a whole number so the tiles are drawn at their own size, and
 * the same for every visit so a pin's tiles are the same tiles each time Home
 * opens: the phone keeps them, and each one not kept is a billed request.
 */
export const NEXT_VISIT_ZOOM = 15;

/** The map's height on Home, in points. With the zoom, what bounds its tiles at six. */
export const NEXT_VISIT_MAP_HEIGHT = 180;
