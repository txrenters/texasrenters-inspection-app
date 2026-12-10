import type { AssignedStop, TechnicianPhone, TechnicianPosition } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import type { Motion } from './technician-motion';
import {
  ageText,
  countStatuses,
  dayProgress,
  hasFreshPosition,
  lastFinishedVisit,
  markerNote,
  placeByApp,
  rowStatus,
  startedVisit,
  statusChip,
  statusDetail,
  statusFix,
  statusGroup,
  statusHeadline,
  statusReasons,
  whenSeen,
  type RowStatus,
  type StatusSubject,
} from './technician-status';

/**
 * One status for a technician, and one set of words for it (2026-12-09).
 *
 * The technician map's header, filter, rows, pins and bottom panel each worked
 * out "online" for themselves. On 2026-12-08 the filter said "Online 1" over a
 * map with no technician on it and no speed or heading under it: the one
 * person online had an app open on a phone that allows no location, and
 * everybody else's last position was four to eight days old. Nothing had been
 * removed; no two parts of the page said the same thing.
 */

// Tuesday 2026-12-08, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const position = (ageMs: number, over: Partial<TechnicianPosition> = {}): TechnicianPosition =>
  ({
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: ago(ageMs),
    ...over,
  }) as TechnicianPosition;

type Phone = TechnicianPhone;
const phone = (app: Partial<Phone['app']> = {}, tracking: Phone['tracking'] = null): Phone => ({
  technicianId: 'tech-1',
  displayName: 'Dana Example',
  app: { connected: false, lastSeenAt: null, ...app },
  tracking,
});

/** An iPhone that does not allow the app to use location. */
const REFUSING = {
  recording: 'OFF',
  stoppedBecause: 'FOREGROUND_DENIED',
  foregroundPermission: 'DENIED',
  backgroundPermission: 'DENIED',
  servicesEnabled: true,
  platform: 'ios',
  appVersion: '1.4.0',
  updateId: null,
  appState: 'active',
  lastFixAt: null,
  queuedFixes: 0,
  reportedAt: ago(MINUTE),
} as Phone['tracking'];

const driving = (kmh: number, heading: number): Motion => ({
  state: 'DRIVING',
  speedMetersPerSecond: kmh / 3.6,
  headingDegrees: heading,
  source: 'HANDSET',
  live: true,
  recordedAt: NOW - 8_000,
});
const still: Motion = {
  state: 'STILL',
  speedMetersPerSecond: 0,
  headingDegrees: null,
  source: 'HANDSET',
  live: true,
  recordedAt: NOW - 20_000,
};

const STOP: AssignedStop = {
  inspectionId: 'inspection-1',
  buildingId: 'building-1',
  propertyName: '2515 Example St',
  inspectionType: 'MOVE_IN',
  status: 'SCHEDULED',
  finishedAt: null,
};

const subject = (over: Partial<StatusSubject> = {}): StatusSubject => ({
  displayName: 'Dana Example',
  position: null,
  phone: null,
  stops: [STOP],
  ...over,
});

describe('what a row, a pin and the header all call a technician', () => {
  it('is live and driving exactly when the marker would be the arrow', () => {
    expect(rowStatus({ position: position(8_000) }, driving(52, 288), NOW)).toBe('LIVE_DRIVING');
    // A fresh position standing still, and one whose motion nobody has read yet.
    expect(rowStatus({ position: position(20_000) }, still, NOW)).toBe('LIVE_STILL');
    expect(rowStatus({ position: position(20_000) }, null, NOW)).toBe('LIVE_STILL');
  });

  it('is behind from three minutes to thirty, and never driving on it', () => {
    // The motion is still the last drive's; the position is twelve minutes old.
    expect(rowStatus({ position: position(12 * MINUTE) }, driving(52, 288), NOW)).toBe('LIVE_BEHIND');
  });

  it('is app open, with no location, for an open app and no position worth following', () => {
    expect(rowStatus({ position: null, phone: phone({ connected: true }, REFUSING) }, null, NOW)).toBe(
      'APP_OPEN',
    );
    expect(rowStatus({ position: position(4 * DAY), phone: phone({ connected: true }) }, null, NOW)).toBe(
      'APP_OPEN',
    );
  });

  it('is offline otherwise, and never signed in only with no position at all', () => {
    expect(rowStatus({ position: position(4 * DAY), phone: phone() }, null, NOW)).toBe('OFFLINE');
    expect(rowStatus({ position: null, phone: phone({ everSignedIn: false }) }, null, NOW)).toBe(
      'NEVER_SIGNED_IN',
    );
    // Somebody who sent a position has signed in, whatever the record says.
    expect(rowStatus({ position: position(4 * DAY), phone: phone({ everSignedIn: false }) }, null, NOW)).toBe(
      'OFFLINE',
    );
  });

  it('keeps somebody standing still live: a still phone sends nothing, and says it is recording', () => {
    const recording = {
      ...REFUSING,
      recording: 'BACKGROUND',
      stoppedBecause: null,
      foregroundPermission: 'GRANTED',
      backgroundPermission: 'GRANTED',
      reportedAt: ago(2 * MINUTE),
    } as Phone['tracking'];
    const inside = { position: position(44 * MINUTE), phone: phone({ connected: true }, recording) };

    expect(rowStatus(inside, null, NOW)).toBe('LIVE_STILL');
    expect(statusDetail(inside, 'LIVE_STILL', null, NOW)).toBe('Not moving since 2:43 PM');
  });
});

