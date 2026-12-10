import { isWithinOfficeHours } from './office-hours.js';

/**
 * Position reports from a technician's handset.
 *
 * The rules live here rather than in the ingest DTO because they are the same
 * questions the handset should ask before queueing a point at all: sending a
 * fix the server will only reject wastes the one thing a phone in the field is
 * short of, which is signal.
 */

/**
 * How many fixes one request may carry.
 *
 * A handset that has been out of signal for an hour has a lot to say, and
 * asking it to send them one at a time is how a queue never drains. Capped so
 * a single request cannot ask the database for an unbounded write.
 */
export const MAX_LOCATION_BATCH = 200;

/**
 * How far ahead of the server a device's clock may be and still be believed.
 *
 * Phone clocks drift and time zones are set wrongly, so a small tolerance is
 * ordinary. A fix minutes in the future is not drift — it is a wrong clock, and
 * storing it would put a point in a trail before the technician got there.
 */
export const MAX_CLOCK_SKEW_MS = 2 * 60_000;

/**
 * The coarsest fix worth recording, in metres.
 *
 * A phone with no satellites falls back to the cell tower and reports
 * kilometres of uncertainty. Drawing that as a position is the map claiming
 * something nobody knows, so it is dropped at the door rather than stored and
 * filtered later.
 */
export const MAX_USEFUL_ACCURACY_M = 500;

export interface TechnicianLocationFix {
  /**
   * The handset's own id for this fix, so a retried upload is recognisable.
   *
   * The queue has always generated one; it simply never left the device. A
   * batch whose response was lost was sent again and **written** again --
   * production holds fixes stored twice, and one stored three times.
   *
   * Optional on the wire because a queue written by an older build has none,
   * and refusing those would strand every fix a handset was already holding.
   */
  deviceFixId?: string | null;
  latitude: number;
  longitude: number;
  /** ISO 8601, taken from the handset's clock when the fix was made. */
  recordedAt: string;
  accuracyMeters?: number | null;
  batteryPercent?: number | null;
  /**
   * Degrees clockwise from true north, or null when the device will not say.
   *
   * The direction of *travel*, not the direction the handset is pointed --
   * a phone face-up on a passenger seat still reports the car's course. It is
   * only meaningful while moving; a stationary device reports whatever it last
   * saw, or nothing.
   */
  headingDegrees?: number | null;
  /** Metres per second over the ground, or null when the device will not say. */
  speedMetersPerSecond?: number | null;
}

/**
 * What a platform reports when it has no answer, which is not the same as zero.
 *
 * iOS and Android both return `-1` from `coords.heading` and `coords.speed`
 * when the fix carries no course or speed -- a phone standing still, or one
 * whose first fix came from a cell tower. Stored literally that would be a
 * heading of minus one degree and a speed of minus one metre per second: the
 * map would draw an arrow pointing very slightly west of north on somebody
 * sitting in a kitchen, and the trail would say they were reversing.
 *
 * Normalised at both ends. The handset does it before queueing, and the server
 * does it again on arrival, because a queue can hold points written by a build
 * that predates this function.
 */
export function normaliseMotion(fix: {
  headingDegrees?: number | null;
  speedMetersPerSecond?: number | null;
}): { headingDegrees: number | null; speedMetersPerSecond: number | null } {
  const heading = fix.headingDegrees;
  const speed = fix.speedMetersPerSecond;

  return {
    // 360 is north and so is 0; the modulo keeps a device that reports the
    // former from failing a `< 360` bound.
    headingDegrees:
      typeof heading === 'number' && Number.isFinite(heading) && heading >= 0
        ? Math.round(heading % 360)
        : null,
    speedMetersPerSecond:
      typeof speed === 'number' && Number.isFinite(speed) && speed >= 0 ? speed : null,
  };
}

/**
 * Below this, a technician is standing still rather than travelling slowly.
 *
 * 0.5 m/s is a shade over one mile per hour. GPS jitter alone moves a
 * stationary phone by a few metres between fixes, which reads as a low speed
 * in a random direction -- so without a floor the heading arrow on a parked
 * marker spins, which looks like a bug and is worse than showing nothing.
 */
export const MOVING_SPEED_MS = 0.5;

