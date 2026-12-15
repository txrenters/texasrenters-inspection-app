import type { ReportedTrackingStatus } from '@texasrenters/shared';
import { describe, expect, it } from 'vitest';

import {
  NEVER_SIGNED_IN,
  phoneGivesReason,
  phoneLine,
  trackingProblem,
  trackingSummary,
} from './tracking-status';

/**
 * Why a technician's marker is not moving, when their phone can say.
 *
 * Before this, a marker that sat still through a drive came with no reason at
 * all, and the office could not tell a paused recording from a refused
 * permission from a phone on an old update.
 */

const healthy: ReportedTrackingStatus = {
  recording: 'BACKGROUND',
  stoppedBecause: null,
  foregroundPermission: 'GRANTED',
  backgroundPermission: 'GRANTED',
  servicesEnabled: true,
  platform: 'ios',
  appVersion: '1.1.0',
  updateId: '06a0287f-24cd-4036-b229-04835f823f55',
  appState: 'background',
  lastFixAt: '2026-09-16T15:39:02.000Z',
  queuedFixes: 0,
  reportedAt: '2026-09-16T15:40:00.000Z',
};

describe('what is worth telling the office', () => {
  it('says nothing about a phone recording properly', () => {
    expect(trackingProblem(healthy)).toBeNull();
    expect(trackingProblem(null)).toBeNull();
  });

  it.each([
    ['PAUSED', /paused in the app/],
    ['FOREGROUND_DENIED', /does not allow the app to use location/],
    ['UNAVAILABLE', /services are turned off/],
    ['UNSUPPORTED', /cannot record location/],
  ] as const)('names why recording is off: %s', (reason, message) => {
    const problem = trackingProblem({ ...healthy, recording: 'OFF', stoppedBecause: reason });
    expect(problem?.tone).toBe('warning');
    expect(problem?.message).toMatch(message);
  });

  it('reads a phone stopped for office hours as the rule, not a fault', () => {
    const problem = trackingProblem({ ...healthy, recording: 'OFF', stoppedBecause: 'OFF_HOURS' });
    expect(problem?.tone).toBe('advice');
    expect(problem?.message).toMatch(/only during office hours \(Monday to Friday, 7 AM to 6 PM\)/);
  });

  it('warns that drives are lost when the phone records only on screen', () => {
    expect(trackingProblem({ ...healthy, recording: 'FOREGROUND_ONLY' })).toMatchObject({
      tone: 'warning',
      message: expect.stringMatching(/drives are not recorded/),
    });
  });

  it('advises "all the time" when only "while using" is allowed', () => {
    expect(
      trackingProblem({ ...healthy, backgroundPermission: 'DENIED' }),
    ).toMatchObject({ tone: 'advice', message: expect.stringMatching(/all the time/) });
  });

  it('does not ask an Android phone for "all the time", which its build has no longer', () => {
    expect(
      trackingProblem({ ...healthy, platform: 'android', backgroundPermission: 'UNKNOWN' }),
    ).toBeNull();
  });

  it('says so when positions are piling up on the phone', () => {
    expect(trackingProblem({ ...healthy, queuedFixes: 57 })?.message).toMatch(/57 positions/);
  });
});

describe('the phone in one line', () => {
  it('names the platform, app and update', () => {
    expect(trackingSummary(healthy)).toBe(
      'iPhone · app 1.1.0 · update 06a0287f · records in background · location all the time',
    );
  });

  it('says when the app is running the build it shipped with', () => {
    expect(trackingSummary({ ...healthy, platform: 'android', updateId: null })).toMatch(
      /^Android · app 1.1.0 · embedded build/,
    );
  });
});

/**
 * A row with no fresh position, and what its phone has to say (2026-12-08).
 *
 * The office opened the map on a Tuesday morning to five technicians
 * "Offline" and "No position reported", and could not tell a phone that will
 * not give its location from an app nobody had opened since Friday.
 */
