import {
  OFFICE_HOURS_TEXT,
  type ReportedTrackingStatus,
  type TechnicianPhone,
} from '@texasrenters/shared';

import { BUSINESS_TIME_ZONE, businessTimeOfDay, businessToday } from './clock';

/**
 * What the office should know about how a technician's phone is recording.
 *
 * Only the things somebody would act on, in the words they would use to ask
 * the technician to fix it. A phone recording properly says nothing: the panel
 * is for the drive, and a line of reassurance under every healthy technician
 * would teach people to stop reading the line.
 */

export interface TrackingProblem {
  /** `warning` stops the map showing where they are; `advice` weakens it. */
  tone: 'warning' | 'advice';
  message: string;
}

/**
 * Past this many unsent positions the phone is recording and not getting them
 * out -- no signal, or a sign-in that needs the app opened -- which is worth
 * saying, because the map will jump when they arrive.
 */
const MANY_WAITING = 20;

export function trackingProblem(
  tracking: ReportedTrackingStatus | null | undefined,
): TrackingProblem | null {
  if (!tracking) return null;

  if (tracking.recording === 'OFF') {
    switch (tracking.stoppedBecause) {
      case 'PAUSED':
        return { tone: 'warning', message: 'Location sharing is paused in the app on their phone.' };
      case 'FOREGROUND_DENIED':
        return { tone: 'warning', message: 'Their phone does not allow the app to use location.' };
      case 'UNAVAILABLE':
        return { tone: 'warning', message: 'Location services are turned off on their phone.' };
      case 'UNSUPPORTED':
        return { tone: 'warning', message: 'Their version of the app cannot record location.' };
      // The office's rule working, not a fault: said so the last position on
      // the map is read as from the end of the working day.
      case 'OFF_HOURS':
        return {
          tone: 'advice',
          message: `Location is shared only during office hours (${OFFICE_HOURS_TEXT}), and never on weekends or holidays.`,
        };
      default:
        return { tone: 'warning', message: 'Their phone is not recording location.' };
    }
  }

  if (tracking.servicesEnabled === false)
    return { tone: 'warning', message: 'Location services are turned off on their phone.' };
  if (tracking.foregroundPermission === 'DENIED')
    return { tone: 'warning', message: 'Their phone does not allow the app to use location.' };
  if (tracking.recording === 'FOREGROUND_ONLY')
    return {
      tone: 'warning',
      message: 'Their phone records only while the app is on screen, so drives are not recorded.',
    };
  if (tracking.queuedFixes >= MANY_WAITING)
    return {
      tone: 'advice',
      message: `${tracking.queuedFixes} positions are waiting on their phone to be sent.`,
    };
  // iPhone only: the Android build has no "all the time" to ask for since
  // 2026-12-16, and never needed it -- its recording starts on screen.
  if (tracking.platform === 'ios' && tracking.backgroundPermission !== 'GRANTED')
    return {
      tone: 'advice',
      message:
        'Location is allowed only while using the app. Ask them to allow it all the time, so recording carries on if the phone closes the app.',
    };
  return null;
}

const PLATFORM: Record<ReportedTrackingStatus['platform'], string> = {
  ios: 'iPhone',
  android: 'Android',
  other: 'Phone',
};