/** Whether this position should be drawn as travelling. */
export function isMoving(position: {
  speedMetersPerSecond?: number | null;
  headingDegrees?: number | null;
}): boolean {
  const { headingDegrees, speedMetersPerSecond } = normaliseMotion(position);
  return (
    headingDegrees !== null &&
    speedMetersPerSecond !== null &&
    speedMetersPerSecond >= MOVING_SPEED_MS
  );
}

export type LocationFixRejection =
  | 'IMPOSSIBLE_COORDINATE'
  | 'UNREADABLE_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'TOO_IMPRECISE'
  | 'OUTSIDE_OFFICE_HOURS';

/**
 * Why this fix cannot be stored, or `null` if it can.
 *
 * Returns the reason rather than a boolean so the caller can say which fixes
 * it dropped and why. A batch that silently loses half its points is the
 * failure mode this whole feature is most likely to have, and it would look
 * exactly like a technician standing still.
 */
export function rejectLocationFix(
  fix: TechnicianLocationFix,
  now = Date.now(),
): LocationFixRejection | null {
  const { latitude, longitude } = fix;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return 'IMPOSSIBLE_COORDINATE';
  if (latitude < -90 || latitude > 90) return 'IMPOSSIBLE_COORDINATE';
  if (longitude < -180 || longitude > 180) return 'IMPOSSIBLE_COORDINATE';

  const recordedAt = Date.parse(fix.recordedAt);
  if (Number.isNaN(recordedAt)) return 'UNREADABLE_TIMESTAMP';
  if (recordedAt > now + MAX_CLOCK_SKEW_MS) return 'FUTURE_TIMESTAMP';

  // Taken on a weekend, a holiday or outside office hours: never sent, never
  // stored. The phone stops recording outside them, and this is the same rule
  // asked of anything already queued and of anything an older build sends.
  if (!isWithinOfficeHours(recordedAt)) return 'OUTSIDE_OFFICE_HOURS';

  // Absent accuracy is accepted: some devices simply do not report it, and
  // refusing those would silently exclude whole handset models.
  if (
    fix.accuracyMeters !== undefined &&
    fix.accuracyMeters !== null &&
    fix.accuracyMeters > MAX_USEFUL_ACCURACY_M
  )
    return 'TOO_IMPRECISE';

  return null;
}

/** The fixes worth sending or storing, in the order they were taken. */
export function usableLocationFixes<T extends TechnicianLocationFix>(
  fixes: readonly T[],
  now = Date.now(),
): T[] {
  return [...fixes]
    .filter((fix) => rejectLocationFix(fix, now) === null)
    .sort((left, right) => Date.parse(left.recordedAt) - Date.parse(right.recordedAt));
}

/**
 * A technician's most recent known position, as the console receives it.
 *
 * Coordinates are numbers here because the API converts them at its edge: the
 * database column is a decimal, and a Prisma `Decimal` serialises to a string
 * through JSON, which a map cannot plot.
 *
 * `recordedAt` is when the handset took the fix. The age of that is the whole
 * story on a map — a position from six hours ago is not a lie, but drawing it
 * the same as one from a minute ago would be — so it travels with the point
 * and the console decides how to show it.
 */
export interface TechnicianPosition {
  id: string;
  technicianId: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  batteryPercent: number | null;
  /** See `TechnicianLocationFix`. Null whenever the handset had no course. */
  headingDegrees: number | null;
  speedMetersPerSecond: number | null;
  recordedAt: string;
  technician: { id: string; displayName: string } | null;
  /**
   * Whether the technician's app is open right now, by its live connection to
   * the server, and when it was last seen.
   *
   * Separate from the fix because the two stop independently. On 14 September
   * Moses's phone stopped recording location at 11:02 while he went on
   * starting and submitting inspections for two and a half hours, and the map
   * called him offline the whole time. Absent on a position pushed over the
   * socket, which says nothing about the app; see `mergeLatestPosition`.
   */
  app?: { connected: boolean; lastSeenAt: string | null } | null;
  /**
   * How the phone says it is recording, as of its last report -- or null
   * when it has not reported since the API started.
   */
  tracking?: ReportedTrackingStatus | null;
  /**
   * Every fix of the upload this position came in, oldest first. On a
   * position pushed over the socket only; absent over HTTP (2026-12-10).
   *
   * The position is the newest of them, and it was all the map ever got. The
   * map draws the driven line on to the marker between fetches of the trail,
   * a minute apart, and with only the newest fix that stretch was one straight
   * line: 1.2 km of it at highway speed on production, across a park where
   * the road curved. With these the line bends where the road does.
   */
  fixes?: LiveFix[];
}