describe('the filter and the header', () => {
  const statuses: RowStatus[] = ['LIVE_DRIVING', 'APP_OPEN', 'OFFLINE', 'OFFLINE', 'NEVER_SIGNED_IN'];

  it('puts every status in exactly one of three groups', () => {
    expect(statuses.map(statusGroup)).toEqual(['LIVE', 'APP_OPEN', 'OFFLINE', 'OFFLINE', 'OFFLINE']);
    expect(statusGroup('LIVE_STILL')).toBe('LIVE');
    expect(statusGroup('LIVE_BEHIND')).toBe('LIVE');
    expect(hasFreshPosition('LIVE_BEHIND')).toBe(true);
    expect(hasFreshPosition('APP_OPEN')).toBe(false);
  });

  it('counts them, and the groups add up to everybody', () => {
    const counts = countStatuses(statuses);

    expect(counts).toEqual({ all: 5, live: 1, appOpen: 1, offline: 3 });
    expect(counts.live + counts.appOpen + counts.offline).toBe(counts.all);
  });

  it('says the same three numbers in a sentence', () => {
    expect(statusHeadline(countStatuses(statuses))).toBe(
      '5 technicians out: 1 sharing location, 1 app open with no location, 3 offline',
    );
    // The afternoon the office looked: an open app is not a location.
    expect(statusHeadline(countStatuses(['APP_OPEN', 'OFFLINE', 'OFFLINE', 'OFFLINE', 'OFFLINE']))).toBe(
      '5 technicians out: nobody sharing location, 1 app open with no location, 4 offline',
    );
    expect(statusHeadline(countStatuses(['LIVE_STILL']))).toBe('1 technician out: 1 sharing location');
    expect(statusHeadline(countStatuses([]))).toBe('Nobody has work on this day');
  });
});

