import type { TechnicianDayRoute } from '../repositories/contracts';

/**
 * What a route's drive times are, in a few words, or null when that is unknown.
 *
 * Google times the drive against traffic. Mapbox (asked for `driving`, not
 * `driving-traffic`) and OSRM have no traffic data and describe an empty road
 * at the speed limit. The summary used to say "does not account for traffic"
 * under every route -- including every one Google had timed with it. Null for
 * a server too old to say which it used, or naming a router this build does
 * not know, because guessing either way would be a claim.
 *
 * A `switch` with no default on purpose: a router added to `RouteTimingSource`
 * in `shared/` does not typecheck here until it has a caption.
 */
export function routeTimingNote(source: TechnicianDayRoute['source']): string | null {
  if (!source) return null;
  switch (source) {
    case 'GOOGLE_TRAFFIC':
      return 'Includes traffic.';
    case 'MAPBOX_FREE_FLOW':
    case 'OSRM_FREE_FLOW':
      return 'Estimate. Does not account for traffic.';
  }
}