/** A fix as the map's live line needs it: where, when, how sure, and how fast. */
export interface LiveFix {
  latitude: number;
  longitude: number;
  recordedAt: string;
  accuracyMeters: number | null;
  /** The phone's own speed, which tells a drive from a phone wandering indoors. */
  speedMetersPerSecond: number | null;
}

/**
 * How a technician's phone is recording location, in its own words.
 *
 * Sent by the phone when recording starts, when the app comes back to the
 * foreground, and every few minutes while it is open. It exists because a
 * marker that stops moving says nothing about why: recording switched off, a
 * permission refused, an app on an old update, or fixes stuck on the handset
 * all looked the same from the office, and twice a drive went missing with
 * nothing to show which.
 */
export interface TechnicianTrackingStatus {
  /**
   * What is recording right now. `BACKGROUND` keeps going with the app
   * minimised; `FOREGROUND_ONLY` stops when it leaves the screen; `OFF` is
   * nothing.
   */
  recording: 'BACKGROUND' | 'FOREGROUND_ONLY' | 'OFF';
  /**
   * Why recording is not running, when the phone knows. `OFF_HOURS` is the
   * office's rule rather than a fault: outside office hours nothing records.
   */
  stoppedBecause:
    | 'PAUSED'
    | 'FOREGROUND_DENIED'
    | 'UNAVAILABLE'
    | 'UNSUPPORTED'
    | 'OFF_HOURS'
    | null;
  /** "While using the app". */
  foregroundPermission: TrackingPermission;
  /** "All the time" / "Always". */
  backgroundPermission: TrackingPermission;
  /** The phone's location services switch, or null when it would not say. */
  servicesEnabled: boolean | null;
  platform: 'ios' | 'android' | 'other';
  appVersion: string | null;
  /** The over-the-air update the app is running, or null for the embedded one. */
  updateId: string | null;
  /** `active`, `background` or `inactive` at the moment of the report. */
  appState: string | null;
  /** The newest fix the phone recorded, whether or not it has been sent. */
  lastFixAt: string | null;
  /** Fixes recorded and not yet accepted by the API. */
  queuedFixes: number;
}

export type TrackingPermission = 'GRANTED' | 'DENIED' | 'UNDETERMINED' | 'UNKNOWN';

export interface ReportedTrackingStatus extends TechnicianTrackingStatus {
  /** When the API received the report. */
  reportedAt: string;
}

/**
 * How recently a handset must have reported to count as out there now.
 *
 * Thirty minutes, because a technician inside a house with thick walls goes
 * quiet for a while and has not stopped working. Short enough that somebody who
 * finished hours ago is not still shown as live.
 *
 * Here rather than in the map component because two views answer the same
 * question -- the roster list and the markers -- and two thresholds would let
 * the list say online while the pin said otherwise.
 */
export const ONLINE_WITHIN_MS = 30 * 60_000;

export type TechnicianPresence = 'ONLINE' | 'OFFLINE';

/**
 * Whether a technician is reporting now.
 *
 * A missing position is OFFLINE rather than a third state. Somebody assigned
 * work who has never opened the app and somebody who reported this morning and
 * stopped are different stories, but neither is out there now, and a filter
 * offering three answers to a two-answer question is harder to use than the
 * question deserves. The difference is still visible in the row itself, which
 * says "no position reported" rather than a time.
 */
export function presenceOf(
  position: { recordedAt: string; app?: { connected: boolean } | null } | null | undefined,
  now = Date.now(),
): TechnicianPresence {
  if (!position) return 'OFFLINE';
  // The app being open is the stronger evidence. Location recording stops on
  // its own often enough -- the phone kills the task, permissions change --
  // and a technician visibly working is not offline because of it.
  if (position.app?.connected) return 'ONLINE';
  const at = Date.parse(position.recordedAt);
  if (Number.isNaN(at)) return 'OFFLINE';
  return now - at <= ONLINE_WITHIN_MS ? 'ONLINE' : 'OFFLINE';
}

