/**
 * An iPhone's session, kept where the phone can reach it behind the lock
 * screen (2026-12-09).
 *
 * Production, 2026-11-24 to 2026-12-04: on busy days a third to a half of a
 * technician's positions reached the office map 1.5 to 2 hours late -- 2,281 of
 * one day's 4,203 -- and the map read them "Offline" while they worked. Every
 * technician's phone is an iPhone.
 *
 * The session lived in the keychain's default class, "when unlocked". The app
 * keeps running behind the lock screen to record location, and renewing there
 * was forbidden, because a renewed token that cannot be saved signs the
 * technician out. So a phone sent for as long as the token it was locked with
 * stayed good, an hour, and then held everything until the app was next on
 * screen.
 *
 * It is kept "after first unlock, this device only" now, and an iPhone off
 * screen renews once its keychain has taken a test write. These pin down the
 * move from the old place, that nothing retired is ever offered again, and a
 * whole working day in a pocket against a server that ends every session at
 * the first replay.
 */
jest.mock('../src/config/environment', () => ({
  environment: {
    apiBaseUrl: 'https://api.test.invalid',
    apiBaseUrls: ['https://api.test.invalid'],
  },
}));

/* eslint-disable import/first */
import * as SecureStore from 'expo-secure-store';
import { Storage as SQLiteStorage } from 'expo-sqlite/kv-store';
import { AppState, Platform } from 'react-native';

import { deviceId } from '../src/auth/device-id';
import {
  getSession,
  resetSessionCache,
  sessionMaySaveNow,
  SessionUnavailableError,
  signOut,
} from '../src/auth/session';
import { sessionStorage as whatTheSessionUses } from '../src/auth/session-storage';
import { resetSessionStorageProbe, sessionStorage } from '../src/auth/session-storage.native';
import type { QueuedFix } from '../src/location/location-queue';
import { drainLocationQueue, resetLocationSender, sendRecordedFixes } from '../src/location/location-sender';
import { appendLocationFixes, readLocationQueue, writeLocationQueue } from '../src/location/location-storage';
import { AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, keychain, WHEN_UNLOCKED } from './fake-keychain';
import { runClockInOfficeHours, setClock } from './office-hours-clock';
/* eslint-enable import/first */

runClockInOfficeHours();

const KEY = 'texasrenters.session';
/** The old place: the names every build before this one wrote, in the default class. */
const OLD = { count: `${KEY}.chunks`, first: `${KEY}.0` };
/** The new place. */
const NEW = { count: `${KEY}.afu.chunks`, first: `${KEY}.afu.0`, moved: `${KEY}.afu.moved` };

const appIs = (state: 'active' | 'background') =>
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
const platformIs = (os: 'ios' | 'android') =>
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true, writable: true });

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** An unsigned JWT shape -- nothing here verifies signatures, by design. */
function token(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}
const accessFor = (seconds: number) =>
  token({ sub: 'auth-user', iat: nowSeconds(), exp: nowSeconds() + seconds });
const stored = (accessToken: string, refreshToken: string) => JSON.stringify({ accessToken, refreshToken });

/** A session as a build before this one left it: in the default class. */
async function keptTheOldWay(value: string) {
  await SecureStore.setItemAsync(OLD.first, value);
  await SecureStore.setItemAsync(OLD.count, '1');
}

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

const answer = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const refreshTokensOffered = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/auth/refresh'))
    .map(([, init]) => (JSON.parse(String(init.body)) as { refreshToken: string }).refreshToken);

beforeEach(async () => {
  keychain.wipe();
  fetchMock.mockReset();
  resetSessionCache();
  resetSessionStorageProbe();
  resetLocationSender();
  platformIs('ios');
  appIs('active');
  await SQLiteStorage.removeItem(KEY);
  await writeLocationQueue([]);
  jest.clearAllMocks();
});

it('is the adapter these tests run: the session keeps itself in the keychain', () => {
  expect(whatTheSessionUses).toBe(sessionStorage);
});

