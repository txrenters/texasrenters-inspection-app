import { describe, expect, it } from 'vitest';

import {
  isStandingStill,
  LIVE_NOW_WITHIN_MS,
  LOCATION_PAUSED_AFTER_MS,
  mapStatusGroup,
  ONLINE_WITHIN_MS,
  technicianMapStatus,
  type TechnicianMapStatus,
  type TechnicianPhone,
} from '../src/contracts/technician-location.js';

/**
 * What a technician's phone is doing, by the one rule the technician map reads
 * (2026-12-09).
 *
 * The filter counted an open app as online and the pins did not. A technician
 * whose phone gave no location was "Online 1" with no marker and no panel, and
 * everybody else's last position was days old: the office saw a map with no
 * arrow, no speed and no heading and read it as those having been removed.
 */

// A Tuesday, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const position = (ageMs: number, connected = false) => ({
  recordedAt: new Date(NOW - ageMs).toISOString(),
  app: { connected },
});
const phone = (app: Partial<TechnicianPhone['app']>): Pick<TechnicianPhone, 'app'> => ({
  app: { connected: false, lastSeenAt: null, ...app },
});

describe('what a technician\'s phone is doing', () => {
  it('is live while the newest position is under three minutes old', () => {
    expect(technicianMapStatus(position(8_000), null, NOW)).toBe('LIVE');
    expect(technicianMapStatus(position(LIVE_NOW_WITHIN_MS), null, NOW)).toBe('LIVE');
  });

  it('is live but behind from three minutes to thirty', () => {
    expect(technicianMapStatus(position(LIVE_NOW_WITHIN_MS + 1_000), null, NOW)).toBe('LIVE_BEHIND');
    expect(technicianMapStatus(position(12 * 60_000), phone({ connected: true }), NOW)).toBe(
      'LIVE_BEHIND',
    );
    expect(technicianMapStatus(position(ONLINE_WITHIN_MS), null, NOW)).toBe('LIVE_BEHIND');
  });

  it('is app open, with no location, when the app is on screen and no position is recent', () => {
    // Never a position at all: a location permission refused on day one.
    expect(technicianMapStatus(null, phone({ connected: true }), NOW)).toBe('APP_OPEN');
    // Or one from last week.
    expect(technicianMapStatus(position(4 * 24 * 3_600_000), phone({ connected: true }), NOW)).toBe(
      'APP_OPEN',
    );
    // The position row carries the same fact when no phone row has loaded.
    expect(technicianMapStatus(position(ONLINE_WITHIN_MS + 1_000, true), undefined, NOW)).toBe(
      'APP_OPEN',
    );
  });

  it('is offline with neither', () => {
    expect(technicianMapStatus(position(4 * 24 * 3_600_000), phone({}), NOW)).toBe('OFFLINE');
    expect(technicianMapStatus(null, phone({ everSignedIn: true }), NOW)).toBe('OFFLINE');
    expect(technicianMapStatus(null, null, NOW)).toBe('OFFLINE');
  });

  it('says never signed in only for an account with no position and no sign-in', () => {
    expect(technicianMapStatus(null, phone({ everSignedIn: false }), NOW)).toBe('NEVER_SIGNED_IN');
    // Somebody with a position has signed in, whatever the record of it says.
    expect(technicianMapStatus(position(4 * 24 * 3_600_000), phone({ everSignedIn: false }), NOW)).toBe(
      'OFFLINE',
    );
    // The record could not be read: the console claims nothing.
    expect(technicianMapStatus(null, phone({}), NOW)).toBe('OFFLINE');
  });

  it('reads a position stamped a little ahead of this clock as fresh', () => {
    expect(technicianMapStatus(position(-20_000), null, NOW)).toBe('LIVE');
  });

  it('does not read an unparseable time as a position', () => {
    expect(technicianMapStatus({ recordedAt: 'not a date' }, phone({}), NOW)).toBe('OFFLINE');
  });
});

