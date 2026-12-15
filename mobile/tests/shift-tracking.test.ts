/**
 * Recording where a technician is, during office hours while they are signed in.
 *
 * Three field reports shaped this file:
 *
 * - `startShiftTracking` threw from a Settings switch and took the app to its
 *   error screen, so it must never throw.
 * - The office map showed technicians only while the app was open at a
 *   property. Recording in the background had been made to depend on "Allow
 *   all the time", which almost no phone had, so every drive fell back to a
 *   watcher that stops when the app leaves the screen.
 * - A recording the OS killed stayed "started" -- neither platform can tell a
 *   registered task from a delivering one -- so nothing restarted it.
 */
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import {
  BACKGROUND_UPDATES,
  optionsFor,
  ensureShiftTracking,
  isShiftTrackingActive,
  keepWorthwhile,
  STALLED_AFTER_MS,
  startShiftTracking,
  stopShiftTracking,
} from '../src/location/shift-tracking';
import { runClockInOfficeHours, setClock, WEEKEND_NOW } from './office-hours-clock';

runClockInOfficeHours();

const mockHasServices = jest.fn();
const mockRequestForeground = jest.fn();
const mockRequestBackground = jest.fn();
const mockStartUpdates = jest.fn();
const mockReadLastKept = jest.fn(async () => null as unknown);
// Takes its arguments, because the mock below spreads into it: a zero-arity
// stub typechecks under jest (babel strips the types) and fails under `tsc`.
const mockRememberKept = jest.fn(async (..._args: unknown[]) => undefined);
// Defaults at declaration, not only in `beforeEach`: that hook calls
// `stopShiftTracking()` on its first line, before any of the assignments
// below have run, so a mock with no implementation returns undefined and the
// `.catch` on it throws before a single test starts.
const mockStopUpdates = jest.fn().mockResolvedValue(undefined);
const mockIsRegistered = jest.fn().mockResolvedValue(false);
const mockTaskOptions = jest.fn().mockResolvedValue(null);
const mockWatchPosition = jest.fn();
const mockAppendFixes = jest.fn();
const mockReadLastFixAt = jest.fn().mockResolvedValue(null);
const mockSendRecorded = jest.fn();
const mockAppState = { currentState: 'active' };

jest.mock('expo-location', () => ({
  hasServicesEnabledAsync: () => mockHasServices(),
  requestForegroundPermissionsAsync: () => mockRequestForeground(),
  requestBackgroundPermissionsAsync: () => mockRequestBackground(),
  startLocationUpdatesAsync: (...args: unknown[]) => mockStartUpdates(...args),
  watchPositionAsync: (...args: unknown[]) => mockWatchPosition(...args),
  stopLocationUpdatesAsync: (...args: unknown[]) => mockStopUpdates(...args),
  Accuracy: { Balanced: 3, High: 4 },
  ActivityType: { Other: 1 },
}));

// The native module will not load under jest-expo, and what it answers is
// pinned in `battery.test.ts`. Half charge, so a fix carries a real number.
jest.mock('expo-battery', () => ({ getBatteryLevelAsync: async () => 0.5 }));

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
  isTaskRegisteredAsync: (...args: unknown[]) => mockIsRegistered(...args),
  getTaskOptionsAsync: (...args: unknown[]) => mockTaskOptions(...args),
}));

// A getter, not the object itself: the factory runs when the module under test
// is imported, before `mockAppState` has been initialised.
jest.mock('react-native', () => ({
  // An object the tests change, made here because the factory runs before
  // anything declared above it has been initialised.
  Platform: { OS: 'android' },
  AppState: {
    get currentState() {
      return mockAppState.currentState;
    },
  },
}));

jest.mock('../src/location/location-storage', () => ({
  appendLocationFixes: (...args: unknown[]) => mockAppendFixes(...args),
  readLastFixAt: () => mockReadLastFixAt(),
  readLastKeptFix: () => mockReadLastKept(),
  rememberKeptFix: (...args: unknown[]) => mockRememberKept(...args),
}));