describe('the words for a status', () => {
  it('names it in the chip', () => {
    expect(statusChip('LIVE_DRIVING', position(8_000), NOW)).toBe('Live · driving');
    expect(statusChip('LIVE_STILL', position(8_000), NOW)).toBe('Live · not driving');
    expect(statusChip('LIVE_BEHIND', position(12 * MINUTE), NOW)).toBe('Live · 12 min behind');
    expect(statusChip('APP_OPEN', null, NOW)).toBe('App open, no location');
    expect(statusChip('OFFLINE', null, NOW)).toBe('Offline');
    expect(statusChip('NEVER_SIGNED_IN', null, NOW)).toBe('Never signed in');
  });

  it('says how fast and which way for somebody driving, to the second', () => {
    expect(statusDetail({ position: position(8_000) }, 'LIVE_DRIVING', driving(52, 288), NOW)).toBe(
      '52 km/h, heading WNW · 8 s ago',
    );
  });

  it('says when the phone was last heard from for somebody offline', () => {
    const friday = '2026-12-04T23:03:00.000Z';

    expect(statusDetail({ position: null, phone: phone({ lastUsedAt: friday, everSignedIn: true }) }, 'OFFLINE', null, NOW)).toBe(
      'Phone last seen Fri 5:03 PM',
    );
    // No word from the phone: the position's own age.
    expect(statusDetail({ position: position(8 * DAY), phone: null }, 'OFFLINE', null, NOW)).toBe(
      'Last position Nov 30',
    );
  });

  it('never says "never signed in" over a position', () => {
    const detail = statusDetail(
      { position: position(4 * DAY), phone: phone({ everSignedIn: false }) },
      'OFFLINE',
      null,
      NOW,
    );

    expect(detail).not.toMatch(/Never/);
    expect(detail).toBe('Last position Fri 3:27 PM');
  });

  it('gives the reason in whole sentences: the phone that allows no location, and where the app puts them', () => {
    const started: AssignedStop = { ...STOP, status: 'IN_PROGRESS', startedAt: '2026-12-08T21:03:00.000Z' };
    const reasons = statusReasons(
      subject({ phone: phone({ connected: true }, REFUSING), stops: [started] }),
      'APP_OPEN',
      NOW,
    );

    expect(reasons).toEqual([
      'Their phone does not allow the app to use location.',
      'At 2515 Example St since 3:03 PM, by the visit they started.',
    ]);
    // And nothing the row has to cut short: the old line read "Phone last seen Fri 5:0…".
    expect(reasons.every((reason) => reason.endsWith('.'))).toBe(true);
  });

  it('says an old position is old, faded and not followed', () => {
    expect(statusReasons(subject({ position: position(4 * DAY) }), 'OFFLINE', NOW)).toEqual([
      'Last position is 4 days old, so it is shown faded and not followed.',
    ]);
    expect(statusReasons(subject(), 'OFFLINE', NOW)).toEqual(['No position has arrived from their phone.']);
  });

  it('says an account nobody has signed in to has nothing to draw', () => {
    expect(statusReasons(subject({ displayName: 'Kai Example' }), 'NEVER_SIGNED_IN', NOW)).toEqual([
      'This account has never signed in to the app, so there is nothing to draw for Kai.',
    ]);
  });

  it('says where a live technician is headed, or is', () => {
    expect(statusReasons(subject(), 'LIVE_DRIVING', NOW, { nextStopName: '4401 Sample St' })).toEqual([
      'On the way to 4401 Sample St.',
    ]);
    expect(statusReasons(subject(), 'LIVE_STILL', NOW, { currentStopName: '2515 Example St' })).toEqual([
      'At 2515 Example St.',
    ]);
    expect(statusReasons(subject(), 'LIVE_DRIVING', NOW)).toEqual([]);
  });

  it('calls a phone stopped for the day the rule working, not a fault', () => {
    const offHours = { ...REFUSING, stoppedBecause: 'OFF_HOURS', foregroundPermission: 'GRANTED' } as Phone['tracking'];
    const [reason] = statusReasons(subject({ phone: phone({ connected: true }, offHours) }), 'APP_OPEN', NOW);

    expect(reason).toMatch(/shared only during office hours/);
    expect(statusFix(subject({ phone: phone({ connected: true }, offHours) }))).toBeNull();
  });
});

describe('what to ask the technician', () => {
  it('is where to allow location, for a phone that refuses it', () => {
    expect(statusFix(subject({ phone: phone({ connected: true }, REFUSING) }))).toBe(
      'Ask Dana to open Settings, TexasRenters Inspection, Location, and allow it. While Using the App is enough.',
    );
  });

  it('is to turn sharing back on, for one paused in the app', () => {
    const paused = { ...REFUSING, stoppedBecause: 'PAUSED', foregroundPermission: 'GRANTED' } as Phone['tracking'];

    expect(statusFix(subject({ phone: phone({ connected: true }, paused) }))).toBe(
      'Ask Dana to turn location sharing back on in the app.',
    );
  });

  it('is nothing when the phone has not said why', () => {
    expect(statusFix(subject({ phone: phone({ connected: true }) }))).toBeNull();
    expect(statusFix(subject())).toBeNull();
  });
});

describe('the day and where they pressed Start', () => {
  it('counts the day as Jobber does: every visit, and those closed in Jobber as done', () => {
    const done: AssignedStop = { ...STOP, inspectionId: 'done', status: 'TECHNICIAN_SUBMITTED' };
    const jobber = (completed: boolean) => ({
      jobberVisitId: `visit-${completed}`,
      inspectionId: null,
      buildingId: null,
      propertyName: '300 Drum St',
      title: null,
      jobNumber: null,
      completed,
      why: 'Not an inspection, so not in the app',
    });

    expect(dayProgress({ stops: [STOP, done], jobberOnly: [jobber(true), jobber(false)] })).toEqual({
      done: 2,
      total: 4,
    });
    expect(dayProgress({ stops: [] })).toEqual({ done: 0, total: 0 });
  });

  it('finds the newest visit started and not handed in', () => {
    const first: AssignedStop = { ...STOP, inspectionId: 'a', status: 'IN_PROGRESS', startedAt: '2026-12-08T15:00:00.000Z' };
    const second: AssignedStop = { ...STOP, inspectionId: 'b', status: 'IN_PROGRESS', startedAt: '2026-12-08T21:03:00.000Z' };
    const handedIn: AssignedStop = {
      ...STOP,
      inspectionId: 'c',
      status: 'TECHNICIAN_SUBMITTED',
      startedAt: '2026-12-08T21:10:00.000Z',
    };

    expect(startedVisit([first, second, handedIn])?.inspectionId).toBe('b');
    expect(startedVisit([STOP, handedIn])).toBeNull();
  });
});

