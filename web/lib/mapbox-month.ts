import type { MapboxMetric, MapboxSpendAnswer, MapboxSpendRequest } from '@texasrenters/shared';

import { api } from './api';

/**
 * The month's cap on Mapbox, for the calls this browser makes itself (the
 * office, 2026-12-18: "add monthly cap on the mapbox so we will not go beyond
 * 20$").
 *
 * The console's maps, the Group maker's road routes and its drive times go
 * straight from here to Mapbox with the public token, so the server never sees
 * them to count. Each asks the server first instead, and both sides draw on one
 * count for the month. `daily-allowance.ts` is one browser's day; this is
 * everybody's month.
 */

/** Takes `amount` from the month; false when it is spent. Throws when the server cannot be asked. */
export async function takeFromMapboxMonth(metric: MapboxMetric, amount: number): Promise<boolean> {
  const request: MapboxSpendRequest = { metric, amount };
  const answer = await api<MapboxSpendAnswer>('/api/v1/admin/mapbox-usage', {
    method: 'POST',
    body: JSON.stringify(request),
  });
  return answer.allowed;
}

/** What stands where a map would be once the month's map loads are spent. */
export const MAPS_PAUSED_FOR_THE_MONTH =
  'Maps are paused until next month, to keep the Mapbox bill down. Everything else on this page still works.';

const thisMonth = () => new Date().toISOString().slice(0, 7);

/** The month this page was last told its maps are spent in. Kept until a reload, which asks again. */
let mapsRefusedIn = '';

/** Whether this page already knows not to open another map. */
export const mapsPaused = () => mapsRefusedIn === thisMonth();

/**
 * Counts a map that has just opened; false when it should be taken down.
 *
 * After it opens rather than before, so no map waits on a request: the ceiling
 * leaves 5,000 free loads for the maps opened before they were told. A count
 * that could not be sent leaves the map up -- with the server out of reach
 * nobody is opening maps by the thousand, and a blank map would be the only
 * thing on the page saying so.
 */
export async function countMapLoad(): Promise<boolean> {
  try {
    if (await takeFromMapboxMonth('map-loads', 1)) return true;
  } catch {
    return true;
  }
  mapsRefusedIn = thisMonth();
  return false;
}