describe('where an iPhone keeps the session', () => {
  it('writes it in the class a locked phone can reach, on this phone only', async () => {
    await sessionStorage.setItem(KEY, 'a session');

    expect(keychain.classOf(NEW.first)).toBe(AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY);
    expect(keychain.classOf(NEW.count)).toBe(AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY);
    // And nothing under the old names.
    expect(keychain.classOf(OLD.first)).toBeUndefined();
  });

  it('reads and writes it behind the lock screen', async () => {
    await sessionStorage.setItem(KEY, 'a session');
    keychain.lock();

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('a session');
    await expect(sessionStorage.setItem(KEY, 'a renewed session')).resolves.toBeUndefined();
    await expect(sessionStorage.getItem(KEY)).resolves.toBe('a renewed session');
  });

  it('cannot be reached on a phone switched on and not yet unlocked, and says so', async () => {
    await sessionStorage.setItem(KEY, 'a session');
    keychain.restart();

    // Thrown, never answered as "nothing stored": that would read as signed out.
    await expect(sessionStorage.getItem(KEY)).rejects.toThrow('not allowed');
    await expect(sessionStorage.setItem(KEY, 'another')).rejects.toThrow('not allowed');

    keychain.unlock();
    await expect(sessionStorage.getItem(KEY)).resolves.toBe('a session');
  });

  it('keeps a value too long for one item, and lets go of the pieces a shorter one no longer needs', async () => {
    const long = 'x'.repeat(5_000);
    await sessionStorage.setItem(KEY, long);
    expect(keychain.peek(NEW.count)).toBe('3');
    await expect(sessionStorage.getItem(KEY)).resolves.toBe(long);

    await sessionStorage.setItem(KEY, 'short');

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('short');
    expect(keychain.keys()).not.toContain(`${KEY}.afu.1`);
    expect(keychain.keys()).not.toContain(`${KEY}.afu.2`);
  });

  it('leaves Android exactly where it was: the old names, and no class asked for', async () => {
    platformIs('android');

    await sessionStorage.setItem(KEY, 'a session');

    expect(keychain.keys()).toEqual([OLD.first, OLD.count]);
    for (const call of (SecureStore.setItemAsync as jest.Mock).mock.calls) expect(call).toHaveLength(2);
    await expect(sessionStorage.getItem(KEY)).resolves.toBe('a session');
    await sessionStorage.removeItem(KEY);
    expect(keychain.keys()).toEqual([]);
  });
});

