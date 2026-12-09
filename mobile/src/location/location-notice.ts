import { isWithinOfficeHours, MAX_USEFUL_ACCURACY_M, OFFICE_HOURS_TEXT } from '@texasrenters/shared';

/**
 * Telling the technician, on the Home screen, when the office cannot see them.
 *
 * The arrow, the speed and the heading on the office's map all come from the
 * phone. On 2026-12-08 the one technician "online" had the app open on a phone
 * that allows no location, and the only sign of it on the phone was one line
 * in the Settings tab. An iPhone asks about location once; after a "no" the
 * app can never ask again, so the phone itself has to say so.
 *
 * Shown only when location would otherwise be shared (office hours on a
 * working day), gone by itself as soon as the phone can send a position, and
 * never dismissable. Worded as what is and where to change it, never which
 * answer to pick: App Review turns down copy that steers a permission choice
 * (guideline 5.1.1(iv)), the same rule the Settings tab's location row keeps.
 */

export type LocationNoticeKind = 'LOCATION_OFF' | 'APPROXIMATE_ONLY';

export interface LocationNotice {
  kind: LocationNoticeKind;
  title: string;
  body: string;
  footer: string;
}

/** What the phone says about its own location, read without asking the technician anything. */
export interface LocationReading {
  permission: 'GRANTED' | 'DENIED' | 'UNDETERMINED';
  /**
   * Whether only an approximate position is allowed, where the phone says so:
   * Android does. An iPhone's location library does not report its Precise
   * Location switch, so there it is `null` and the position below decides.
   */
  approximateOnly: boolean | null;
  /** The newest position the phone holds: how rough it is, and when it was taken. */
  lastPosition: { accuracyMeters: number | null; at: number } | null;
}

/**
 * How recent a position has to be to say anything about now. Half an hour: an
 * iPhone allowed only an approximate position is given one a few times an hour.
 */
export const POSITION_SPEAKS_FOR_NOW_MS = 30 * 60_000;

const FOOTER = `Location is only ever shared ${OFFICE_HOURS_TEXT}.`;

const NOTICES: Record<LocationNoticeKind, LocationNotice> = {
  LOCATION_OFF: {
    kind: 'LOCATION_OFF',
    title: 'Location is off for this app',
    body: 'Your position is not reaching the office, so dispatch cannot see you on the map.',
    footer: FOOTER,
  },
  APPROXIMATE_ONLY: {
    kind: 'APPROXIMATE_ONLY',
    title: 'Precise Location is off',
    body: 'The phone gives only an approximate position. It is too rough for the map, so none is sent to the office.',
    footer: FOOTER,
  },
};

/**
 * Too rough for the map, by the rule the phone's queue and the API already
 * apply: a position rougher than `MAX_USEFUL_ACCURACY_M` is never sent.
 */
function tooRough(reading: LocationReading, now: number) {
  const position = reading.lastPosition;
  if (!position || position.accuracyMeters === null) return false;
  if (now - position.at > POSITION_SPEAKS_FOR_NOW_MS) return false;
  return position.accuracyMeters > MAX_USEFUL_ACCURACY_M;
}

export function locationNotice(reading: LocationReading | null, now: number): LocationNotice | null {
  if (!reading || !isWithinOfficeHours(now)) return null;
  if (reading.permission === 'DENIED') return NOTICES.LOCATION_OFF;
  // Never asked, or an iPhone's "Allow Once" run out: the app asks again when
  // it starts recording, and Settings has no switch to change until it has.
  if (reading.permission !== 'GRANTED') return null;
  if (reading.approximateOnly === true) return NOTICES.APPROXIMATE_ONLY;
  if (reading.approximateOnly === null && tooRough(reading, now)) return NOTICES.APPROXIMATE_ONLY;
  return null;
}

/** The parts of the location library's answers this reads, so the mapping can be tested without it. */
export interface PermissionAnswer {
  granted: boolean;
  status: string;
  android?: { accuracy: 'fine' | 'coarse' | 'none' };
}

export interface PositionAnswer {
  coords: { accuracy: number | null };
  timestamp: number;
}

export function readingFrom(
  permission: PermissionAnswer,
  position: PositionAnswer | null,
  platform: string,
): LocationReading {
  return {
    permission: permission.granted ? 'GRANTED' : permission.status === 'undetermined' ? 'UNDETERMINED' : 'DENIED',
    approximateOnly: platform === 'android' && permission.android ? permission.android.accuracy === 'coarse' : null,
    lastPosition: position
      ? { accuracyMeters: position.coords.accuracy ?? null, at: position.timestamp }
      : null,
  };
}
