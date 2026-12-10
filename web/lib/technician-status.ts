import {
  isFinishedStatus,
  isLocationPaused,
  LIVE_NOW_WITHIN_MS,
  newestWitness,
  technicianMapStatus,
  type AssignedStop,
  type JobberOnlyStop,
  type TechnicianMapStatusGroup,
  type TechnicianPhone,
  type TechnicianPosition,
} from '@texasrenters/shared';

import { BUSINESS_TIME_ZONE, businessTimeOfDay } from './clock';
import { formatCompass } from './format';
import { drawsAsDriving, speedKmh, type Motion } from './technician-motion';
import { NEVER_SIGNED_IN, phoneLine, trackingProblem } from './tracking-status';

/**
 * What a technician's phone is doing, in the words the technician map uses
 * (2026-12-09).
 *
 * **Every part of the map reads this file**: the line in the header, the
 * filter and its counts, each row, each pin and its label, and the panel along
 * the bottom. They each worked it out for themselves. The filter counted an
 * open app as online and the pins did not, so on 2026-12-08 the page said
 * "Online 1" over a map with no technician on it and no speed or heading under
 * it -- nothing had been removed, the one person "online" had a phone that
 * gives no location, and no two parts of the page said so the same way.
 *
 * The rule itself is `technicianMapStatus` in the shared contract. This adds
 * the one thing only the console knows -- whether a live technician is
 * driving, from the last few minutes of positions it has seen -- and the words.
 */

/** Who the status is about: a row of the roster, or anything shaped like one. */
export interface StatusSubject {
  displayName: string;
  position: TechnicianPosition | null;
  phone?: TechnicianPhone | null;
  stops: readonly AssignedStop[];
  jobberOnly?: readonly JobberOnlyStop[];
}

/** "Alex" from "Alex Example": how the office says it, and short enough for a button. */
export const firstName = (displayName: string) => displayName.trim().split(/\s+/)[0] || displayName;

/**
 * - `LIVE_DRIVING` -- a position under three minutes old, at road speed (a
 *   stop at a light keeps it for two minutes). The arrow.
 * - `LIVE_STILL` -- a position under three minutes old, standing or walking;
 *   or an older one from a phone that says it is still recording, which is
 *   what standing still looks like (a still phone sends nothing).
 * - `LIVE_BEHIND` -- a position three to thirty minutes old, from a phone that
 *   has not said so.
 * - `APP_OPEN` -- the app on screen, and no position in thirty minutes.
 * - `OFFLINE` -- neither.
 * - `NEVER_SIGNED_IN` -- an account that has never signed in to the app.
 */
export type RowStatus =
  | 'LIVE_DRIVING'
  | 'LIVE_STILL'
  | 'LIVE_BEHIND'
  | 'APP_OPEN'
  | 'OFFLINE'
  | 'NEVER_SIGNED_IN';

export function rowStatus(
  subject: Pick<StatusSubject, 'position' | 'phone'>,
  motion: Motion | null | undefined,
  now = Date.now(),
): RowStatus {
  const status = technicianMapStatus(subject.position, subject.phone, now);
  if (status !== 'LIVE') return status;
  // The same test the marker uses to become the arrow, so a row can never say
  // "driving" beside a pin that does not point anywhere.
  return drawsAsDriving(motion) ? 'LIVE_DRIVING' : 'LIVE_STILL';
}

/** The filter's three: every status is in exactly one. */
export function statusGroup(status: RowStatus): TechnicianMapStatusGroup {
  if (status === 'LIVE_DRIVING' || status === 'LIVE_STILL' || status === 'LIVE_BEHIND') return 'LIVE';
  return status === 'APP_OPEN' ? 'APP_OPEN' : 'OFFLINE';
}

/** A position worth following: it says where they are, or were a few minutes ago. */
export const hasFreshPosition = (status: RowStatus) => statusGroup(status) === 'LIVE';

export interface StatusCounts {
  all: number;
  live: number;
  appOpen: number;
  offline: number;
}