jest.mock('../src/location/location-sender', () => ({
  sendRecordedFixes: (...args: unknown[]) => mockSendRecorded(...args),
}));

/**
 * The task the module defines at load, captured before any `clearAllMocks`
 * forgets the call that registered it.
 */
const recordLocationsTask = (TaskManager.defineTask as unknown as jest.Mock).mock.calls[0][1] as (
  body: { data?: unknown; error?: unknown },
) => Promise<void>;

const TASK = 'texasrenters-shift-location';

/** The options an earlier build registered the task with. */
const earlierBuild = {
  accuracy: 3,
  timeInterval: 15_000,
  distanceInterval: 10,
  foregroundService: {
    notificationTitle: 'Recording your location',
    notificationBody: 'TexasRenters Inspect is on. Close the app to stop.',
    killServiceOnDestroy: true,
  },
};

beforeEach(async () => {
  // The foreground watcher is module state, which `clearAllMocks` does not
  // touch -- without this, the first test to start one leaves it set and every
  // later test skips watching because it thinks a shift is already running.
  await stopShiftTracking();
  jest.clearAllMocks();
  mockHasServices.mockResolvedValue(true);
  mockRequestForeground.mockResolvedValue({ granted: true });
  mockRequestBackground.mockResolvedValue({ granted: true });
  mockStartUpdates.mockResolvedValue(undefined);
  mockWatchPosition.mockResolvedValue({ remove: jest.fn() });
  mockStopUpdates.mockResolvedValue(undefined);
  mockIsRegistered.mockResolvedValue(false);
  mockTaskOptions.mockResolvedValue(null);
  mockAppendFixes.mockResolvedValue(undefined);
  mockReadLastFixAt.mockResolvedValue(null);
  mockSendRecorded.mockResolvedValue(undefined);
  mockAppState.currentState = 'active';
});

