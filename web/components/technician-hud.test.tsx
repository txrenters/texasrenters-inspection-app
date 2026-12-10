import type { TechnicianPhone, TechnicianPosition } from '@texasrenters/shared';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MotionSample } from '@/lib/technician-motion';

import { TechnicianHud, type HudSubject } from './technician-hud';

/**
 * The panel along the bottom of the technician map (2026-12-09).
 *
 * It was drawn only for somebody who had sent a position. On 2026-12-08 the one
 * technician "online" had an app open on a phone that allows no location, so
 * picking them put nothing under the map at all, and the office took the speed
 * and the heading for removed ("the arrow indicator, the speed sensor, the
 * headings is gone"). It is there for everybody now, and says which of four
 * things is true: moving, standing still, behind, or no location to read.
 */

// Tuesday 2026-12-08, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const position = (ageMs: number, over: Partial<TechnicianPosition> = {}): TechnicianPosition =>
  ({
    id: 'ping-1',
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    accuracyMeters: 8,
    batteryPercent: null,
    headingDegrees: null,
    speedMetersPerSecond: null,
    recordedAt: ago(ageMs),
    technician: { id: 'tech-1', displayName: 'Dana Example' },
    ...over,
  }) as TechnicianPosition;

/** An iPhone that does not allow the app to use location, and said so a minute ago. */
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
} as TechnicianPhone['tracking'];

const phone = (app: Partial<TechnicianPhone['app']>, tracking: TechnicianPhone['tracking'] = null): TechnicianPhone => ({
  technicianId: 'tech-1',
  displayName: 'Dana Example',
  app: { connected: false, lastSeenAt: null, ...app },
  tracking,
});

const subject = (over: Partial<HudSubject> = {}): HudSubject => ({
  displayName: 'Dana Example',
  position: null,
  phone: null,
  ...over,
});

/** Two fixes eight seconds apart at 52 km/h, heading west-north-west: a drive. */
const DRIVE: MotionSample[] = [
  {
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: NOW - 16_000,
    accuracyMeters: 8,
    headingDegrees: 288,
    speedMetersPerSecond: 52 / 3.6,
  },
  {
    latitude: 29.9003,
    longitude: -95.5011,
    recordedAt: NOW - 8_000,
    accuracyMeters: 8,
    headingDegrees: 288,
    speedMetersPerSecond: 52 / 3.6,
  },
];

const panel = () => screen.getByRole('group');