export function countStatuses(statuses: Iterable<RowStatus>): StatusCounts {
  const counts: StatusCounts = { all: 0, live: 0, appOpen: 0, offline: 0 };
  for (const status of statuses) {
    counts.all += 1;
    const group = statusGroup(status);
    if (group === 'LIVE') counts.live += 1;
    else if (group === 'APP_OPEN') counts.appOpen += 1;
    else counts.offline += 1;
  }
  return counts;
}

/**
 * "5 technicians out: 1 sharing location, 1 app open with no location, 3
 * offline" -- the header's answer to "who can I see", in the same three
 * numbers as the filter under it.
 */
export function statusHeadline(counts: StatusCounts): string {
  if (!counts.all) return 'Nobody has work on this day';
  const out = `${counts.all} ${counts.all === 1 ? 'technician' : 'technicians'} out`;
  const parts = [
    counts.live ? `${counts.live} sharing location` : 'nobody sharing location',
    counts.appOpen ? `${counts.appOpen} app open with no location` : null,
    counts.offline ? `${counts.offline} offline` : null,
  ].filter(Boolean);
  return `${out}: ${parts.join(', ')}`;
}

/** "8 s ago", "12 min ago", "3 h ago", "4 days ago". */
export function ageText(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

const DAY_MS = 24 * 60 * 60_000;

/** "9:14 AM" today, "Fri 5:03 PM" this week, "Nov 30" before that, in Texas. */
export function whenSeen(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const time = businessTimeOfDay(iso) ?? '';
  const day = (value: Date) =>
    value.toLocaleDateString('en-CA', { timeZone: BUSINESS_TIME_ZONE });
  if (day(at) === day(new Date(now))) return time;
  if (now - at.getTime() < 6 * DAY_MS)
    return `${at.toLocaleDateString('en-US', { weekday: 'short', timeZone: BUSINESS_TIME_ZONE })} ${time}`;
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE });
}

const positionAge = (position: TechnicianPosition | null, now: number) =>
  position ? Math.max(0, now - Date.parse(position.recordedAt)) : null;

/** The chip: the status in two or three words. */
export function statusChip(
  status: RowStatus,
  position: TechnicianPosition | null,
  now = Date.now(),
): string {
  switch (status) {
    case 'LIVE_DRIVING':
      return 'Live · driving';
    case 'LIVE_STILL':
      return 'Live · not driving';
    case 'LIVE_BEHIND': {
      const minutes = Math.max(3, Math.round((positionAge(position, now) ?? 0) / 60_000));
      return `Live · ${minutes} min behind`;
    }
    case 'APP_OPEN':
      return 'App open, no location';
    case 'OFFLINE':
      return 'Offline';
    default:
      return 'Never signed in';
  }
}

/**
 * The short line beside the chip: how fast and which way for somebody live,
 * when the phone was last heard from for somebody who is not.
 */
export function statusDetail(
  subject: Pick<StatusSubject, 'position' | 'phone'>,
  status: RowStatus,
  motion: Motion | null | undefined,
  now = Date.now(),
): string | null {
  const age = positionAge(subject.position, now);
  switch (status) {
    case 'LIVE_DRIVING': {
      const kmh = speedKmh(motion?.speedMetersPerSecond ?? null);
      const heading = motion?.headingDegrees ?? null;
      return [
        [kmh === null ? null : `${kmh} km/h`, heading === null ? null : `heading ${formatCompass(heading)}`]
          .filter(Boolean)
          .join(', ') || 'Driving',
        ageText(age ?? 0),
      ].join(' · ');
    }
    case 'LIVE_STILL':
      // Standing still, a phone sends nothing: the last position is where
      // they are, and how old it is says how long they have been there.
      return (age ?? 0) > LIVE_NOW_WITHIN_MS && subject.position
        ? `Not moving since ${whenSeen(subject.position.recordedAt, now)}`
        : `${motion?.live && motion.state === 'ON_FOOT' ? 'On foot' : 'Not moving'} · ${ageText(age ?? 0)}`;
    case 'LIVE_BEHIND':
      return `Last position ${ageText(age ?? 0)}`;
    case 'APP_OPEN':
      return 'App on screen now';
    case 'OFFLINE': {
      const said = phoneLine(subject.phone, now);
      // Somebody with a position has signed in, whatever the record of it says.
      const phone = subject.position && said === NEVER_SIGNED_IN ? null : said;
      return (
        phone ??
        (subject.position ? `Last position ${whenSeen(subject.position.recordedAt, now)}` : null)
      );
    }
    default:
      return null;
  }
}