/** The phone, in one line, for whoever is diagnosing it: platform, app, update. */
export function trackingSummary(tracking: ReportedTrackingStatus | null | undefined) {
  if (!tracking) return null;
  return [
    PLATFORM[tracking.platform],
    tracking.appVersion ? `app ${tracking.appVersion}` : null,
    tracking.updateId ? `update ${tracking.updateId.slice(0, 8)}` : 'embedded build',
    tracking.recording === 'BACKGROUND' ? 'records in background' : null,
    tracking.backgroundPermission === 'GRANTED' ? 'location all the time' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Why the phone gives no position, in the few words a row has room for.
 *
 * Null when it is recording, and when it stopped by the office's own rule --
 * that one is said differently, because it is nothing to fix.
 */
function rowReason(tracking: ReportedTrackingStatus | null | undefined): string | null {
  if (!tracking) return null;
  if (tracking.recording === 'OFF') {
    switch (tracking.stoppedBecause) {
      case 'PAUSED':
        return 'location sharing is paused in the app';
      case 'FOREGROUND_DENIED':
        return 'the phone does not allow location';
      case 'UNAVAILABLE':
        return 'location is turned off on the phone';
      case 'UNSUPPORTED':
        return 'this app version cannot record location';
      case 'OFF_HOURS':
        return null;
      default:
        return 'the phone is not recording location';
    }
  }
  if (tracking.servicesEnabled === false) return 'location is turned off on the phone';
  if (tracking.foregroundPermission === 'DENIED') return 'the phone does not allow location';
  return null;
}

/** Whether the phone itself has said why it gives no position. */
export const phoneGivesReason = (phone: Pick<TechnicianPhone, 'tracking'> | null | undefined) =>
  rowReason(phone?.tracking) !== null;

/** The row of somebody whose account has never signed in at all. */
export const NEVER_SIGNED_IN = 'Never signed in to the app';

const DAY_MS = 24 * 60 * 60_000;

/** "9:14 AM" today, "Fri 5:04 PM" this week, "Nov 30" before that -- Texas's clock and calendar. */
function whenLastOpen(seenAt: string, now: number): string {
  const at = new Date(seenAt);
  const time = businessTimeOfDay(seenAt) ?? '';
  if (businessToday(at) === businessToday(new Date(now))) return time;
  if (now - at.getTime() < 6 * DAY_MS)
    return `${at.toLocaleDateString('en-US', { weekday: 'short', timeZone: BUSINESS_TIME_ZONE })} ${time}`;
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: BUSINESS_TIME_ZONE });
}

/**
 * What a technician's phone has to say for a row that has no fresh position
 * (2026-12-08).
 *
 * "Offline" and "No position reported" were the whole answer, and they were
 * the same answer for four different things: the app open on a phone that
 * will not give its location, the app closed since this morning, the app not
 * opened since Friday, and a phone that has never said anything. The office
 * opened the map on a Tuesday to five of them at once and could not tell a
 * fault from a quiet day.
 *
 * Before any of that was kept (2026-12-09), the sign-in records still say
 * two things, and the row falls back to them: when the phone was last in
 * touch with the server, and that an account has never signed in at all. On a
 * week of work orders done in Jobber those were the whole story -- one
 * technician had last opened the app on Friday, another had never signed in
 * -- and both rows read "Offline" with nothing else.
 *
 * "Phone last seen" and not "app last used": a phone renews its sign-in on its
 * own while the app runs, in a pocket and at five on a Sunday morning, so the
 * newest renewal is not a person looking at the app. And short, because the
 * map's column leaves a row about 170 pixels and the time has to fit in them
 * (measured in a browser: "Phone last seen Fri 5:03 PM" does).
 *
 * Null when there is nothing to say -- there is nothing truer than what the
 * row already says -- and while the phones are still loading.
 */
export function phoneLine(
  phone: Pick<TechnicianPhone, 'app' | 'tracking'> | null | undefined,
  now = Date.now(),
): string | null {
  if (!phone) return null;
  const reason = rowReason(phone.tracking);
  if (phone.app.connected) {
    if (reason) return `App open · ${reason}`;
    const offHours =
      phone.tracking?.recording === 'OFF' && phone.tracking.stoppedBecause === 'OFF_HOURS';
    return offHours ? 'App open · outside office hours' : 'App open · no position yet';
  }
  const seenAt = phone.app.lastSeenAt;
  if (isTime(seenAt)) {
    const lastOpen = `App last open ${whenLastOpen(seenAt, now)}`;
    return reason ? `${lastOpen} · ${reason}` : lastOpen;
  }
  // Nothing kept of the app being open: what the sign-in records say instead.
  const usedAt = phone.app.lastUsedAt;
  if (isTime(usedAt)) return `Phone last seen ${whenLastOpen(usedAt, now)}`;
  // Only on the server's word. Absent means it could not tell.
  return phone.app.everSignedIn === false ? NEVER_SIGNED_IN : null;
}

const isTime = (value: string | null | undefined): value is string =>
  Boolean(value) && !Number.isNaN(Date.parse(value as string));

