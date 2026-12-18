/**
 * What Mapbox bills this app for, each on its own meter (the office,
 * 2026-12-18: "add monthly cap on the mapbox so we will not go beyond 20$").
 *
 * - `matrix`: one per pair of points asked about, so n² for n stops.
 * - `directions`: one per road route of up to 25 stops.
 * - `map-loads`: one per map opened in the console.
 */
export const MAPBOX_METRICS = ['matrix', 'directions', 'map-loads'] as const;
export type MapboxMetric = (typeof MAPBOX_METRICS)[number];

/** The most one request may take from the month: a whole 25-stop table. */
export const MAPBOX_MAX_SPEND = 625;

/** The console asking for part of the month before it asks Mapbox itself. */
export interface MapboxSpendRequest {
  metric: MapboxMetric;
  amount: number;
}

/** False once the month's share is gone: Mapbox must not be asked. */
export interface MapboxSpendAnswer {
  allowed: boolean;
}