describe('where the app puts somebody with no position (2026-12-10)', () => {
  // On production a Start at 9:56 never handed in kept a technician "at" that
  // property after a work order 74 km away was completed in Jobber at 12:51.
  const leftOpen: AssignedStop = {
    ...STOP,
    inspectionId: 'left-open',
    status: 'IN_PROGRESS',
    startedAt: '2026-12-08T15:56:00.000Z', // 9:56 AM
  };
  const workOrder: AssignedStop = {
    ...STOP,
    inspectionId: 'work-order',
    buildingId: 'building-2',
    propertyName: '10458 Example Ln',
    status: 'COMPLETED',
    finishedAt: '2026-12-08T18:51:00.000Z', // 12:51 PM
  };

  it('is the last visit they finished when it is newer than the Start left open', () => {
    expect(placeByApp({ stops: [leftOpen, workOrder], position: null })).toEqual({
      kind: 'FINISHED',
      stop: workOrder,
      at: workOrder.finishedAt,
    });
    expect(statusReasons(subject({ stops: [leftOpen, workOrder] }), 'OFFLINE', NOW)).toContain(
      'Last known at 10458 Example Ln: finished there at 12:51 PM.',
    );
  });

  it('is the Start when it is newer: they went on to the next', () => {
    const next = { ...leftOpen, startedAt: '2026-12-08T19:30:00.000Z' };
    expect(placeByApp({ stops: [next, workOrder], position: null })?.kind).toBe('STARTED');
  });

  it('is the Start when the visit finished since is at the same property', () => {
    const sameHouse = { ...workOrder, buildingId: leftOpen.buildingId };
    expect(placeByApp({ stops: [leftOpen, sameHouse], position: null })?.kind).toBe('STARTED');
  });

  it('is nothing when a position is newer than both', () => {
    expect(placeByApp({ stops: [leftOpen, workOrder], position: position(30 * 60_000) })).toBeNull();
  });

  it('is the last visit finished on a day with nothing started, not the office', () => {
    const earlier = { ...workOrder, inspectionId: 'earlier', finishedAt: '2026-12-08T16:00:00.000Z' };
    expect(lastFinishedVisit([earlier, workOrder, STOP])?.inspectionId).toBe('work-order');
    expect(placeByApp({ stops: [earlier, workOrder, STOP], position: null })?.stop.inspectionId).toBe('work-order');
  });
});

describe('the label beside a marker, and ages', () => {
  it('says the speed, the stillness, how far behind, or when last seen', () => {
    expect(markerNote('LIVE_DRIVING', position(8_000), driving(52, 288), NOW)).toBe('52 km/h');
    expect(markerNote('LIVE_STILL', position(8_000), still, NOW)).toBe('not moving');
    expect(markerNote('LIVE_BEHIND', position(12 * MINUTE), null, NOW)).toBe('12 min ago');
    expect(markerNote('OFFLINE', position(8 * DAY), null, NOW)).toBe('last seen Nov 30');
    expect(markerNote('NEVER_SIGNED_IN', null, null, NOW)).toBeNull();
  });

  it('reads an age to the second while it is seconds', () => {
    expect(ageText(2_000)).toBe('just now');
    expect(ageText(8_000)).toBe('8 s ago');
    expect(ageText(12 * MINUTE)).toBe('12 min ago');
    expect(ageText(4 * DAY)).toBe('4 days ago');
  });

  it('names a time by how far back it is, in Texas', () => {
    expect(whenSeen('2026-12-08T15:14:00.000Z', NOW)).toBe('9:14 AM');
    expect(whenSeen('2026-12-04T23:03:00.000Z', NOW)).toBe('Fri 5:03 PM');
    expect(whenSeen('2026-11-30T18:00:00.000Z', NOW)).toBe('Nov 30');
  });
});
