import type { AssignedStop, JobberOnlyStop, TechnicianRoute } from '@texasrenters/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Motion } from '@/lib/technician-motion';

import { buildRoster, isOnTheDay, TechnicianRoster, type RosterEntry } from './technician-roster';

/**
 * Everybody out on the day, a row each.
 *
 * A row used to be a dot, a name and one line cut off mid-word, and it called
 * an open app with no location "online" over a map with nobody on it
 * (2026-12-08). These hold the row to the one status the rest of the map reads
 * and to saying why in whole sentences. The selected technician's day is no
 * longer under their row: it is `TechnicianDayPanel`, with its own tests.
 */

// Tuesday 2026-12-08, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;

const STOP: AssignedStop = {
  inspectionId: 'inspection-1',
  buildingId: 'building-1',
  propertyName: '10458 Example Ln',
  inspectionType: 'MOVE_IN',
  status: 'SCHEDULED',
  finishedAt: null,
};
const SECOND_STOP: AssignedStop = {
  inspectionId: 'inspection-2',
  buildingId: 'building-2',
  propertyName: '10276 Sample Green Ct',
  inspectionType: 'MOVE_OUT',
  status: 'SCHEDULED',
  finishedAt: null,
};
const DONE: AssignedStop = {
  ...SECOND_STOP,
  inspectionId: 'inspection-done',
  status: 'TECHNICIAN_SUBMITTED',
  finishedAt: '2026-12-08T16:40:00.000Z',
};

type Phone = NonNullable<Parameters<typeof buildRoster>[2]>[number];
const phone = (app: Partial<Phone['app']> = {}, tracking: Phone['tracking'] = null): Phone => ({
  technicianId: 'tech-1',
  displayName: 'Amy Example',
  app: { connected: false, lastSeenAt: null, ...app },
  tracking,
});
const REFUSING = {
  recording: 'OFF',
  stoppedBecause: 'FOREGROUND_DENIED',
  foregroundPermission: 'DENIED',
  backgroundPermission: 'DENIED',
  servicesEnabled: true,
  platform: 'ios',
  appVersion: '1.4.1',
  updateId: null,
  appState: 'active',
  lastFixAt: null,
  queuedFixes: 0,
  reportedAt: ago(MINUTE),
} as Phone['tracking'];

const position = (ageMs: number, connected = false) =>
  ({
    technicianId: 'tech-1',
    latitude: 29.9,
    longitude: -95.5,
    recordedAt: ago(ageMs),
    app: { connected, lastSeenAt: null },
  }) as NonNullable<RosterEntry['position']>;

const assignment = (stops: AssignedStop[] = [STOP], jobberOnly?: JobberOnlyStop[]) => ({
  technicianId: 'tech-1',
  displayName: 'Amy Example',
  stops,
  jobberOnly,
});

const DRIVING: Motion = {
  state: 'DRIVING',
  speedMetersPerSecond: 52 / 3.6,
  headingDegrees: 288,
  source: 'HANDSET',
  live: true,
  recordedAt: NOW - 8_000,
};

const row = (entries: RosterEntry[], over: Partial<Parameters<typeof TechnicianRoster>[0]> = {}) =>
  render(<TechnicianRoster entries={entries} now={NOW} onSelect={() => {}} {...over} />);

describe('who is on the roster', () => {
  it('gets their phone on the row they already have, and a phone alone adds no row', () => {
    const refusing = phone({ connected: true }, REFUSING);
    const roster = buildRoster([], [assignment()], [
      refusing,
      { ...refusing, technicianId: 'tech-idle', displayName: 'Nobody Booked' },
    ]);

    expect(roster).toHaveLength(1);
    expect(roster[0]?.phone).toBe(refusing);
  });

  it('keeps somebody with Jobber work alone on the day, and nobody with nothing', () => {
    const turnover: JobberOnlyStop = {
      jobberVisitId: 'visit-turnover',
      inspectionId: null,
      buildingId: 'building-9',
      propertyName: '300 Drum St',
      title: '300 Drum St - Zone 4 - Turnover',
      jobNumber: '21084',
      completed: false,
      why: 'Not an inspection, so not in the app',
    };

    expect(isOnTheDay(buildRoster([], [assignment([], [turnover])])[0]!)).toBe(true);
    expect(isOnTheDay(buildRoster([position(8_000)], [])[0]!)).toBe(false);
  });

  it('says which day is empty, not "today" for every date', () => {
    render(<TechnicianRoster dayPhrase="on Oct 5, 2026" entries={[]} onSelect={() => {}} />);
    expect(screen.getByText(/Nobody has work scheduled on Oct 5, 2026/)).toBeTruthy();
  });
});