describe('what a phone says for a row with no fresh position', () => {
  // Tuesday 2026-12-08, 9:30 AM in Texas.
  const now = Date.parse('2026-12-08T15:30:00.000Z');
  const refused: ReportedTrackingStatus = {
    ...healthy,
    recording: 'OFF',
    stoppedBecause: 'FOREGROUND_DENIED',
    foregroundPermission: 'DENIED',
    reportedAt: '2026-12-08T15:29:00.000Z',
  };

  it('says the app is open and why there is no position, for a phone that refuses location', () => {
    expect(
      phoneLine({ app: { connected: true, lastSeenAt: '2026-12-08T15:29:00.000Z' }, tracking: refused }, now),
    ).toBe('App open · the phone does not allow location');
  });

  it.each([
    ['PAUSED', 'App open · location sharing is paused in the app'],
    ['UNAVAILABLE', 'App open · location is turned off on the phone'],
    ['UNSUPPORTED', 'App open · this app version cannot record location'],
    [null, 'App open · the phone is not recording location'],
  ] as const)('names why recording is off with the app open: %s', (stoppedBecause, line) => {
    expect(
      phoneLine(
        { app: { connected: true, lastSeenAt: null }, tracking: { ...refused, stoppedBecause, foregroundPermission: 'GRANTED' } },
        now,
      ),
    ).toBe(line);
  });

  it('says the app is open and waiting, for a phone recording that has sent nothing yet', () => {
    expect(phoneLine({ app: { connected: true, lastSeenAt: null }, tracking: healthy }, now)).toBe(
      'App open · no position yet',
    );
    // Before the phone has said anything about itself either.
    expect(phoneLine({ app: { connected: true, lastSeenAt: null }, tracking: null }, now)).toBe(
      'App open · no position yet',
    );
  });

  it('reads the app open outside office hours as the rule, not as waiting', () => {
    expect(
      phoneLine(
        { app: { connected: true, lastSeenAt: null }, tracking: { ...healthy, recording: 'OFF', stoppedBecause: 'OFF_HOURS' } },
        now,
      ),
    ).toBe('App open · outside office hours');
  });

  it('gives the time the app was last open today, in Texas', () => {
    // 8:14 AM in Texas the same morning.
    expect(
      phoneLine({ app: { connected: false, lastSeenAt: '2026-12-08T14:14:00.000Z' }, tracking: healthy }, now),
    ).toBe('App last open 8:14 AM');
  });

  it('gives the day too when the app has not been opened today', () => {
    // Friday 2026-12-04, 5:04 PM in Texas: the last anybody was seen before that Monday.
    expect(
      phoneLine({ app: { connected: false, lastSeenAt: '2026-12-04T23:04:00.000Z' }, tracking: healthy }, now),
    ).toBe('App last open Fri 5:04 PM');
  });

  it('gives only the date once it is more than a week back', () => {
    expect(
      phoneLine({ app: { connected: false, lastSeenAt: '2026-11-30T17:53:00.000Z' }, tracking: null }, now),
    ).toBe('App last open Nov 30');
  });

  it('counts the day by Texas, not by the reader: late evening in Manila is still that morning', () => {
    // 11:50 PM Monday in Texas is Tuesday already in UTC and in Manila.
    const lateMonday = '2026-12-08T05:50:00.000Z';
    expect(phoneLine({ app: { connected: false, lastSeenAt: lateMonday }, tracking: null }, now)).toBe(
      'App last open Mon 11:50 PM',
    );
  });

  it('keeps the reason the phone last gave, after the app has closed', () => {
    expect(
      phoneLine({ app: { connected: false, lastSeenAt: '2026-12-03T21:59:00.000Z' }, tracking: refused }, now),
    ).toBe('App last open Thu 3:59 PM · the phone does not allow location');
  });

  it('claims nothing for a phone that has never reported, or while the phones load', () => {
    expect(phoneLine({ app: { connected: false, lastSeenAt: null }, tracking: null }, now)).toBeNull();
    expect(phoneLine(null, now)).toBeNull();
    expect(phoneLine(undefined, now)).toBeNull();
    expect(phoneLine({ app: { connected: false, lastSeenAt: 'not a time' }, tracking: null }, now)).toBeNull();
  });
});

/**
 * A row with nothing kept of its app being open (2026-12-09).
 *
 * When an app was last open began to be kept on 2026-12-08. On a week of work
 * orders done in Jobber, five rows read "Offline" and nothing else, for a
 * technician whose phone had last been in touch on Friday and for one whose
 * account had never signed in. The sign-in records had both, back to the day
 * each account was made.
 */