/**
 * A technician's phone, whether or not it has ever sent a position
 * (2026-12-08).
 *
 * Everything the map knew about a phone rode on that technician's last
 * position: whether the app is open, and what the phone says about recording.
 * So somebody whose phone never sent one -- a location permission refused on
 * day one -- was "Offline, no position reported" with the app open in their
 * hand, and the phone's own explanation was thrown away. On Monday 2026-12-07
 * nobody opened the app at all, the day being work orders done in Jobber, and
 * the map had nothing to say but "Offline" for five people.
 *
 * One of these for every technician, so the map can always say which it is.
 */
export interface TechnicianPhone {
  technicianId: string;
  displayName: string;
  /**
   * Whether the app is open now, by its live connection, and when it was last
   * open. `lastSeenAt` is kept across a restart of the API, to within the few
   * minutes between a phone's reports; null means it has not been open since
   * that began to be kept.
   *
   * `lastUsedAt` and `everSignedIn` come from the sign-in records instead
   * (2026-12-09), which go back as far as the account does. `lastSeenAt`
   * began on 2026-12-08, so on a week of work orders done in Jobber every row
   * had nothing to say but "Offline" -- for somebody who last opened the app on
   * Friday and for somebody who had never signed in to it alike.
   *
   * - `lastUsedAt`: when this technician's phone last signed in or renewed
   *   its sign-in. A phone renews on its own while the app runs, in a pocket
   *   too, so this is the phone in touch with the server, not a person looking
   *   at the app. Null when it never has.
   * - `everSignedIn`: false only for an account that has never signed in
   *   anywhere and whose phone has never said anything.
   *
   * Both are absent when the server could not read the records: the console
   * then claims nothing, rather than "never".
   */
  app: {
    connected: boolean;
    lastSeenAt: string | null;
    lastUsedAt?: string | null;
    everSignedIn?: boolean;
  };
  /** The phone's last report of how it records; null when it has never sent one. */
  tracking: ReportedTrackingStatus | null;
}

/**
 * Whether a technician is out there now, by their position or their phone.
 *
 * The app being open counts without a position, as it does with one: a phone
 * that will not give its location is a thing to fix, and the person holding it
 * is still at work.
 */
export function presenceOfTechnician(
  position: Parameters<typeof presenceOf>[0],
  phone: Pick<TechnicianPhone, 'app'> | null | undefined,
  now = Date.now(),
): TechnicianPresence {
  if (phone?.app.connected) return 'ONLINE';
  return presenceOf(position, now);
}

/**
 * Under this, a position says where somebody is now: the map draws their
 * speed and heading from it. Three minutes is several missed reports from a
 * phone that sends every ten to fifteen seconds while it moves.
 */
export const LIVE_NOW_WITHIN_MS = 3 * 60_000;

/**
 * What a technician's phone is doing, as the technician map says it
 * (2026-12-09).
 *
 * **One rule, read by every part of the map**: the count in the header, the
 * filter, the row, the pin and the panel along the bottom. They each had their
 * own. The filter counted an open app as online and the pins did not, so a
 * technician whose phone gave no location was "Online 1" in the filter with no
 * marker on the map and no panel under it -- which the office read as the
 * arrow, the speed and the heading having been removed (2026-12-08).
 *
 * - `LIVE` -- a position under three minutes old, or an older one from a phone
 *   that has said since that it is still recording and has nothing waiting to
 *   send (see `isStandingStill`). Where they are.
 * - `LIVE_BEHIND` -- a position three to thirty minutes old from a phone that
 *   has not said so. Where they were a few minutes ago: a phone indoors, or
 *   one whose positions arrive late.
 * - `APP_OPEN` -- the app is on screen and no position has arrived in thirty
 *   minutes. Somebody at work whose phone gives no location.
 * - `OFFLINE` -- neither.
 * - `NEVER_SIGNED_IN` -- an account that has never signed in to the app and has
 *   no position. Offline, with nothing to wait for until somebody signs in.
 */
export type TechnicianMapStatus =
  | 'LIVE'
  | 'LIVE_BEHIND'
  | 'APP_OPEN'
  | 'OFFLINE'
  | 'NEVER_SIGNED_IN';

/** The three the filter offers. Every status is in exactly one. */
export type TechnicianMapStatusGroup = 'LIVE' | 'APP_OPEN' | 'OFFLINE';

