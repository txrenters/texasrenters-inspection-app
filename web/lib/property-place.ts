import type { AdminProperty, PropertyPosition } from '@texasrenters/shared';

/** A point on the map, in degrees. */
export interface Place {
  latitude: number;
  longitude: number;
}

/**
 * Latitude then longitude, as Google Maps copies them: "29.76043, -95.3698".
 *
 * At least four decimals each, which is about ten metres. Fewer is a street or
 * a neighbourhood, not a house -- and is what the field holds while somebody is
 * still typing, when the pin should not be jumping about.
 */
const TYPED = /^\(?\s*(-?\d{1,3}\.\d{4,})\s*°?\s*[,\s]\s*(-?\d{1,3}\.\d{4,})\s*°?\s*\)?$/;

export function parsePlace(text: string): Place | null {
  const match = TYPED.exec(text.trim());
  return match ? { latitude: Number(match[1]), longitude: Number(match[2]) } : null;
}

/** A place as the field writes it, to the six decimals the server keeps. */
export const placeText = ({ latitude, longitude }: Place) => `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;

/** Houston, when nothing else says where to look. */
const HOUSTON = { latitude: 29.76, longitude: -95.37, zoom: 9 };

const zipOf = (postalCode?: string | null) => postalCode?.trim().slice(0, 5) ?? '';
const cityOf = (city?: string | null) => city?.trim().toLowerCase() ?? '';

function middleOf(places: readonly Place[]): Place {
  const sum = (key: keyof Place) => places.reduce((total, place) => total + place[key], 0) / places.length;
  return { latitude: sum('latitude'), longitude: sum('longitude') };
}

/**
 * Where the map opens for placing a property: on it, where it has a place, and
 * otherwise among our own properties in its ZIP code or its city. Read from the
 * positions the console already holds, so no address is looked up to find it.
 */
export function openingView(
  property: Pick<AdminProperty, 'postalCode' | 'city'>,
  at: Place | null,
  others: readonly PropertyPosition[],
): Place & { zoom: number } {
  if (at) return { ...at, zoom: 17 };
  const zip = zipOf(property.postalCode);
  const nearby = zip ? others.filter((other) => zipOf(other.postalCode) === zip) : [];
  if (nearby.length) return { ...middleOf(nearby), zoom: 13 };
  const city = cityOf(property.city);
  const inCity = city ? others.filter((other) => cityOf(other.city) === city) : [];
  if (inCity.length) return { ...middleOf(inCity), zoom: 11 };
  return HOUSTON;
}