beforeEach(() => {
  // The panel reads the clock for itself, once a second.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the panel for a phone that gives no location', () => {
  it('is drawn, and says the speed and the heading need a location', () => {
    render(
      <TechnicianHud
        nextStop={null}
        status="APP_OPEN"
        subject={subject({ phone: phone({ connected: true, lastSeenAt: ago(MINUTE) }, REFUSING) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveAttribute('data-hud', 'APP_OPEN');
    expect(panel()).toHaveTextContent('No location from Dana’s phone');
    expect(panel()).toHaveTextContent('Speed and heading need it.');
    expect(panel()).toHaveTextContent('App open now');
    // No dial reading nought: a zero would be a claim about a van.
    expect(panel()).not.toHaveTextContent('km/h');
  });

  it('says where the visit they started puts them, and that the app said so', () => {
    render(
      <TechnicianHud
        nextStop={null}
        // 9:12 AM in Texas.
        placed={{ propertyName: '2515 Example St', kind: 'STARTED', at: '2026-12-08T15:12:00.000Z' }}
        status="APP_OPEN"
        subject={subject({ phone: phone({ connected: true, lastSeenAt: ago(MINUTE) }, REFUSING) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveTextContent('Dana Example · at 2515 Example St');
    expect(panel()).toHaveTextContent('since 9:12 AM, by Start in the app');
  });

  it('says the last visit they finished put them there, when that is newer than any Start', () => {
    render(
      <TechnicianHud
        nextStop={null}
        // 12:51 PM in Texas.
        placed={{ propertyName: '2515 Example St', kind: 'FINISHED', at: '2026-12-08T18:51:00.000Z' }}
        status="OFFLINE"
        subject={subject({ phone: phone({ connected: false, lastSeenAt: ago(MINUTE) }, REFUSING) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveTextContent('Dana Example · last known at 2515 Example St');
    expect(panel()).toHaveTextContent('finished there at 12:51 PM, no position since');
    expect(panel()).not.toHaveTextContent('by Start in the app');
  });

  it('says an old position is not where the map is looking', () => {
    render(
      <TechnicianHud
        nextStop={null}
        status="OFFLINE"
        subject={subject({ position: position(4 * DAY) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveAttribute('data-hud', 'OFFLINE');
    expect(panel()).toHaveTextContent(/^Offline/);
    expect(panel()).toHaveTextContent('The map shows Dana’s planned day, not the old position.');
    expect(panel()).not.toHaveTextContent('km/h');
  });

  it('is left out for an account nobody has signed in to: there is no phone to describe', () => {
    const { container } = render(
      <TechnicianHud nextStop={null} status="NEVER_SIGNED_IN" subject={subject()} track={[]} />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe('the panel for a phone that is sending positions', () => {
  it('reads the speed and the heading off a drive', () => {
    render(
      <TechnicianHud
        nextStop={null}
        status="LIVE_DRIVING"
        subject={subject({ position: position(8_000) })}
        track={DRIVE}
      />,
    );

    expect(panel()).toHaveAttribute('data-hud', 'LIVE_DRIVING');
    expect(panel()).toHaveTextContent('52km/h');
    expect(panel()).toHaveTextContent('WNW');
    expect(panel()).toHaveTextContent('288°');
    expect(panel()).toHaveTextContent('Driving');
    expect(panel()).toHaveTextContent('Dana Example · 8 s ago');
  });

  it('reads nought standing still, names the property, and says why there is no heading', () => {
    render(
      <TechnicianHud
        current={{ name: '2515 Example St', onSiteSeconds: 25 * 60 }}
        nextStop={null}
        status="LIVE_STILL"
        subject={subject({ position: position(20_000) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveTextContent('0km/h');
    expect(panel()).toHaveTextContent('At 2515 Example St');
    expect(panel()).toHaveTextContent('There for 25 min. No heading while still.');
  });

  it('says since when, for somebody still whose phone has had nothing new to send', () => {
    // An iPhone standing still sends nothing; it is still recording.
    render(
      <TechnicianHud
        nextStop={null}
        status="LIVE_STILL"
        // 3:07 PM in Texas.
        subject={subject({ position: position(20 * MINUTE) })}
        track={[]}
      />,
    );

    expect(panel()).toHaveTextContent('Not moving');
    expect(panel()).toHaveTextContent('Dana Example · no movement since 3:07 PM');
  });

  it('shows no speed and no heading off a position minutes old, and says they come back', () => {
    render(
      <TechnicianHud
        nextStop={null}
        status="LIVE_BEHIND"
        subject={subject({ position: position(12 * MINUTE) })}
        // The last drive's fixes, twelve minutes old: never presented as now.
        track={DRIVE.map((sample) => ({ ...sample, recordedAt: sample.recordedAt - 12 * MINUTE }))}
      />,
    );

    expect(panel()).toHaveAttribute('data-hud', 'LIVE_BEHIND');
    expect(panel()).toHaveTextContent('–km/h');
    expect(panel()).not.toHaveTextContent('52');
    expect(panel()).not.toHaveTextContent('WNW');
    expect(panel()).toHaveTextContent('Last position 12 min ago');
    expect(panel()).toHaveTextContent('Speed and heading come back with the next position.');
  });

  it('says how far the next stop is and when they get there', () => {
    render(
      <TechnicianHud
        // 3:36 PM in Texas.
        nextStop={{ name: '1187 Testville Dr', driveSeconds: 9 * 60, arriveAt: '2026-12-08T21:36:00.000Z' }}
        status="LIVE_DRIVING"
        subject={subject({ position: position(8_000) })}
        track={DRIVE}
      />,
    );

    expect(panel()).toHaveTextContent('Next stop');
    expect(panel()).toHaveTextContent('1187 Testville Dr');
    expect(panel()).toHaveTextContent('9 min drive · arrives 3:36 PM');
  });
});