describe('a session kept the old way, the first time this build reads it', () => {
  it('is moved to the new place, and the old one is let go of', async () => {
    await keptTheOldWay('the session');
    expect(keychain.classOf(OLD.first)).toBe(WHEN_UNLOCKED);

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('the session');

    expect(keychain.peek(NEW.first)).toBe('the session');
    expect(keychain.classOf(NEW.first)).toBe(AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY);
    expect(keychain.peek(NEW.moved)).toBe('1');
    expect(keychain.classOf(OLD.first)).toBeUndefined();
    expect(keychain.classOf(OLD.count)).toBeUndefined();
    // And from then on it is there behind the lock screen.
    keychain.lock();
    await expect(sessionStorage.getItem(KEY)).resolves.toBe('the session');
  });

  it('cannot be read from a locked phone, which is thrown on and moves nothing', async () => {
    await keptTheOldWay('the session');
    keychain.lock();

    await expect(sessionStorage.getItem(KEY)).rejects.toThrow('not allowed');

    expect(keychain.peek(OLD.first)).toBe('the session');
    expect(keychain.classOf(NEW.first)).toBeUndefined();
    expect(keychain.classOf(NEW.moved)).toBeUndefined();

    keychain.unlock();
    await expect(sessionStorage.getItem(KEY)).resolves.toBe('the session');
    expect(keychain.peek(NEW.first)).toBe('the session');
  });

  it('is left where it was when the move is cut short, and moved at the next read', async () => {
    await keptTheOldWay('the session');
    // The copy goes in; the note that says how many pieces it has does not.
    const write = SecureStore.setItemAsync as jest.Mock;
    write.mockImplementationOnce(write.getMockImplementation()!).mockRejectedValueOnce(new Error('cut short'));

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('the session');

    expect(keychain.peek(OLD.first)).toBe('the session');
    expect(keychain.classOf(NEW.moved)).toBeUndefined();

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('the session');
    expect(keychain.classOf(OLD.first)).toBeUndefined();
    expect(keychain.peek(NEW.moved)).toBe('1');
  });

  it('is moved from plaintext SQLite too, where the earliest builds kept it', async () => {
    await SQLiteStorage.setItem(KEY, 'a very old session');

    await expect(sessionStorage.getItem(KEY)).resolves.toBe('a very old session');

    expect(keychain.peek(NEW.first)).toBe('a very old session');
    await expect(SQLiteStorage.getItem(KEY)).resolves.toBeNull();
  });

  it('is never read again once moved, whatever is left in the old place', async () => {
    await keptTheOldWay('the session');
    await sessionStorage.getItem(KEY);
    // An old item that was not deleted after all, holding a token retired long ago.
    await keptTheOldWay('a retired session');

    await sessionStorage.removeItem(KEY);

    await expect(sessionStorage.getItem(KEY)).resolves.toBeNull();
  });

  it('is not brought back by a sign-in and a sign-out made while it could not be deleted', async () => {
    await keptTheOldWay('a retired session');
    keychain.lock();
    // Behind the lock screen the old item cannot be read, written or deleted.
    await sessionStorage.setItem(KEY, 'a new session');
    expect(keychain.peek(OLD.first)).toBe('a retired session');

    await sessionStorage.removeItem(KEY);
    keychain.unlock();

    await expect(sessionStorage.getItem(KEY)).resolves.toBeNull();
    // And the next write on an unlocked phone clears it away.
    await sessionStorage.setItem(KEY, 'another');
    expect(keychain.classOf(OLD.first)).toBeUndefined();
  });

  it('reads as signed out on a phone that never had one, and does not look in the old place twice', async () => {
    await expect(sessionStorage.getItem(KEY)).resolves.toBeNull();
    expect(keychain.peek(NEW.moved)).toBe('1');

    const read = SecureStore.getItemAsync as jest.Mock;
    read.mockClear();
    await expect(sessionStorage.getItem(KEY)).resolves.toBeNull();
    expect(read.mock.calls.map(([name]) => name)).not.toContain(OLD.count);
  });
});

describe('this handset’s own name, kept the same way', () => {
  it('survives the move, and is known behind the lock screen', async () => {
    await SecureStore.setItemAsync('texasrenters.device.0', 'this-phone');
    await SecureStore.setItemAsync('texasrenters.device.chunks', '1');

    await expect(deviceId()).resolves.toBe('this-phone');

    keychain.lock();
    // It was "unknown" from a pocket before: the error log's `unknown-install`.
    await expect(deviceId()).resolves.toBe('this-phone');
  });
});