/** The phone stopped by the office's own rule: outside office hours, so nothing to fix. */
const stoppedForTheDay = (subject: Pick<StatusSubject, 'position' | 'phone'>) => {
  const tracking = subject.phone?.tracking ?? subject.position?.tracking;
  return tracking?.recording === 'OFF' && tracking.stoppedBecause === 'OFF_HOURS';
};

/**
 * What to ask the technician to do about a phone that gives no location, or
 * null when there is nothing to ask -- the phone has not said why, or it
 * stopped by the office's own rule.
 */
export function statusFix(subject: Pick<StatusSubject, 'displayName' | 'position' | 'phone'>): string | null {
  const tracking = subject.phone?.tracking ?? subject.position?.tracking;
  if (!tracking) return null;
  const name = firstName(subject.displayName);
  const allow = `Ask ${name} to open Settings, TexasRenters Inspection, Location, and allow it. While Using the App is enough.`;
  const services = `Ask ${name} to turn on Location Services in the phone's Settings.`;
  if (tracking.recording === 'OFF') {
    switch (tracking.stoppedBecause) {
      case 'PAUSED':
        return `Ask ${name} to turn location sharing back on in the app.`;
      case 'FOREGROUND_DENIED':
        return allow;
      case 'UNAVAILABLE':
        return services;
      case 'UNSUPPORTED':
        return `Ask ${name} to update the app.`;
      default:
        return null;
    }
  }
  if (tracking.servicesEnabled === false) return services;
  if (tracking.foregroundPermission === 'DENIED') return allow;
  return null;
}

/**
 * The visit they pressed Start on today and have not handed in: the newest.
 *
 * The only thing a phone that gives no location says about where its
 * technician is, so the row, the pin and the bottom panel all read it here.
 */
export function startedVisit(stops: readonly AssignedStop[]): AssignedStop | null {
  let newest: AssignedStop | null = null;
  for (const stop of stops) {
    if (stop.status !== 'IN_PROGRESS' || !stop.startedAt) continue;
    if (!Number.isFinite(Date.parse(stop.startedAt))) continue;
    if (!newest || stop.startedAt > newest.startedAt!) newest = stop;
  }
  return newest;
}

/** The visit of the day finished last, in the app or in Jobber, at a property on the map. */
export function lastFinishedVisit(stops: readonly AssignedStop[]): AssignedStop | null {
  let newest: AssignedStop | null = null;
  for (const stop of stops) {
    if (!stop.finishedAt || !stop.buildingId || !Number.isFinite(Date.parse(stop.finishedAt))) continue;
    if (!newest || Date.parse(stop.finishedAt) > Date.parse(newest.finishedAt!)) newest = stop;
  }
  return newest;
}

/** Where the app or Jobber last put somebody, and how it knows. */
export interface PlaceByApp {
  /** STARTED: the visit they started and have not handed in. FINISHED: the last one they finished. */
  kind: 'STARTED' | 'FINISHED';
  stop: AssignedStop;
  /** ISO 8601. When they pressed Start, or when the visit was finished. */
  at: string;
}

/**
 * Where somebody is by their visits rather than by GPS, when that is the
 * newest thing known: the visit they started, or the last one they finished
 * (2026-12-10) -- by the rule the route's start follows (`newestWitness`).
 *
 * A finish at another property after the Start is newer news: on production a
 * work order completed in Jobber 74 km away at 12:51 left the map saying
 * "here since 9:56" at a Start nobody had handed in. A position newer than
 * both wins, and null says so.
 */
export function placeByApp(subject: Pick<StatusSubject, 'stops' | 'position'>): PlaceByApp | null {
  const started = startedVisit(subject.stops);
  const finished = lastFinishedVisit(subject.stops);
  const witness = newestWitness({
    position: subject.position ? Date.parse(subject.position.recordedAt) : Number.NaN,
    started: started?.startedAt ? Date.parse(started.startedAt) : Number.NaN,
    finished: finished?.finishedAt ? Date.parse(finished.finishedAt) : Number.NaN,
    finishedWhereStarted: Boolean(started?.buildingId && started.buildingId === finished?.buildingId),
  });
  if (witness === 'STARTED' && started?.startedAt) return { kind: 'STARTED', stop: started, at: started.startedAt };
  if (witness === 'FINISHED' && finished?.finishedAt) return { kind: 'FINISHED', stop: finished, at: finished.finishedAt };
  return null;
}