/**
 * Whether a position that is no longer fresh is still where they are: the
 * phone has said, since, that it is recording, and that nothing is waiting to
 * be sent (2026-12-09).
 *
 * **A phone earns no position until it moves.** A still iPhone records nothing
 * at all (its settled profile wants 25 metres first), so a technician inside a
 * property for an hour sends none -- and is exactly where the last one says.
 * Age alone would call every one of them "behind" after three minutes and "no
 * location" after thirty, on every visit long enough to be worth doing: the
 * fault the console already reported once for a technician who had moved
 * eleven metres in twenty-three minutes (2026-09-21, see `isLocationPaused`,
 * whose test this is).
 *
 * The phone reports how it is recording every five minutes while the app
 * runs, with or without a position. A report newer than
 * `LOCATION_PAUSED_AFTER_MS`, from a phone that is recording and holds no
 * unsent positions, means a position would have arrived had there been one to
 * send. Positions waiting on the phone mean the opposite -- it has moved and
 * the office has not been told where -- so those fall back to age.
 */
export function isStandingStill(
  position: { recordedAt: string; tracking?: TrackingWord | null } | null | undefined,
  phone: { tracking?: TrackingWord | null } | null | undefined,
  now = Date.now(),
): boolean {
  if (!position) return false;
  const tracking = phone?.tracking ?? position.tracking;
  if (!tracking || tracking.recording === 'OFF') return false;
  if ((tracking.queuedFixes ?? 0) > 0) return false;
  const reportedAt = Date.parse(tracking.reportedAt);
  if (!Number.isFinite(reportedAt)) return false;
  // Said after the position, or it says nothing about the time since.
  if (reportedAt < Date.parse(position.recordedAt)) return false;
  return now - reportedAt <= LOCATION_PAUSED_AFTER_MS;
}

/** What `isStandingStill` reads of a phone's report on how it records. */
type TrackingWord = { recording: string; reportedAt: string; queuedFixes?: number };

export function technicianMapStatus(
  position:
    | { recordedAt: string; app?: { connected: boolean } | null; tracking?: TrackingWord | null }
    | null
    | undefined,
  phone: (Pick<TechnicianPhone, 'app'> & { tracking?: TrackingWord | null }) | null | undefined,
  now = Date.now(),
): TechnicianMapStatus {
  const at = position ? Date.parse(position.recordedAt) : Number.NaN;
  // A position stamped a little ahead of this clock is a fresh one.
  const age = Number.isFinite(at) ? Math.max(0, now - at) : Number.POSITIVE_INFINITY;
  if (age <= LIVE_NOW_WITHIN_MS) return 'LIVE';
  if (isStandingStill(position, phone, now)) return 'LIVE';
  if (age <= ONLINE_WITHIN_MS) return 'LIVE_BEHIND';
  if (phone?.app.connected || position?.app?.connected) return 'APP_OPEN';
  // Somebody with a position has signed in, whatever the record of it says.
  if (!position && phone?.app.everSignedIn === false) return 'NEVER_SIGNED_IN';
  return 'OFFLINE';
}

export function mapStatusGroup(status: TechnicianMapStatus): TechnicianMapStatusGroup {
  if (status === 'LIVE' || status === 'LIVE_BEHIND') return 'LIVE';
  return status === 'APP_OPEN' ? 'APP_OPEN' : 'OFFLINE';
}

/** Fold a presence change into the phones a console holds. */
export function applyPresenceToPhones(
  phones: TechnicianPhone[],
  event: TechnicianPresenceEvent,
): TechnicianPhone[] {
  let changed = false;
  const next = phones.map((phone) => {
    if (phone.technicianId !== event.technicianId) return phone;
    changed = true;
    return {
      ...phone,
      // A close with no time of its own keeps the last one known.
      // The rest of what is known about the app -- its sign-in record -- is
      // not the event's to say, and stays.
      app: {
        ...phone.app,
        connected: event.connected,
        lastSeenAt: event.lastSeenAt ?? phone.app.lastSeenAt,
        // An app that connects has signed in, whatever the records said when
        // the console last asked: without this, a close that carries no time
        // would put "never signed in" back on a row that had just been open.
        ...(event.connected && phone.app.everSignedIn === false ? { everSignedIn: true } : {}),
      },
    };
  });
  return changed ? next : phones;
}

/**
 * A technician's app opened its first connection, or closed its last.
 *
 * Pushed to every console watching the organization's map. Without it each
 * console knew whether the app was open only from its own last poll, minutes
 * apart and never in a hidden tab, so two accounts showed the same technician
 * online and offline at once — and swapped as each polled again.
 */