describe('starting a shift', () => {
  it('reports UNSUPPORTED instead of throwing when the binary has no location keys', async () => {
    // The reported crash. A build made before expo-location was added has no
    // `NSLocation*UsageDescription`, and the permission request throws rather
    // than reporting denial.
    mockRequestForeground.mockRejectedValue(
      new Error(
        'One of the `NSLocation*UsageDescription` keys must be present in Info.plist to be able to use geolocation.',
      ),
    );

    await expect(startShiftTracking()).resolves.toEqual({
      started: false,
      reason: 'UNSUPPORTED',
    });
  });

  it('still reports switched-off services separately from an unsupported build', async () => {
    // These are fixed in different places, so collapsing them would send
    // somebody to the wrong settings screen.
    mockHasServices.mockResolvedValue(false);

    await expect(startShiftTracking()).resolves.toEqual({
      started: false,
      reason: 'UNAVAILABLE',
    });
  });

  it('reports a refused location permission as denial, and records nothing', async () => {
    mockRequestForeground.mockResolvedValue({ granted: false });

    await expect(startShiftTracking()).resolves.toEqual({
      started: false,
      reason: 'FOREGROUND_DENIED',
    });
    expect(mockStartUpdates).not.toHaveBeenCalled();
    expect(mockWatchPosition).not.toHaveBeenCalled();
  });

  /**
   * The numbers the office asked for, pinned.
   *
   * Every other assertion here compares against `BACKGROUND_UPDATES` itself, so
   * none of them would notice these changing. The office (2026-09-22) wants to
   * watch a technician drive -- speed, heading, where they are now -- and at
   * fifteen seconds a van teleported a quarter of a mile at a time. Three
   * seconds is about fifty metres at motorway speed.
   *
   * The cost is battery, on a phone that also films video, so loosening this is
   * a decision somebody should have to make on purpose.
   */
  it('takes a fix every three seconds, densely enough to draw a road', () => {
    expect(BACKGROUND_UPDATES.timeInterval).toBe(3_000);
    // `High` is satellites. A Wi-Fi or tower fix carries no speed or course at
    // all, which is most of what the map is for.
    expect(BACKGROUND_UPDATES.accuracy).toBe(Location.Accuracy.High);
  });

  /**
   * This used to assert `distanceInterval` was 10, and that number was the
   * cause of the gap the time-tracker work found: a filter on *movement*
   * records nothing at all from a phone that is not moving, and on iOS it is
   * the only gate there is. A month of real jobs replayed on 2026-09-23 had 7
   * of 37 visits with no fix within 100 m of the property the technician had
   * demonstrably attended.
   *
   * The thinning moved into `keepWorthwhile`, which applies the same distance
   * and adds a floor. The OS is now asked for everything.
   */
  it('asks the OS for every fix, and thins them itself', () => {
    expect(BACKGROUND_UPDATES.distanceInterval).toBe(0);
  });

  it('records in the background with location allowed only while using the app', async () => {
    // The bug. "All the time" was required, almost no phone had it, and every
    // drive fell back to a watcher that stops when the app leaves the screen.
    mockRequestBackground.mockResolvedValue({ granted: false });

    await expect(startShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });
    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, BACKGROUND_UPDATES);
    expect(mockWatchPosition).not.toHaveBeenCalled();
  });

  describe('on iPhone', () => {
    const mockPlatform = (jest.requireMock('react-native') as { Platform: { OS: string } }).Platform;
    beforeEach(() => {
      mockPlatform.OS = 'ios';
    });
    afterEach(() => {
      mockPlatform.OS = 'android';
    });

    it('still asks for "all the time", which lets iOS relaunch a recording it ended', async () => {
      await startShiftTracking();

      expect(mockRequestBackground).toHaveBeenCalled();
    });

    it('does not let a failing "all the time" request stop the shift', async () => {
      mockRequestBackground.mockRejectedValue(new Error('activity result lost'));

      await expect(startShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });
    });
  });

  it('never asks Android for "all the time", which its build no longer declares', async () => {
    // Asked for, the manifest-less permission throws; and Google Play would
    // review background location for a permission that restarted nothing.
    await expect(startShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });

    expect(mockRequestBackground).not.toHaveBeenCalled();
  });

  it('watches in the foreground only when the task cannot start at all', async () => {
    // Expo Go, or a binary with no background mode.
    mockStartUpdates.mockRejectedValue(new Error('Background location has not been configured'));

    await expect(startShiftTracking()).resolves.toEqual({
      started: true,
      mode: 'FOREGROUND_ONLY',
    });
    expect(mockWatchPosition).toHaveBeenCalled();
  });

  it('records from satellites, which is what carries speed and heading', async () => {
    await startShiftTracking();

    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, expect.objectContaining({ accuracy: 4 }));
  });

  it('keeps recording when the app is swiped away, with its notification up', async () => {
    // Technicians clear their recent apps between visits; every swipe used to
    // end the recording mid-day.
    await startShiftTracking();

    expect(mockStartUpdates).toHaveBeenCalledWith(
      TASK,
      expect.objectContaining({
        foregroundService: expect.objectContaining({ killServiceOnDestroy: false }),
      }),
    );
  });

  it('never rejects, whatever the platform does', async () => {
    // Settings wraps this in try/finally with no catch, so a rejection reaches
    // nobody.
    for (const boom of [
      mockHasServices,
      mockRequestForeground,
      mockRequestBackground,
      mockStartUpdates,
      mockWatchPosition,
      mockIsRegistered,
    ]) {
      jest.clearAllMocks();
      mockHasServices.mockResolvedValue(true);
      mockRequestForeground.mockResolvedValue({ granted: true });
      mockRequestBackground.mockResolvedValue({ granted: true });
      mockStartUpdates.mockResolvedValue(undefined);
      mockWatchPosition.mockResolvedValue({ remove: jest.fn() });
      mockStopUpdates.mockResolvedValue(undefined);
      mockIsRegistered.mockResolvedValue(false);
      boom.mockRejectedValue(new Error('native failure'));

      await expect(startShiftTracking()).resolves.toBeDefined();
    }
  });
});