/** The row's sentence for `placeByApp`: where, since when, and how it is known. */
export function placedSentence(place: PlaceByApp | null): string | null {
  if (!place) return null;
  const time = businessTimeOfDay(place.at);
  return place.kind === 'STARTED'
    ? `At ${place.stop.propertyName} since ${time}, by the visit they started.`
    : `Last known at ${place.stop.propertyName}: finished there at ${time}.`;
}

/**
 * Why, in full sentences, with nothing cut off: what the row says under the
 * chip. The line used to be one truncated string, and on a 280 pixel column it
 * read "Phone last seen Fri 5:0…".
 */
export function statusReasons(
  subject: StatusSubject,
  status: RowStatus,
  now = Date.now(),
  /** What the page knows beyond the row: where they are headed or standing. */
  context: { nextStopName?: string | null; currentStopName?: string | null } = {},
): string[] {
  const name = firstName(subject.displayName);
  const age = positionAge(subject.position, now);
  const problem = trackingProblem(subject.phone?.tracking ?? subject.position?.tracking);
  const placed = placedSentence(placeByApp(subject));

  switch (status) {
    case 'LIVE_DRIVING':
      return context.nextStopName ? [`On the way to ${context.nextStopName}.`] : [];
    case 'LIVE_STILL':
      return context.currentStopName ? [`At ${context.currentStopName}.`] : [];
    case 'LIVE_BEHIND':
      return [
        subject.position && isLocationPaused(subject.position, now)
          ? 'The app is open and no position has arrived for a while.'
          : 'Speed and heading come back with the next position.',
        ...(problem?.tone === 'warning' ? [problem.message] : []),
      ];
    case 'APP_OPEN':
      return [
        // The phone's own reason when it has one -- and the office's rule when
        // that is the reason, which is nothing to fix.
        problem && (problem.tone === 'warning' || stoppedForTheDay(subject))
          ? problem.message
          : subject.position
            ? `No position has arrived from their phone since ${whenSeen(subject.position.recordedAt, now)}.`
            : 'No position has ever arrived from their phone.',
        ...(placed ? [placed] : []),
      ];
    case 'OFFLINE':
      return [
        age === null
          ? 'No position has arrived from their phone.'
          : `Last position is ${ageText(age).replace(' ago', '')} old, so it is shown faded and not followed.`,
        ...(placed ? [placed] : []),
      ];
    default:
      return [`This account has never signed in to the app, so there is nothing to draw for ${name}.`];
  }
}

/** The day's count, as Jobber's calendar shows it: every visit, and those closed in Jobber as done. */
export function dayProgress(subject: Pick<StatusSubject, 'stops' | 'jobberOnly'>): {
  done: number;
  total: number;
} {
  const jobberOnly = subject.jobberOnly ?? [];
  return {
    total: subject.stops.length + jobberOnly.length,
    done:
      subject.stops.filter((stop) => isFinishedStatus(stop.status)).length +
      jobberOnly.filter((visit) => visit.completed).length,
  };
}

/** What the label beside a technician's marker says after their name. */
export function markerNote(
  status: RowStatus,
  position: TechnicianPosition | null,
  motion: Motion | null | undefined,
  now = Date.now(),
): string | null {
  switch (status) {
    case 'LIVE_DRIVING': {
      const kmh = speedKmh(motion?.speedMetersPerSecond ?? null);
      return kmh === null ? 'driving' : `${kmh} km/h`;
    }
    case 'LIVE_STILL':
      return motion?.live && motion.state === 'ON_FOOT' ? 'on foot' : 'not moving';
    case 'LIVE_BEHIND':
      return ageText(positionAge(position, now) ?? 0);
    default:
      return position ? `last seen ${whenSeen(position.recordedAt, now)}` : null;
  }
}
