/**
 * Putting properties on a map.
 *
 * The system stores addresses, not coordinates — Propertyware sends none, and
 * an address is a string, not a place. Turning one into the other is a lookup
 * against an external service, so the rules about *when* that is worth doing,
 * and how much the answer should be trusted, live here where both the backend
 * that performs it and the console that draws it can agree on them.
 */

/**
 * How the coordinate was arrived at.
 *
 * Recorded because these are very different claims. A street match is a
 * statement about a house; a postcode centroid is a statement about a
 * neighbourhood that happens to be shaped like a point. Drawing them the same
 * way would have the map assert something nobody knows, so the precision
 * travels with the point and the console decides how to show it.
 */
export type GeocodePrecision = 'ROOFTOP' | 'INTERPOLATED' | 'CENTROID';

/** Precisions good enough to draw as "this is the property". */
export const TRUSTWORTHY_PRECISIONS: readonly GeocodePrecision[] = ['ROOFTOP', 'INTERPOLATED'];

/**
 * Best to worst. A roof is a place; a centroid is an area with a pin in it.
 *
 * Ranked rather than merely enumerated because the ordering is load-bearing:
 * re-geocoding an address that already has a coordinate is only an improvement
 * if the answer is at least as precise, and nothing enforced that until a
 * backfill proved it.
 */
const PRECISION_RANK: Record<GeocodePrecision, number> = {
  ROOFTOP: 3,
  INTERPOLATED: 2,
  CENTROID: 1,
};

/**
 * Whether a new answer is worth writing over the one already stored.
 *
 * A real incident, on 2026-09-12. A backfill moved every building from the
 * Census geocoder to Google, and for one address in Richmond Google could
 * not find the street and returned the *area centroid*
 * with `location_type: APPROXIMATE`. The backfill wrote it, because it accepted
 * any answer Google gave. The pin moved **7.2 kilometres**, from a Census match
 * on the right street to the middle of Richmond, and that is strictly worse
 * than what it replaced.
 *
 * No stored precision means no coordinate worth keeping, so anything wins:
 * a property placed approximately is on the map, and one placed nowhere is not.
 */
export function isWorthReplacing(
  next: GeocodePrecision,
  current: GeocodePrecision | null | undefined,
): boolean {
  if (!current) return true;
  return PRECISION_RANK[next] >= PRECISION_RANK[current];
}

export interface GeocodableAddress {
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
}

/**
 * The address as one line, in the form a geocoder expects.
 *
 * The ZIP+4 suffix is dropped: the extra four digits identify a delivery
 * point, not a location, and geocoders match *worse* with them attached than
 * without. Whitespace is collapsed because Propertyware data is hand-entered
 * and double spaces are common.
 */
export function geocodableAddress(property: GeocodableAddress): string {
  const postalCode = property.postalCode.trim().split('-')[0] ?? '';
  return [property.addressLine1, property.city, `${property.state} ${postalCode}`.trim()]
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join(', ');
}

export interface GeocodedProperty extends GeocodableAddress {
  latitude: number | null;
  longitude: number | null;
  geocodedFor: string | null;
}

/**
 * Whether this property still needs looking up.
 *
 * True when it has never been geocoded, and *also* when its address no longer
 * matches the one the coordinate came from. The second case is the one that
 * matters: a property whose address was corrected would otherwise keep its old
 * pin for ever, and a pin in the wrong place is worse than no pin at all —
 * it sends somebody to the wrong door with confidence.
 */
export function needsGeocoding(property: GeocodedProperty): boolean {
  if (property.latitude === null || property.longitude === null) return true;
  return property.geocodedFor !== geocodableAddress(property);
}

/**
 * Where a position given by hand may be: a box round Texas.
 *
 * Every property is in the state, some two hundred kilometres from the others,
 * so nothing tighter would hold. What it catches is the slip that puts a pin
 * in another country: a minus sign left off, or the two numbers swapped.
 */
export const PROPERTY_AREA = { south: 25.84, north: 36.5, west: -106.65, east: -93.51 } as const;

const inPropertyArea = (latitude: number, longitude: number) =>
  latitude >= PROPERTY_AREA.south &&
  latitude <= PROPERTY_AREA.north &&
  longitude >= PROPERTY_AREA.west &&
  longitude <= PROPERTY_AREA.east;

/**
 * Why a position cannot be a property's, or null when it can.
 *
 * The sentence to read, as `geofenceRadiusProblem` gives: the console refuses
 * it while it is being typed, and the server refuses it again.
 */
export function propertyPositionProblem(latitude: number, longitude: number): string | null {
  if (inPropertyArea(latitude, longitude)) return null;
  if (inPropertyArea(latitude, -longitude))
    return 'That is outside Texas: the longitude needs its minus sign, as in 29.7604, -95.3698.';
  if (inPropertyArea(longitude, latitude))
    return 'That is outside Texas: the numbers are the wrong way round. Latitude comes first, as in 29.7604, -95.3698.';
  return 'That is outside Texas, where every property is.';
}

/**
 * A property as the map receives it.
 *
 * Coordinates are numbers because the API converts them at its edge: the
 * columns are decimals, and a Prisma `Decimal` serialises to a string through
 * JSON, which a map cannot plot.
 */
export interface PropertyPosition {
  id: string;
  name: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  geocodePrecision: GeocodePrecision | null;

  /**
   * How close a technician has to be for the time to count as on site.
   *
   * Travels with the pin because the two are read together and mean nothing
   * apart: a radius is a statement about a point, and the console draws them as
   * one shape. `SEGMENT_DEFAULTS` where the office has not set its own, so every
   * property has an answer and none of them is null.
   */
  enterRadiusMeters: number;
  exitRadiusMeters: number;

  /**
   * True where the office has moved the centre off the geocoder's pin.
   *
   * Worth saying on the map rather than leaving to be inferred. Five of 589
   * active properties are not rooftop-geocoded, and a circle drawn somewhere
   * other than the building is a correction somebody made rather than a
   * coordinate the geocoder produced.
   */
  geofenceMoved: boolean;

  /**
   * True for a demo property the console created, rather than a managed home.
   *
   * Derived from `sourceSystem` rather than carrying it, because this contract
   * is already a shape the map needs rather than a mirror of the record —
   * `geofenceMoved` is computed the same way. The map has to say it: a pin on a
   * fictional address in the middle of the service area, indistinguishable from
   * the 570 around it, is a property somebody will route a technician to.
   */
  isDemo: boolean;

  /**
   * The zone its tenancies are filed under, as the tenant report writes it
   * ("1", "Zone 3"); null where none says. For each zone's ground on the map.
   */
  zone?: string | null;

  /**
   * On the benefit package: one of its active tenancies is enrolled. Absent for
   * a reader without `planning:read`, which is not the same as no.
   */
  tbpEnrolled?: boolean;

  /**
   * Its group in the office's active group template, so every map draws it in
   * the colour the Group maker does (the office, 2026-10-01). Null when it is in
   * none; absent for a reader without `planning:read`.
   */
  tbpGroup?: { position: number; name: string; color: string } | null;
}