describe('what the sign-in records add to a row with nothing else to say', () => {
  // Tuesday 2026-12-08, noon in Texas.
  const now = Date.parse('2026-12-08T18:00:00.000Z');
  const closed = (over: { lastSeenAt?: string | null; lastUsedAt?: string | null; everSignedIn?: boolean }) => ({
    app: { connected: false, lastSeenAt: null, ...over },
    tracking: null,
  });

  it('says when the phone was last in touch, by Texas’s clock', () => {
    // 9:25 AM that morning.
    expect(phoneLine(closed({ lastUsedAt: '2026-12-08T15:25:00.000Z', everSignedIn: true }), now)).toBe(
      'Phone last seen 9:25 AM',
    );
  });

  it('gives the day when that was earlier in the week, and only the date before that', () => {
    expect(phoneLine(closed({ lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true }), now)).toBe(
      'Phone last seen Fri 5:03 PM',
    );
    expect(phoneLine(closed({ lastUsedAt: '2026-11-30T17:53:00.000Z', everSignedIn: true }), now)).toBe(
      'Phone last seen Nov 30',
    );
  });

  it('does not call it the app being used: a phone renews its sign-in on its own', () => {
    // 5:17 on a Sunday morning, in nobody's hand.
    const line = phoneLine(closed({ lastUsedAt: '2026-12-06T11:17:00.000Z', everSignedIn: true }), now);

    expect(line).toBe('Phone last seen Sun 5:17 AM');
    expect(line).not.toMatch(/used|open/i);
  });

  it('prefers when the app was last open, once that is kept', () => {
    expect(
      phoneLine(
        closed({
          lastSeenAt: '2026-12-08T15:47:00.000Z',
          lastUsedAt: '2026-12-08T16:10:00.000Z',
          everSignedIn: true,
        }),
        now,
      ),
    ).toBe('App last open 9:47 AM');
  });

  it('says an account has never signed in, on the server’s word alone', () => {
    expect(phoneLine(closed({ lastUsedAt: null, everSignedIn: false }), now)).toBe(NEVER_SIGNED_IN);
    expect(NEVER_SIGNED_IN).toBe('Never signed in to the app');
    // Signed in somewhere, and no phone session to date it by: nothing to claim.
    expect(phoneLine(closed({ lastUsedAt: null, everSignedIn: true }), now)).toBeNull();
    // The server could not read the records: nothing, rather than "never".
    expect(phoneLine(closed({}), now)).toBeNull();
    expect(phoneLine(closed({ lastUsedAt: null }), now)).toBeNull();
  });

  it('says the app is open before any of it', () => {
    expect(
      phoneLine({ app: { connected: true, lastSeenAt: null, lastUsedAt: null, everSignedIn: false }, tracking: null }, now),
    ).toBe('App open · no position yet');
  });

  it('claims nothing from a time that is not one', () => {
    expect(phoneLine(closed({ lastUsedAt: 'not a time', everSignedIn: true }), now)).toBeNull();
    expect(phoneLine(closed({ lastSeenAt: 'not a time', lastUsedAt: '2026-12-08T15:25:00.000Z' }), now)).toBe(
      'Phone last seen 9:25 AM',
    );
  });
});

describe('whether the phone itself has said why it gives no position', () => {
  it('has, when it refuses location, is paused, or is switched off', () => {
    expect(
      phoneGivesReason({
        tracking: { ...healthy, recording: 'OFF', stoppedBecause: 'FOREGROUND_DENIED', foregroundPermission: 'DENIED' },
      }),
    ).toBe(true);
    expect(phoneGivesReason({ tracking: { ...healthy, recording: 'OFF', stoppedBecause: 'PAUSED' } })).toBe(true);
    expect(phoneGivesReason({ tracking: { ...healthy, servicesEnabled: false } })).toBe(true);
  });

  it('has not, when it is recording, stopped for office hours, or has never reported', () => {
    expect(phoneGivesReason({ tracking: healthy })).toBe(false);
    expect(phoneGivesReason({ tracking: { ...healthy, recording: 'OFF', stoppedBecause: 'OFF_HOURS' } })).toBe(false);
    expect(phoneGivesReason({ tracking: null })).toBe(false);
    expect(phoneGivesReason(null)).toBe(false);
    expect(phoneGivesReason(undefined)).toBe(false);
  });
});
