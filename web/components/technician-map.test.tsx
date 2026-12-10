import type {
  JobberOnlyStop,
  PropertyPosition,
  TechnicianPhone,
  TechnicianPosition,
} from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RowStatus } from '@/lib/technician-status';

/**
 * The technician map as a whole, from what the page hands it to what is drawn
 * (2026-12-09).
 *
 * Mounted through the console's shared map on purpose. The markers' labels and
 * the page's word for each phone were first handed to the map and dropped
 * there, one component short of the markers: every part had its own passing
 * test, and no marker said what its row said.
 */

/** The map the label fit reads where points fall on, when a test gives it one. */
const labelMap = vi.hoisted(() => ({ current: undefined as unknown }));

// No WebGL here: a marker is a plain element, clicked as the map would click it.
vi.mock('react-map-gl/mapbox', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  FullscreenControl: () => null,
  NavigationControl: () => null,
  Layer: () => null,
  Marker: ({
    children,
    onClick,
  }: {
    children?: React.ReactNode;
    onClick?: (event: { originalEvent: { stopPropagation: () => void } }) => void;
  }) => (
    <div
      data-testid="marker"
      onClick={() => onClick?.({ originalEvent: { stopPropagation: () => undefined } })}
    >
      {children}
    </div>
  ),
  Popup: ({ children }: { children?: React.ReactNode }) => <div data-testid="popup">{children}</div>,
  Source: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useMap: () => labelMap,
}));
vi.mock('mapbox-gl/dist/mapbox-gl.css', () => ({}));
vi.mock('@/components/mapbox-token', () => ({ MAPBOX_TOKEN: 'pk.test', mapboxTokenProblem: () => null }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));

const { TechnicianMap } = await import('./technician-map');

// Tuesday 2026-12-08, 3:27 PM in Texas.
const NOW = Date.parse('2026-12-08T21:27:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const property = (id: string, name: string, at: number): PropertyPosition =>
  ({
    id,
    name,
    addressLine1: name,
    city: 'Houston',
    state: 'TX',
    postalCode: '77044',
    latitude: 29.86 + at / 100,
    longitude: -95.2 - at / 100,
    geocodePrecision: 'ROOFTOP',
    enterRadiusMeters: 40,
    exitRadiusMeters: 80,
    geofenceMoved: false,
    isDemo: false,
    tbpEnrolled: true,
    tbpGroup: null,
  }) as PropertyPosition;

const THEIRS = property('building-1', '2515 Example St', 1);
const ALSO_THEIRS = property('building-2', '1187 Testville Dr', 2);
const SOMEBODY_ELSES = property('building-3', '4371 Pretend Oaks', 3);
const PROPERTIES = [THEIRS, ALSO_THEIRS, SOMEBODY_ELSES];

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
} as TechnicianPhone['tracking'];

const NO_LOCATION: TechnicianPhone = {
  technicianId: 'tech-1',
  displayName: 'Dana Example',
  app: { connected: true, lastSeenAt: ago(MINUTE) },
  tracking: REFUSING,
};

type MapProps = Parameters<typeof TechnicianMap>[0];

function mount(props: Partial<MapProps> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TechnicianMap now={NOW} positions={[]} properties={PROPERTIES} {...props} />
    </QueryClientProvider>,
  );
}

/** Picked, as the page hands them over: who, and what their phone is doing. */
const picked = (
  status: RowStatus,
  over: { position?: TechnicianPosition | null; phone?: TechnicianPhone | null; jobberOnly?: JobberOnlyStop[] } = {},
): Partial<MapProps> => ({
  selectedTechnicianId: 'tech-1',
  selected: {
    status,
    entry: {
      technicianId: 'tech-1',
      displayName: 'Dana Example',
      position: over.position ?? null,
      phone: over.phone ?? null,
      jobberOnly: over.jobberOnly ?? [],
    },
  },
});

/** Whether a property's disc is on the map, by the title every disc carries. */
const drawn = (name: string) => Boolean(document.querySelector(`[title^="${name}"]`));