describe('a row', () => {
  it('says live and driving, how fast and which way, and where to', () => {
    const route = {
      technicianId: 'tech-1',
      stops: [{ inspectionId: 'inspection-2' }, { inspectionId: 'inspection-1' }],
      legs: [{ durationSeconds: 540 }, { durationSeconds: 900 }],
      geometry: [[29.75, -95.37]],
      originOutsideServiceArea: false,
      unroutable: [],
    } as unknown as TechnicianRoute;

    row(buildRoster([position(8_000, true)], [assignment([STOP, SECOND_STOP])]), {
      motions: new Map([['tech-1', DRIVING]]),
      routes: new Map([['tech-1', route]]),
    });

    expect(screen.getByText('Live · driving')).toBeInTheDocument();
    expect(screen.getByTitle('52 km/h, heading WNW · 8 s ago')).toHaveTextContent('52 km/h, heading WNW · 8 s ago');
    // The route's first stop, not the first in the list it was handed.
    expect(screen.getByText('On the way to 10276 Sample Green Ct.')).toBeInTheDocument();
    expect(screen.getByRole('button').getAttribute('data-status')).toBe('LIVE_DRIVING');
  });

  it('never calls an open app with no location "live" or "online"', () => {
    const { container } = row(buildRoster([], [assignment()], [phone({ connected: true }, REFUSING)]));

    expect(screen.getByText('App open, no location')).toBeInTheDocument();
    expect(screen.getByText('Their phone does not allow the app to use location.')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Online|Live/);
  });

  it('says where the app puts them, for somebody whose phone gives no location', () => {
    const started: AssignedStop = { ...STOP, status: 'IN_PROGRESS', startedAt: '2026-12-08T21:03:00.000Z' };

    row(buildRoster([], [assignment([started])], [phone({ connected: true }, REFUSING)]));

    expect(
      screen.getByText('At 10458 Example Ln since 3:03 PM, by the visit they started.'),
    ).toBeInTheDocument();
  });

  it('says in full when an offline phone was last seen, and that its position is old', () => {
    const { container } = row(
      buildRoster([position(4 * 24 * 60 * MINUTE)], [assignment()], [
        phone({ lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true }),
      ]),
    );

    expect(screen.getByText('Offline')).toBeInTheDocument();
    // The whole line: at 280 pixels this read "Phone last seen Fri 5:0…".
    const detail = screen.getByText('Phone last seen Fri 5:03 PM');
    expect(detail.className).not.toMatch(/truncate/);
    expect(screen.getByText('Last position is 4 days old, so it is shown faded and not followed.')).toBeInTheDocument();
    expect(container.querySelector('.truncate')).toBeNull();
  });

  /** As #747 made the old row do: a narrow row breaks after a dot, never inside a time. */
  it('breaks the line beside the chip only after a dot, keeping the dot with the part before it', () => {
    const { container } = row(
      buildRoster([], [assignment()], [
        phone({ connected: false, lastSeenAt: '2026-12-04T23:03:00.000Z' }, {
          recording: 'OFF',
          stoppedBecause: 'FOREGROUND_DENIED',
          foregroundPermission: 'DENIED',
          backgroundPermission: 'DENIED',
          servicesEnabled: true,
          platform: 'ios',
          appVersion: '1.4.0',
          updateId: null,
          appState: 'background',
          lastFixAt: null,
          queuedFixes: 0,
          reportedAt: '2026-12-04T23:03:00.000Z',
        }),
      ]),
    );

    const detail = container.querySelector('[data-detail]')!;
    const parts = detail.getAttribute('title')!.split(' · ');
    expect(parts.length).toBeGreaterThan(1);
    const boxes = [...detail.children];
    expect(boxes.map((box) => box.textContent)).toEqual(
      parts.map((part, index) => (index < parts.length - 1 ? `${part}\u00a0·` : part)),
    );
    for (const box of boxes) expect(box.className).toMatch(/\binline-block\b/);
    // #747: the time is what the line is there to give, so nothing may cut it.
    for (const element of [detail, detail.parentElement!, ...boxes]) {
      expect(element.className).not.toMatch(/truncate|line-clamp|overflow-hidden|whitespace-nowrap|text-ellipsis/);
    }
  });

  it('says an account nobody has signed in to has never signed in, and nothing about a position', () => {
    const { container } = row(buildRoster([], [assignment()], [phone({ lastUsedAt: null, everSignedIn: false })]));

    expect(screen.getByText('Never signed in')).toBeInTheDocument();
    expect(
      screen.getByText('This account has never signed in to the app, so there is nothing to draw for Amy.'),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/No position/);
  });

  it('counts the day as Jobber does, done of all', () => {
    const closedInJobber: JobberOnlyStop = {
      jobberVisitId: 'visit-package',
      inspectionId: null,
      buildingId: null,
      propertyName: '200 Valley Trl',
      title: null,
      jobNumber: null,
      completed: true,
      why: 'In the app on November 25',
    };

    row(buildRoster([], [assignment([STOP, DONE], [closedInJobber])]));

    // The stop handed in and the visit closed in Jobber, of three.
    expect(screen.getByText('2 of 3 done')).toBeInTheDocument();
  });

  it('hands the page the technician when picked, and lists no stops under the row', () => {
    const onSelect = vi.fn();
    const { container } = row(buildRoster([position(8_000)], [assignment([STOP, SECOND_STOP])]), { onSelect });

    fireEvent.click(screen.getByRole('button', { name: /Amy Example/ }));

    expect(onSelect).toHaveBeenCalledWith('tech-1');
    // The day opens in its own panel: a row never grows a list.
    expect(container.textContent).not.toMatch(/10458 Example Ln/);
  });

  it('shows their colour on the map beside their name', () => {
    row(buildRoster([position(8_000)], [assignment()]), { colors: new Map([['tech-1', '#7c3aed']]) });

    expect(screen.getByTitle('Their colour on the map')).toHaveStyle({ backgroundColor: '#7c3aed' });
  });
});