describe('a fix, as it is recorded', () => {
  const fix = {
    coords: { latitude: 29.5516, longitude: -95.1449, accuracy: 6, heading: 42, speed: 16.4 },
    timestamp: Date.parse('2026-09-16T15:52:00.000Z'),
  };

  it('is queued and then sent from the location task itself', async () => {
    const order: string[] = [];
    mockAppendFixes.mockImplementation(async () => {
      order.push('queued');
    });
    mockSendRecorded.mockImplementation(async () => {
      order.push('sent');
    });

    await recordLocationsTask({ data: { locations: [fix] } });

    expect(mockAppendFixes).toHaveBeenCalledWith([
      expect.objectContaining({ headingDegrees: 42, speedMetersPerSecond: 16.4 }),
    ]);
    // Queued first, so a send that fails -- or never finishes -- loses nothing.
    expect(order).toEqual(['queued', 'sent']);
  });

  /**
   * The column existed from the start and nothing ever filled it in, so every
   * ping ever stored says null. It answers the question the office asks each
   * time a trail stops: was the phone dead, or was the app killed?
   */
  it('carries how much charge the phone had', async () => {
    await recordLocationsTask({ data: { locations: [fix] } });

    expect(mockAppendFixes).toHaveBeenCalledWith([expect.objectContaining({ batteryPercent: 50 })]);
  });

  it('is nothing to send when the OS delivered nothing', async () => {
    await recordLocationsTask({ data: { locations: [] } });
    await recordLocationsTask({ error: new Error('location unavailable') });

    expect(mockAppendFixes).not.toHaveBeenCalled();
    expect(mockSendRecorded).not.toHaveBeenCalled();
  });

  it('reaches the same queue from the foreground watcher, and is sent', async () => {
    mockStartUpdates.mockRejectedValue(new Error('no background mode'));
    await startShiftTracking();

    const onFix = mockWatchPosition.mock.calls[0][1] as (location: unknown) => void;
    onFix(fix);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockAppendFixes).toHaveBeenCalledWith([
      expect.objectContaining({ latitude: 29.5516, longitude: -95.1449, accuracyMeters: 6 }),
    ]);
    expect(mockSendRecorded).toHaveBeenCalled();
  });
});

/**
 * A recording the OS stopped, which neither platform will admit to.
 *
 * `hasStartedLocationUpdatesAsync` asks whether the task has a location
 * consumer -- true for a task killed an hour ago. The last recorded fix is the
 * evidence that can be trusted.
 */