beforeEach(() => {
  // The bottom panel reads the clock for itself.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one technician's day on the map (the office, 2026-12-08)", () => {
  const theirDay = new Set(['building-1', 'building-2']);

  it("draws their scheduled properties and hides everybody else's", () => {
    mount({ ...picked('LIVE_STILL'), highlightedBuildingIds: theirDay, onlyHighlighted: true });

    expect(drawn('2515 Example St')).toBe(true);
    expect(drawn('1187 Testville Dr')).toBe(true);
    expect(drawn('4371 Pretend Oaks')).toBe(false);
  });

  it('brings every property back when asked to show them all', () => {
    mount({ ...picked('LIVE_STILL'), highlightedBuildingIds: theirDay, onlyHighlighted: false });

    expect(drawn('4371 Pretend Oaks')).toBe(true);
  });

  it('still draws a property the reader searched for or picked, which they asked to see', () => {
    mount({
      ...picked('LIVE_STILL'),
      highlightedBuildingIds: theirDay,
      onlyHighlighted: true,
      searchedPropertyIds: new Set(['building-3']),
    });

    expect(drawn('4371 Pretend Oaks')).toBe(true);
  });

  it('draws every property while nobody is picked', () => {
    mount();

    expect(PROPERTIES.every((each) => drawn(each.name))).toBe(true);
  });

  it('marks the office, where the day starts from, only while a day is open', () => {
    const { unmount } = mount();
    expect(screen.queryByText('Office')).not.toBeInTheDocument();
    unmount();

    mount({ ...picked('LIVE_STILL'), highlightedBuildingIds: theirDay, onlyHighlighted: true });
    expect(screen.getByText('Office')).toBeInTheDocument();
  });

  it('tags an open Jobber visit, which no route line reaches, and not a closed one', () => {
    const jobber = (buildingId: string, completed: boolean): JobberOnlyStop => ({
      jobberVisitId: `visit-${buildingId}`,
      inspectionId: null,
      buildingId,
      propertyName: buildingId,
      title: 'Work order',
      jobNumber: '4411',
      completed,
      why: 'A work order, done in Jobber.',
    });

    mount({
      ...picked('LIVE_STILL', { jobberOnly: [jobber('building-1', false), jobber('building-2', true)] }),
      highlightedBuildingIds: theirDay,
      onlyHighlighted: true,
    });

    expect(screen.getAllByText('Jobber visit')).toHaveLength(1);
  });
});

describe('a technician’s marker', () => {
  it('says what the page says about their phone, not what their position alone would', () => {
    // Twenty minutes since the last position, on a phone that reported a
    // minute ago that it is recording with nothing waiting: standing still.
    // The position alone reads "behind".
    mount({
      positions: [position(20 * MINUTE)],
      statuses: new Map<string, RowStatus>([['tech-1', 'LIVE_STILL']]),
    });

    const marker = document.querySelector('[data-status]');
    expect(marker).toHaveAttribute('data-status', 'LIVE_STILL');
    expect(marker).toHaveTextContent('Dana · not moving');
    expect(marker?.querySelector('[data-pin="behind"]')).toBeNull();
  });

  it('wears a clock and says how old the position is, three to thirty minutes behind', () => {
    mount({
      positions: [position(12 * MINUTE)],
      statuses: new Map<string, RowStatus>([['tech-1', 'LIVE_BEHIND']]),
    });

    const marker = document.querySelector('[data-status="LIVE_BEHIND"]');
    expect(marker).toHaveTextContent('Dana · 12 min ago');
    expect(marker?.querySelector('[data-pin="behind"]')).not.toBeNull();
  });

  it('says when it was last seen, once the position is history', () => {
    // Friday 5:03 PM in Texas, four days before.
    mount({
      positions: [position(0, { recordedAt: '2026-12-04T23:03:00.000Z' })],
      statuses: new Map<string, RowStatus>([['tech-1', 'OFFLINE']]),
    });

    expect(document.querySelector('[data-status="OFFLINE"]')).toHaveTextContent('Dana · last seen Fri 5:03 PM');
  });
});

describe('somebody whose phone gives no location', () => {
  const PLACED = [
    {
      technicianId: 'tech-1',
      displayName: 'Dana Example',
      latitude: THEIRS.latitude,
      longitude: THEIRS.longitude,
      propertyName: '2515 Example St',
      kind: 'STARTED' as const,
      // 9:12 AM in Texas.
      at: '2026-12-08T15:12:00.000Z',
    },
  ];

  it('is on the map at the visit they started, and the mark says it is not from GPS', () => {
    const onSelectTechnician = vi.fn();
    mount({ onSelectTechnician, placedByApp: PLACED });

    const mark = document.querySelector('[data-placed-by-app="tech-1"]');
    expect(mark).toHaveTextContent('Dana · by the app, no GPS');
    expect(mark).toHaveAttribute('title', expect.stringContaining('Not from GPS'));

    // And picking it picks them, as picking a marker does.
    fireEvent.click(mark!);
    expect(onSelectTechnician).toHaveBeenCalledWith('tech-1');
  });

  it('says since when once they are picked, and has the panel along the bottom', () => {
    mount({ ...picked('APP_OPEN', { phone: NO_LOCATION }), placedByApp: PLACED });

    const mark = document.querySelector('[data-placed-by-app="tech-1"]');
    expect(mark).toHaveTextContent('Dana · here since 9:12 AM');
    expect(mark).toHaveTextContent('from Start in the app, not GPS');

    const panel = document.querySelector('[data-hud="APP_OPEN"]');
    expect(panel).toHaveTextContent('No location from Dana’s phone');
    expect(panel).toHaveTextContent('Dana Example · at 2515 Example St');
  });

  it('says the last visit they finished placed them, when that is newer than any Start', () => {
    const finished = [{ ...PLACED[0]!, kind: 'FINISHED' as const, at: '2026-12-08T18:51:00.000Z' }];
    mount({ ...picked('APP_OPEN', { phone: NO_LOCATION }), placedByApp: finished });

    const mark = document.querySelector('[data-placed-by-app="tech-1"]');
    expect(mark).toHaveTextContent('Dana · finished here 12:51 PM');
    expect(mark).toHaveTextContent('the last visit they finished, not GPS');
    expect(mark).not.toHaveTextContent('here since');
    expect(mark).toHaveAttribute('title', expect.stringContaining('the last visit they finished'));
  });

  it('has no panel when the account has never been signed in to', () => {
    mount(picked('NEVER_SIGNED_IN'));

    expect(document.querySelector('[data-hud]')).toBeNull();
  });
});

