import * as Location from 'expo-location';

export interface LastPlace {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
}

/**
 * Where the phone last knew it was, for a press on a visit's clock (the
 * office, 2026-12-21: "can we able to fetch the data of the tech once they
 * start start timing?").
 *
 * Never asks for permission and never waits on a new fix: a technician
 * pressing Start or Pause is not kept waiting for the GPS. It answers what the
 * phone already holds from the last few minutes, or nothing, and the press
 * goes without a place.
 */
export async function lastPlace(maxAgeMs = 5 * 60_000): Promise<LastPlace | undefined> {
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) return undefined;
    const fix = await Location.getLastKnownPositionAsync({ maxAge: maxAgeMs });
    if (!fix) return undefined;
    const accuracy = fix.coords.accuracy;
    return {
      latitude: fix.coords.latitude,
      longitude: fix.coords.longitude,
      ...(typeof accuracy === 'number' && Number.isFinite(accuracy) ? { accuracyMeters: Math.min(100000, Math.max(0, Math.round(accuracy))) } : {}),
    };
  } catch {
    return undefined;
  }
}