describe('a registered recording', () => {
  beforeEach(() => {
    mockIsRegistered.mockResolvedValue(true);
    mockTaskOptions.mockResolvedValue(BACKGROUND_UPDATES);
  });

  it('is restarted when nothing has been recorded for a while', async () => {
    mockReadLastFixAt.mockResolvedValue(Date.now() - STALLED_AFTER_MS - 1_000);

    await expect(ensureShiftTracking()).resolves.toBeNull();

    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, BACKGROUND_UPDATES);
    // In place: the Android service and its notification stay as they are.
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('is left alone while it is delivering', async () => {
    mockReadLastFixAt.mockResolvedValue(Date.now() - 20_000);

    await ensureShiftTracking();

    expect(mockStartUpdates).not.toHaveBeenCalled();
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('is given this build’s options, updated in place when only the updates changed', async () => {
    mockReadLastFixAt.mockResolvedValue(Date.now() - 20_000);
    mockTaskOptions.mockResolvedValue({ ...BACKGROUND_UPDATES, accuracy: 3 });

    await expect(startShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });

    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, BACKGROUND_UPDATES);
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('is stopped and started again when the service itself changed', async () => {
    // Whether the service survives a swipe is read by Android when the service
    // starts, so only a new service picks it up.
    mockReadLastFixAt.mockResolvedValue(Date.now() - 20_000);
    mockTaskOptions.mockResolvedValue(earlierBuild);

    await startShiftTracking();

    expect(mockStopUpdates).toHaveBeenCalledWith(TASK);
    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, BACKGROUND_UPDATES);
    expect(mockStopUpdates.mock.invocationCallOrder[0]).toBeLessThan(
      mockStartUpdates.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('is not stopped over options it could not read, only restarted if quiet', async () => {
    mockTaskOptions.mockResolvedValue(null);
    mockReadLastFixAt.mockResolvedValue(Date.now() - 20_000);

    await ensureShiftTracking();
    expect(mockStartUpdates).not.toHaveBeenCalled();

    mockReadLastFixAt.mockResolvedValue(Date.now() - STALLED_AFTER_MS - 1_000);
    await ensureShiftTracking();
    expect(mockStartUpdates).toHaveBeenCalledWith(TASK, BACKGROUND_UPDATES);
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('is not touched from the background, where Android refuses to start a service', async () => {
    mockAppState.currentState = 'background';
    mockTaskOptions.mockResolvedValue(earlierBuild);

    await ensureShiftTracking();

    expect(mockStartUpdates).not.toHaveBeenCalled();
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('keeps recording in the background when a restart is refused', async () => {
    // Falling back to the foreground watcher here would stop the drive being
    // recorded at all -- the opposite of the point.
    mockTaskOptions.mockResolvedValue(earlierBuild);
    mockStartUpdates.mockRejectedValue(new Error('ForegroundServiceStartNotAllowedException'));

    await expect(startShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });
    expect(mockWatchPosition).not.toHaveBeenCalled();
  });

  it('counts as a running shift', async () => {
    expect(await isShiftTrackingActive()).toBe(true);
  });
});

describe('a shift that is not running', () => {
  it('is started by the foreground check', async () => {
    await expect(ensureShiftTracking()).resolves.toEqual({ started: true, mode: 'BACKGROUND' });
    expect(mockStartUpdates).toHaveBeenCalled();
  });

  it('is not reported as running', async () => {
    expect(await isShiftTrackingActive()).toBe(false);
  });

  it('never throws from the check, whatever the OS says', async () => {
    // It is called from a timer and an AppState listener, neither of which has
    // anywhere to put an error.
    mockIsRegistered.mockRejectedValue(new Error('no location services'));
    mockRequestForeground.mockRejectedValue(new Error('no Info.plist keys'));

    await expect(ensureShiftTracking()).resolves.toBeDefined();
  });
});

/**
 * Only one recorder at a time.
 *
 * Production held two genuinely different fixes -- three to twenty-two metres
 * apart -- stamped with the same millisecond and uploaded in one batch, which
 * drew two markers for one technician.
 */
describe('the two recorders', () => {
  it('stops a registered task before watching in the foreground', async () => {
    // The task refuses to start, and one from an earlier session is registered.
    mockIsRegistered.mockResolvedValueOnce(false).mockResolvedValue(true);
    mockStartUpdates.mockRejectedValue(new Error('no background mode'));

    await expect(startShiftTracking()).resolves.toEqual({
      started: true,
      mode: 'FOREGROUND_ONLY',
    });

    expect(mockStopUpdates).toHaveBeenCalledWith(TASK);
    expect(mockWatchPosition).toHaveBeenCalled();
  });

  it('drops a foreground watch before starting the background task', async () => {
    const remove = jest.fn();
    mockWatchPosition.mockResolvedValue({ remove });
    mockStartUpdates.mockRejectedValueOnce(new Error('no background mode'));
    await startShiftTracking();

    await startShiftTracking();

    expect(remove).toHaveBeenCalled();
  });

  it('leaves nothing running after a stop', async () => {
    mockIsRegistered.mockResolvedValue(true);
    await stopShiftTracking();

    expect(mockStopUpdates).toHaveBeenCalled();
  });
});

/**
 * Which fixes reach the queue.
 *
 * The rule the OS used to apply, plus the floor it could not express. A moving
 * technician must produce exactly what they always did -- anything else is a
 * regression in the map and the routing that read this trail long before the
 * time tracker existed -- and a standing one must stop producing nothing.
 */
describe('thinning what the OS delivers', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 8, 23, 9, 0, seconds)).toISOString();
  /** Roughly 11 m per 0.0001 degrees of latitude in Texas. */
  const fixAt = (seconds: number, metresNorth = 0) => ({
    id: `fix-${seconds}-${metresNorth}`,
    latitude: 29.76 + metresNorth / 111_320,
    longitude: -95.37,
    recordedAt: at(seconds),
    accuracyMeters: 5,
    batteryPercent: 80,
    headingDegrees: null,
    speedMetersPerSecond: null,
  });

  beforeEach(() => {
    mockReadLastKept.mockResolvedValue(null);
    mockRememberKept.mockClear();
  });

  it('keeps the first fix it ever sees', async () => {
    const kept = await keepWorthwhile([fixAt(0)]);
    expect(kept).toHaveLength(1);
  });

  /** The old behaviour, unchanged: ten metres earns a fix. */
  it('keeps a fix that moved far enough', async () => {
    mockReadLastKept.mockResolvedValue({ latitude: 29.76, longitude: -95.37, at: Date.parse(at(0)) });

    const kept = await keepWorthwhile([fixAt(3, 40)]);

    expect(kept).toHaveLength(1);
  });

  it('drops one that moved barely at all, seconds after the last', async () => {
    mockReadLastKept.mockResolvedValue({ latitude: 29.76, longitude: -95.37, at: Date.parse(at(0)) });

    const kept = await keepWorthwhile([fixAt(3, 1), fixAt(6, 2)]);

    expect(kept).toHaveLength(0);
  });

  /**
   * The point of the change. A technician standing inside a property moves
   * nothing, and the tracker still has to be able to say they are there.
   */
  it('keeps one every half minute from a phone that has not moved', async () => {
    mockReadLastKept.mockResolvedValue({ latitude: 29.76, longitude: -95.37, at: Date.parse(at(0)) });

    // Ten minutes of a phone on a kitchen counter, a fix every three seconds.
    const standing = Array.from({ length: 200 }, (_, index) => fixAt(index * 3, 0));
    const kept = await keepWorthwhile(standing);

    // Six hundred seconds at one every thirty.
    expect(kept.length).toBeGreaterThanOrEqual(19);
    expect(kept.length).toBeLessThanOrEqual(21);
  });

  /** Thinned against the last kept fix, or a slow walk vanishes a metre at a time. */
  it('does not let a slow walk thin itself away', async () => {
    mockReadLastKept.mockResolvedValue({ latitude: 29.76, longitude: -95.37, at: Date.parse(at(0)) });

    // A metre every three seconds: under the distance each time, but it adds up.
    const walk = Array.from({ length: 30 }, (_, index) => fixAt((index + 1) * 3, index + 1));
    const kept = await keepWorthwhile(walk);

    expect(kept.length).toBeGreaterThan(1);
  });

  it('remembers where it left off, for the next batch', async () => {
    await keepWorthwhile([fixAt(0), fixAt(3, 40)]);

    expect(mockRememberKept).toHaveBeenCalledWith(
      expect.objectContaining({ at: Date.parse(at(3)) }),
    );
  });

  it('writes nothing when the whole batch is thinned away', async () => {
    mockReadLastKept.mockResolvedValue({ latitude: 29.76, longitude: -95.37, at: Date.parse(at(0)) });

    expect(await keepWorthwhile([fixAt(3, 1)])).toHaveLength(0);
  });
});

describe('the rate, following the technician (2026-10-06)', () => {
  const HOUSE = { latitude: 29.7604, longitude: -95.3698 };
  const located = (minutesAgo: number, metresNorth = 0) => ({
    coords: {
      latitude: HOUSE.latitude + metresNorth / 111_320,
      longitude: HOUSE.longitude,
      accuracy: 6,
      heading: null,
      speed: null,
    },
    timestamp: Date.now() - minutesAgo * 60_000,
  });

  afterEach(async () => {
    // The next shift starts dense: the profile is module state.
    await stopShiftTracking();
  });

  it('settles after five minutes in one place, and goes dense again on leaving', async () => {
    await recordLocationsTask({ data: { locations: [located(6), located(1, 15)] } });
    expect(mockStartUpdates).toHaveBeenLastCalledWith(TASK, optionsFor('SETTLED'));
    expect(optionsFor('SETTLED').timeInterval).toBe(30_000);
    expect(optionsFor('SETTLED').accuracy).toBe(Location.Accuracy.High);

    await recordLocationsTask({ data: { locations: [located(0, 400)] } });
    expect(mockStartUpdates).toHaveBeenLastCalledWith(TASK, BACKGROUND_UPDATES);
  });

  it('keeps the dense rate while the technician is still on the move', async () => {
    await recordLocationsTask({ data: { locations: [located(2), located(1, 300), located(0, 600)] } });
    expect(mockStartUpdates).not.toHaveBeenCalled();
  });

  it('is not settled by a backlog delivered after an outage', async () => {
    await recordLocationsTask({ data: { locations: [located(60), located(40)] } });
    expect(mockStartUpdates).not.toHaveBeenCalled();
  });
});

/**
 * Office hours only (the office, 2026-11-24): Monday to Friday, 7 AM to 6 PM
 * Texas time, never on a weekend or a holiday. Nothing is recorded or sent
 * outside them, and the recording stops itself when they end.
 */
describe('outside office hours', () => {
  const at = (iso: string) => ({
    coords: { latitude: 29.5516, longitude: -95.1449, accuracy: 6, heading: null, speed: null },
    timestamp: Date.parse(iso),
  });

  it('starts nothing at the weekend, and asks for no permission', async () => {
    setClock(WEEKEND_NOW);

    await expect(startShiftTracking()).resolves.toEqual({ started: false, reason: 'OFF_HOURS' });
    expect(mockRequestForeground).not.toHaveBeenCalled();
    expect(mockStartUpdates).not.toHaveBeenCalled();
    expect(mockWatchPosition).not.toHaveBeenCalled();
  });

  it('stops a recording still running when the check finds the day is over', async () => {
    mockIsRegistered.mockResolvedValue(true);
    setClock(WEEKEND_NOW);

    await expect(ensureShiftTracking()).resolves.toEqual({ started: false, reason: 'OFF_HOURS' });
    expect(mockStopUpdates).toHaveBeenCalledWith(TASK);
    expect(mockStartUpdates).not.toHaveBeenCalled();
  });

  it('records nothing the task is handed after 6 PM, and stops itself', async () => {
    mockIsRegistered.mockResolvedValue(true);
    setClock(Date.parse('2026-11-25T00:05:00.000Z')); // Tuesday 6:05 PM in Texas

    await recordLocationsTask({ data: { locations: [at('2026-11-25T00:04:00.000Z')] } });

    expect(mockAppendFixes).not.toHaveBeenCalled();
    expect(mockSendRecorded).not.toHaveBeenCalled();
    expect(mockStopUpdates).toHaveBeenCalledWith(TASK);
  });

  it('keeps the part of a batch from before 6 PM, then stops', async () => {
    mockIsRegistered.mockResolvedValue(true);
    setClock(Date.parse('2026-11-25T00:00:30.000Z')); // Tuesday 6:00:30 PM

    await recordLocationsTask({
      data: { locations: [at('2026-11-24T23:59:50.000Z'), at('2026-11-25T00:00:10.000Z')] },
    });

    expect(mockAppendFixes).toHaveBeenCalledWith([
      expect.objectContaining({ recordedAt: '2026-11-24T23:59:50.000Z' }),
    ]);
    expect(mockStopUpdates).toHaveBeenCalledWith(TASK);
  });

  it('keeps recording through office hours', async () => {
    mockIsRegistered.mockResolvedValue(true);

    await recordLocationsTask({ data: { locations: [at('2026-11-24T15:59:00.000Z')] } });

    expect(mockAppendFixes).toHaveBeenCalled();
    expect(mockStopUpdates).not.toHaveBeenCalled();
  });

  it('does not record from the foreground watcher once the day is over', async () => {
    mockStartUpdates.mockRejectedValue(new Error('no background mode'));
    await startShiftTracking();
    const onFix = mockWatchPosition.mock.calls[0][1] as (location: unknown) => void;

    onFix(at('2026-11-25T00:30:00.000Z')); // Tuesday 6:30 PM
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockAppendFixes).not.toHaveBeenCalled();
  });
});