describe('what the map follows', () => {
  it('follows a position that says where they are', () => {
    const onFollowingChange = vi.fn();
    const fresh = position(8_000);
    mount({ ...picked('LIVE_STILL', { position: fresh }), onFollowingChange, positions: [fresh] });

    expect(onFollowingChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: /Following Dana Example/ })).toBeInTheDocument();
  });

  it('never follows a position that is days old: the day is framed instead', () => {
    // Picking somebody last seen on Friday flew the map to where they were on
    // Friday, and cut today's route there.
    const onFollowingChange = vi.fn();
    const old = position(4 * DAY);
    mount({ ...picked('OFFLINE', { position: old }), onFollowingChange, positions: [old] });

    expect(onFollowingChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole('button', { name: /Following/ })).not.toBeInTheDocument();
    expect(document.querySelector('[data-hud="OFFLINE"]')).toHaveTextContent(
      'The map shows Dana’s planned day, not the old position.',
    );
  });
});

/** The canvas the office approved on 2026-12-10. */
describe('the picked technician’s day on the map', () => {
  const onSite = (placeId: string, from: number, to: number) => ({
    kind: 'ONSITE' as const,
    placeId,
    startedAt: new Date(NOW - from * MINUTE).toISOString(),
    endedAt: new Date(NOW - to * MINUTE).toISOString(),
    seconds: (from - to) * 60,
    quietSeconds: 0,
    distanceMeters: null,
    stop: null,
  });
  const reading = {
    stretches: [onSite('building-2', 300, 245), onSite('building-1', 200, 160)],
    places: [
      { id: 'building-1', name: THEIRS.name, latitude: THEIRS.latitude, longitude: THEIRS.longitude, inspectionIds: [], jobber: [] },
      { id: 'building-2', name: ALSO_THEIRS.name, latitude: ALSO_THEIRS.latitude, longitude: ALSO_THEIRS.longitude, inspectionIds: [], jobber: [] },
    ],
    firstFixAt: null,
    lastFixAt: null,
    totals: { onSiteSeconds: 95 * 60, drivingSeconds: 0, stopSeconds: 0, generalSeconds: 0, stops: 0 },
  };

  it('numbers each property in the order it was reached, with its time on site', () => {
    mount({ ...picked('LIVE_STILL'), reading });

    expect(document.querySelector('[data-reached="1"]')).toHaveTextContent(`1·${ALSO_THEIRS.name}·55 min`);
    expect(document.querySelector('[data-reached="2"]')).toHaveTextContent(`2·${THEIRS.name}·40 min`);
  });

  /** Production, 2026-12-10: the first property's label was hidden under the second's, a few streets away. */
  it('keeps only the number of a label that would cover the one before it', () => {
    // Every point falls in one place on the screen. Whatever else the page
    // asks of the map -- the camera, the tilt -- is answered with nothing.
    labelMap.current = new Proxy(
      {},
      {
        get: (_, key) =>
          key === 'project'
            ? () => ({ x: 100, y: 100 })
            : key === 'getContainer'
              ? () => document.createElement('div')
              : key === 'getCanvas'
                ? () => ({ width: 0, height: 0 })
                : () => undefined,
      },
    );
    try {
      mount({ ...picked('LIVE_STILL'), reading });

      expect(document.querySelector('[data-reached="1"]')).toHaveTextContent(`1·${ALSO_THEIRS.name}·55 min`);
      expect(document.querySelector('[data-reached="2"]')).toHaveAttribute('data-whole', 'false');
      expect(document.querySelector('[data-reached="2"]')).toHaveTextContent(/^2$/);
    } finally {
      labelMap.current = undefined;
    }
  });

  it('says a day that is over has no live arrow or speed, instead of the panel along the bottom', () => {
    mount({ ...picked('LIVE_STILL'), live: false, reading });

    expect(screen.getByRole('note')).toHaveTextContent('Dana’s day is over: no live arrow or speed here.');
    expect(document.querySelector('[data-hud]')).toBeNull();
  });
});