export interface TechnicianPresenceEvent {
  technicianId: string;
  connected: boolean;
  lastSeenAt: string | null;
}

/** Fold a presence change into the positions a console holds. */
export function applyPresenceEvent(
  positions: TechnicianPosition[],
  event: TechnicianPresenceEvent,
): TechnicianPosition[] {
  let changed = false;
  const next = positions.map((position) => {
    if (position.technicianId !== event.technicianId) return position;
    changed = true;
    return { ...position, app: { connected: event.connected, lastSeenAt: event.lastSeenAt } };
  });
  return changed ? next : positions;
}

/**
 * How long a connected app may go without a location before it is called out.
 *
 * Ten minutes, and the premise it was written on was wrong. "A handset reports
 * every few seconds while moving and at least every few minutes standing
 * still" -- it does not. The task is registered with `distanceInterval: 10`,
 * so a phone that has not moved ten metres earns no fix at all, however long
 * it sits there. A technician inside a property for half an hour therefore
 * produced nothing, and the map called it "Location paused" in warning
 * colours: on 2026-09-21 Moses moved eleven metres in twenty-three minutes and
 * the console reported a fault.
 *
 * Ten minutes of genuine silence still matters. What changed is how silence is
 * told apart from stillness -- see `isLocationPaused`.
 */
export const LOCATION_PAUSED_AFTER_MS = 10 * 60_000;

/**
 * Whether the app is open but the location has stopped coming.
 *
 * The case the map has to say out loud: the technician reads as online, and
 * their pin is somewhere they may have left hours ago.
 *
 * **A phone that has reported healthy recording since is not paused.** The
 * handset sends its own tracking status independently of any fix, so a
 * technician standing still has an up-to-date `reportedAt` and no new
 * position -- which is exactly what standing still looks like, and is not a
 * fault. Without this the warning fired on every inspection long enough to be
 * worth doing.
 */
export function isLocationPaused(
  position:
    | {
        recordedAt: string;
        app?: { connected: boolean } | null;
        tracking?: { recording: string; reportedAt: string } | null;
      }
    | null
    | undefined,
  now = Date.now(),
): boolean {
  if (!position?.app?.connected) return false;
  // Outside office hours the phone records nothing by design, so silence then
  // is the rule working, not a fault to show in warning colours.
  if (!isWithinOfficeHours(now)) return false;
  const at = Date.parse(position.recordedAt);
  if (!Number.isFinite(at) || now - at <= LOCATION_PAUSED_AFTER_MS) return false;
  const tracking = position.tracking;
  if (!tracking || tracking.recording === 'OFF') return true;
  const reportedAt = Date.parse(tracking.reportedAt);
  // A status as stale as the silence says nothing either way, so the silence
  // wins: a phone that stopped reporting both is a phone that stopped.
  return !(Number.isFinite(reportedAt) && now - reportedAt <= LOCATION_PAUSED_AFTER_MS);
}

/**
 * Fold a freshly reported position into the list the console is holding.
 *
 * The list is latest-per-technician, so an arriving position **replaces** that
 * technician's row rather than joining it. Appending would grow a second marker
 * for the same person on every fix, and within a minute the map would show a
 * breadcrumb trail nobody asked for.
 *
 * An older fix is discarded rather than applied. Batches can race — a handset
 * that regained signal may deliver a queued flush moments after a live fix has
 * already arrived — and letting the late one win would walk the marker
 * backwards in time, which reads as the technician driving in reverse.
 */
export function mergeLatestPosition(
  positions: readonly TechnicianPosition[],
  incoming: TechnicianPosition,
): TechnicianPosition[] {
  const existing = positions.find((position) => position.technicianId === incoming.technicianId);
  if (existing && Date.parse(existing.recordedAt) >= Date.parse(incoming.recordedAt))
    return [...positions];

  return [
    // A fix pushed over the socket carries no word about the app; keep what
    // the last full read said rather than forgetting it until the next poll.
    // The same for how the phone last said it was recording.
    {
      ...incoming,
      app: incoming.app ?? existing?.app ?? null,
      tracking: incoming.tracking ?? existing?.tracking ?? null,
    },
    ...positions.filter((position) => position.technicianId !== incoming.technicianId),
  ];
}