describe('the three the filter offers', () => {
  it('puts every status in exactly one', () => {
    const all: Record<TechnicianMapStatus, ReturnType<typeof mapStatusGroup>> = {
      LIVE: 'LIVE',
      LIVE_BEHIND: 'LIVE',
      APP_OPEN: 'APP_OPEN',
      OFFLINE: 'OFFLINE',
      NEVER_SIGNED_IN: 'OFFLINE',
    };
    for (const [status, group] of Object.entries(all))
      expect(mapStatusGroup(status as TechnicianMapStatus)).toBe(group);
  });

  it('counts the day the office saw: one app open with no location, the rest offline', () => {
    // 2026-12-08, 3:27 PM: five people out, positions four to eight days old.
    const day = [
      technicianMapStatus(null, phone({ connected: true }), NOW),
      technicianMapStatus(position(4 * 24 * 3_600_000), phone({}), NOW),
      technicianMapStatus(position(8 * 24 * 3_600_000), phone({}), NOW),
      technicianMapStatus(position(5 * 24 * 3_600_000), phone({}), NOW),
      technicianMapStatus(null, phone({ everSignedIn: false }), NOW),
    ].map(mapStatusGroup);
    expect(day.filter((group) => group === 'LIVE')).toHaveLength(0);
    expect(day.filter((group) => group === 'APP_OPEN')).toHaveLength(1);
    expect(day.filter((group) => group === 'OFFLINE')).toHaveLength(4);
  });
});

/**
 * A phone earns no position until it moves, and a still iPhone records nothing
 * at all. A technician inside a property for an hour is exactly where the last
 * position says -- and age alone called them "behind" after three minutes and
 * "no location" after thirty.
 */
describe('a technician standing still', () => {
  // Arrived 44 minutes ago and has not moved since.
  const arrived = { recordedAt: new Date(NOW - 44 * 60_000).toISOString(), app: { connected: true } };
  const said = (over: Partial<{ recording: string; reportedAt: string; queuedFixes: number }> = {}) => ({
    app: { connected: true, lastSeenAt: null },
    tracking: {
      recording: 'BACKGROUND',
      reportedAt: new Date(NOW - 2 * 60_000).toISOString(),
      queuedFixes: 0,
      ...over,
    },
  });

  it('is live while the phone says it is still recording, with nothing waiting to send', () => {
    expect(isStandingStill(arrived, said(), NOW)).toBe(true);
    expect(technicianMapStatus(arrived, said(), NOW)).toBe('LIVE');
    // The same when the position row carries the phone's word and no phone row has loaded.
    expect(technicianMapStatus({ ...arrived, tracking: said().tracking }, undefined, NOW)).toBe('LIVE');
  });

  it('is not, once the phone has gone quiet too', () => {
    const quiet = said({ reportedAt: new Date(NOW - LOCATION_PAUSED_AFTER_MS - 1_000).toISOString() });

    expect(isStandingStill(arrived, quiet, NOW)).toBe(false);
    // Forty-four minutes with the app open and nothing heard: no location.
    expect(technicianMapStatus(arrived, quiet, NOW)).toBe('APP_OPEN');
    // Twelve minutes: behind, as before.
    expect(
      technicianMapStatus(
        { recordedAt: new Date(NOW - 12 * 60_000).toISOString(), app: { connected: true } },
        said({ reportedAt: new Date(NOW - 11 * 60_000).toISOString() }),
        NOW,
      ),
    ).toBe('LIVE_BEHIND');
  });

  it('is not when the phone is not recording', () => {
    expect(technicianMapStatus(arrived, said({ recording: 'OFF' }), NOW)).toBe('APP_OPEN');
  });

  it('is not while positions are waiting on the phone: it moved and the office has not been told where', () => {
    expect(isStandingStill(arrived, said({ queuedFixes: 14 }), NOW)).toBe(false);
    expect(technicianMapStatus(arrived, said({ queuedFixes: 14 }), NOW)).toBe('APP_OPEN');
  });

  it('is not on a report older than the position: that says nothing about the time since', () => {
    const before = said({ reportedAt: new Date(NOW - 50 * 60_000).toISOString() });

    expect(isStandingStill(arrived, before, NOW)).toBe(false);
  });

  it('is never said of somebody with no position', () => {
    expect(isStandingStill(null, said(), NOW)).toBe(false);
    expect(technicianMapStatus(null, said(), NOW)).toBe('APP_OPEN');
  });
});