describe('whether the keychain would take a write right now', () => {
  it('is yes on an unlocked iPhone and behind its lock screen', async () => {
    await expect(sessionStorage.takesWrites()).resolves.toBe(true);

    resetSessionStorageProbe();
    keychain.lock();
    await expect(sessionStorage.takesWrites()).resolves.toBe(true);
  });

  it('is no on a phone switched on and not yet unlocked', async () => {
    keychain.restart();

    await expect(sessionStorage.takesWrites()).resolves.toBe(false);
  });

  it('is no when the keychain refuses for any reason of its own', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('errSecNotAvailable'));

    await expect(sessionStorage.takesWrites()).resolves.toBe(false);
  });

  it('is no when what was written does not read back', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockResolvedValueOnce('something else');

    await expect(sessionStorage.takesWrites()).resolves.toBe(false);
  });

  it('is asked of the keychain once a minute at most, however often it is asked here', async () => {
    const write = SecureStore.setItemAsync as jest.Mock;
    const at = Date.now();

    // A renewal failing for want of signal is asked for with every position: 12 a minute.
    for (let second = 0; second < 60; second += 5) await sessionStorage.takesWrites(at + second * 1000);
    expect(write).toHaveBeenCalledTimes(1);

    await sessionStorage.takesWrites(at + 60_000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  /**
   * Main's CI, 2026-12-10: eight callers asking from a pocket each wrote the
   * test item with their own millisecond, then read back another's, and one
   * of them heard "no" -- a session that could have been renewed was refused.
   */
  it('is asked once for everything that asks at once, and each hears the same answer', async () => {
    const write = SecureStore.setItemAsync as jest.Mock;
    const at = Date.now();
    keychain.lock();

    const answers = await Promise.all(Array.from({ length: 8 }, (_, ms) => sessionStorage.takesWrites(at + ms)));

    expect(answers).toEqual(Array(8).fill(true));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('stands for that minute as a no, too, and then is asked again', async () => {
    const at = Date.now();
    keychain.restart();
    await expect(sessionStorage.takesWrites(at)).resolves.toBe(false);

    keychain.unlock();
    await expect(sessionStorage.takesWrites(at + 30_000)).resolves.toBe(false);
    await expect(sessionStorage.takesWrites(at + 60_000)).resolves.toBe(true);
  });

  it('is yes on Android without touching the keystore', async () => {
    platformIs('android');

    await expect(sessionStorage.takesWrites()).resolves.toBe(true);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});

describe('renewing from a pocket', () => {
  const signedIn = async (secondsLeft: number, refreshToken = 'refresh-1') => {
    await sessionStorage.setItem(KEY, stored(accessFor(secondsLeft), refreshToken));
    resetSessionCache();
    jest.clearAllMocks();
  };
  const renewsTo = (refreshToken: string) =>
    fetchMock.mockResolvedValueOnce(answer(200, { accessToken: accessFor(3600), refreshToken }));

  it('renews behind the lock screen, and the renewed session is on the phone', async () => {
    await signedIn(5);
    appIs('background');
    keychain.lock();
    renewsTo('refresh-2');

    expect((await getSession())?.refreshToken).toBe('refresh-2');
    expect(refreshTokensOffered()).toEqual(['refresh-1']);

    // iOS ends the app and brings it back for the next position, still locked.
    resetSessionCache();
    expect((await getSession())?.refreshToken).toBe('refresh-2');
    expect(refreshTokensOffered()).toEqual(['refresh-1']);
  });

  it('asks the keychain off screen, and not at all with the app open', async () => {
    const asked = jest.spyOn(sessionStorage, 'takesWrites');

    await expect(sessionMaySaveNow()).resolves.toBe(true);
    expect(asked).not.toHaveBeenCalled();

    appIs('background');
    await expect(sessionMaySaveNow()).resolves.toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    asked.mockRestore();
  });

  it('does not renew on a phone whose keychain refuses, and does not call that signed out', async () => {
    await signedIn(5);
    await getSession({ renew: false }).catch(() => null);
    appIs('background');
    const refusing = jest.spyOn(sessionStorage, 'takesWrites').mockResolvedValue(false);

    await expect(getSession()).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(await getSession({ renew: false })).toBeNull();
    expect(refreshTokensOffered()).toEqual([]);
    refusing.mockRestore();
  });

  it('answers no, not an error, when asking the keychain itself fails', async () => {
    appIs('background');
    const failing = jest.spyOn(sessionStorage, 'takesWrites').mockRejectedValue(new Error('gone'));

    await expect(sessionMaySaveNow()).resolves.toBe(false);
    failing.mockRestore();
  });

  it('never offers the token a renewal has just retired, when that renewal finished while this caller was still asking', async () => {
    await signedIn(5);
    await getSession({ renew: false }).catch(() => null);
    appIs('background');
    keychain.lock();

    // The first caller is answered at once and starts the renewal. The second
    // is still waiting on the keychain when that renewal comes back.
    let answerSecond: (took: boolean) => void = () => undefined;
    const asking = jest
      .spyOn(sessionStorage, 'takesWrites')
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => (answerSecond = resolve)));
    renewsTo('refresh-2');

    const first = getSession();
    const second = getSession();
    expect((await first)?.refreshToken).toBe('refresh-2');
    answerSecond(true);

    // It gets the renewed session, and nothing more is asked of the server.
    expect((await second)?.refreshToken).toBe('refresh-2');
    expect(refreshTokensOffered()).toEqual(['refresh-1']);
    asking.mockRestore();
  });

  it('shares one renewal between everything that asks at once from a pocket', async () => {
    await signedIn(5);
    appIs('background');
    keychain.lock();
    renewsTo('refresh-2');

    const sessions = await Promise.all(Array.from({ length: 8 }, () => getSession()));

    expect(sessions.map((session) => session?.refreshToken)).toEqual(Array(8).fill('refresh-2'));
    expect(refreshTokensOffered()).toEqual(['refresh-1']);
  });

  it('ends a session the server refuses from a pocket, and it stays ended', async () => {
    await signedIn(5);
    appIs('background');
    keychain.lock();
    fetchMock.mockResolvedValueOnce(answer(401, {}));

    expect(await getSession()).toBeNull();

    resetSessionCache();
    keychain.unlock();
    expect(await getSession()).toBeNull();
    expect(keychain.classOf(NEW.first)).toBeUndefined();
  });

  it('signs out for good: nothing of the session is left in either place', async () => {
    await keptTheOldWay(stored(accessFor(3600), 'refresh-1'));
    expect((await getSession())?.refreshToken).toBe('refresh-1');
    fetchMock.mockResolvedValueOnce(answer(200, {}));

    await signOut();

    resetSessionCache();
    expect(await getSession()).toBeNull();
    expect(keychain.keys().filter((name) => name.startsWith(KEY))).toEqual([NEW.moved]);
  });
});

/**
 * The office's server, as far as a phone in a pocket meets it: it renews a
 * session by retiring the token offered and issuing the next, and the first
 * time a retired one is offered again it ends every session on the account.
 * Stricter than production, which forgives a renewal whose answer was lost for
 * two minutes: here nothing is forgiven.
 */
function officeServer() {
  let issued = 1;
  const retired = new Set<string>();
  const server = {
    live: 'refresh-1',
    renewals: 0,
    replays: 0,
    ended: false,
    positions: 0,
    refusedForAnExpiredToken: 0,
  };
  fetchMock.mockImplementation(async (url: string, init: { body?: string; headers?: Record<string, string> }) => {
    const path = String(url);
    const body = init?.body ? (JSON.parse(init.body) as { refreshToken?: string; fixes?: unknown[] }) : {};
    if (path.includes('/auth/refresh')) {
      if (!server.ended && body.refreshToken === server.live) {
        retired.add(server.live);
        issued += 1;
        server.live = `refresh-${issued}`;
        server.renewals += 1;
        return answer(200, { accessToken: accessFor(3600), refreshToken: server.live });
      }
      if (retired.has(String(body.refreshToken))) {
        server.replays += 1;
        server.ended = true;
      }
      return answer(401, {});
    }
    if (path.includes('/technician/locations')) {
      const bearer = String(init.headers?.authorization).replace('Bearer ', '');
      const claims = JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString()) as { exp: number };
      if (server.ended || claims.exp <= nowSeconds()) {
        server.refusedForAnExpiredToken += 1;
        return answer(401, {});
      }
      server.positions += body.fixes?.length ?? 0;
      return answer(200, { accepted: body.fixes?.length ?? 0, rejected: 0 });
    }
    return answer(404, {});
  });
  return server;
}

describe('a working day in a pocket', () => {
  // Tuesday 2026-11-24, 7:05 AM in Texas: five minutes into office hours.
  const MORNING = Date.parse('2026-11-24T13:05:00.000Z');
  const TEN_HOURS = 600;

  const positionAt = (minute: number): QueuedFix => ({
    id: `fix-${minute}`,
    latitude: 29.5516,
    longitude: -95.1449,
    recordedAt: new Date(Date.now() - 1_000).toISOString(),
    accuracyMeters: 6,
  });

  /** One position a minute, each sent as it is recorded, as the location task does. */
  async function pocket(from: number, to: number, each?: (minute: number) => void) {
    for (let minute = from; minute <= to; minute += 1) {
      setClock(MORNING + minute * 60_000);
      each?.(minute);
      await appendLocationFixes([positionAt(minute)]);
      await sendRecordedFixes(Date.now());
    }
  }

  /** Opened once in the morning, signed in, then locked and put away. */
  async function openedThenPutAway(keepSession: (value: string) => Promise<void>) {
    setClock(MORNING);
    await keepSession(stored(accessFor(3600), 'refresh-1'));
    resetSessionCache();
    expect((await getSession())?.refreshToken).toBe('refresh-1');
    appIs('background');
    keychain.lock();
  }

  it('sends every position as it is recorded, all day, and is never signed out', async () => {
    const server = officeServer();
    await openedThenPutAway((value) => sessionStorage.setItem(KEY, value));

    await pocket(1, TEN_HOURS, (minute) => {
      // At 1 PM iOS ends the app and brings it back for the next position:
      // nothing in memory, and the phone still locked.
      if (minute === 355) {
        resetSessionCache();
        resetSessionStorageProbe();
        resetLocationSender();
      }
    });

    expect(server.positions).toBe(TEN_HOURS);
    expect(await readLocationQueue()).toHaveLength(0);
    // One renewal an hour, each a minute before the token ran out.
    expect(server.renewals).toBe(10);
    expect(server.replays).toBe(0);
    expect(server.refusedForAnExpiredToken).toBe(0);
    expect(server.ended).toBe(false);
    // What is on the phone at the end of the day is what the server last issued.
    resetSessionCache();
    expect((await getSession({ renew: false }))?.refreshToken).toBe(server.live);
  });

  it('moves a session kept the old way when the app is opened, and then does the same', async () => {
    const server = officeServer();
    // The phone as the update finds it: signed in by the build before.
    await openedThenPutAway(keptTheOldWay);
    expect(keychain.classOf(OLD.first)).toBeUndefined();

    await pocket(1, TEN_HOURS);

    expect(server.positions).toBe(TEN_HOURS);
    expect(server.renewals).toBe(10);
    expect(server.replays).toBe(0);
  });

  it('holds everything after the first hour on a phone whose keychain refuses, as every iPhone did before', async () => {
    const server = officeServer();
    await openedThenPutAway((value) => sessionStorage.setItem(KEY, value));
    const refusing = jest.spyOn(sessionStorage, 'takesWrites').mockResolvedValue(false);

    await pocket(1, TEN_HOURS);

    // The hour the token it was locked with stayed good, and not a renewal.
    expect(server.positions).toBe(59);
    expect(await readLocationQueue()).toHaveLength(TEN_HOURS - 59);
    expect(server.renewals).toBe(0);
    expect(server.replays).toBe(0);
    // Nothing was sent on a spent token either: held, not refused.
    expect(server.refusedForAnExpiredToken).toBe(0);

    // And it all goes when the app is next on screen.
    refusing.mockRestore();
    appIs('active');
    keychain.unlock();
    let left = TEN_HOURS;
    for (let send = 0; left > 0 && send < 10; send += 1) left = (await drainLocationQueue(Date.now() + send * 61_000)).remaining;
    expect(server.positions).toBe(TEN_HOURS);
    expect(server.replays).toBe(0);
  });

  it('sends nothing from a phone that has not been opened since the update, and loses nothing', async () => {
    const server = officeServer();
    setClock(MORNING);
    await keptTheOldWay(stored(accessFor(3600), 'refresh-1'));
    // Locked since before the update arrived, the app brought back by iOS.
    appIs('background');
    keychain.lock();

    await pocket(1, 90);

    expect(server.positions).toBe(0);
    expect(server.replays).toBe(0);
    expect(await readLocationQueue()).toHaveLength(90);
    // The old session is untouched, for the moment the app is opened.
    expect(keychain.peek(OLD.first)).toContain('refresh-1');

    appIs('active');
    keychain.unlock();
    setClock(MORNING + 91 * 60_000);
    await drainLocationQueue(Date.now());
    expect(server.positions).toBe(90);
    expect(server.renewals).toBe(1);
    expect(keychain.classOf(NEW.first)).toBe(AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY);
  });
});
