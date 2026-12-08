// `environment` resolves the API URL from EXPO_PUBLIC_* at module load, and the
// test run has none, so the real module leaves it null and every call throws
// "not configured" before reaching the code under test.
jest.mock('../src/config/environment', () => ({
  environment: {
    apiBaseUrl: 'https://api.test.invalid',
    apiBaseUrls: ['https://api.test.invalid'],
  },
}));

/* eslint-disable import/first */
import { AppState, Platform } from 'react-native';

import {
  getSession,
  onSessionChange,
  renewSessionAhead,
  requestPasswordReset,
  resetSessionCache,
  SessionUnavailableError,
  signedInUserId,
  signIn,
  signOut,
} from '../src/auth/session';
import { sessionStorage } from '../src/auth/session-storage';
/* eslint-enable import/first */

/**
 * Whether the app is on screen. React Native's test double leaves
 * `currentState` unset, and the session renews only on a screen it can save
 * from, so each test says which it is.
 */
const appIs = (state: 'active' | 'background') =>
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
const platformIs = (os: 'ios' | 'android') =>
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true, writable: true });

/** An unsigned JWT shape — nothing here verifies signatures, by design. */
function token(claims: Record<string, unknown>) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

const inSeconds = (offset: number) => Math.floor(Date.now() / 1000) + offset;
const live = (overrides: Record<string, unknown> = {}) =>
  token({ sub: 'auth-user', exp: inSeconds(3600), ...overrides });
const stale = () => token({ sub: 'auth-user', exp: inSeconds(10) });

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

const ok = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(async () => {
  fetchMock.mockReset();
  resetSessionCache();
  platformIs('ios');
  appIs('active');
  await sessionStorage.removeItem('texasrenters.session');
});

describe('mobile session', () => {
  it('signs in and keeps the tokens for later launches', async () => {
    fetchMock.mockResolvedValue(ok({ accessToken: live(), refreshToken: 'refresh-1' }));

    const session = await signIn('tech@example.com', 'password');
    expect(session.authUserId).toBe('auth-user');

    // Read back through storage, not the in-memory copy — a cold start has
    // only what SecureStore kept.
    resetSessionCache();
    expect((await getSession())?.refreshToken).toBe('refresh-1');
  });

  it('surfaces the API message when sign-in is refused', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ message: 'No match.' }) });

    await expect(signIn('tech@example.com', 'wrong')).rejects.toThrow('No match.');
    expect(await getSession()).toBeNull();
  });

  /**
   * A fault between the handset and the server is not a wrong password.
   *
   * Sign-in used to answer "that email address and password do not match" for
   * every non-OK response, including ones the API never produced. A technician
   * reading that goes and resets a password that was always right — which is
   * exactly what happened: a reset was requested and completed, and sign-in
   * still failed, because the credentials were never the problem.
   *
   * `requestPasswordReset` in the same file was fixed for this and sign-in was
   * left behind. These hold the two apart.
   */
  it('does not blame the password when the answer did not come from the API', async () => {
    // A proxy error page: not JSON, so there is no message to repeat.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error('not json');
      },
    });

    const failure = signIn('tech@example.com', 'password');
    await expect(failure).rejects.toThrow(/HTTP 502/);
    // The claim that must not be made: nothing here checked the password.
    await expect(failure).rejects.not.toThrow(/do not match/);
  });

  it('says the server is unreachable rather than reporting a bad password', async () => {
    // What an app pointed at an address that no longer answers actually hits.
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));

    const failure = signIn('tech@example.com', 'password');
    await expect(failure).rejects.toThrow(/Could not reach the TexasRenters server/);
    // Names the host, so whoever can read it knows where the build is pointed.
    await expect(failure).rejects.toThrow(/api\.test\.invalid/);
    await expect(failure).rejects.not.toThrow(/do not match/);
  });

  it('still offers a way forward when the account is signed in elsewhere', async () => {
    // The 409 keeps its own handling: the screen needs the code to know it can
    // offer to take the other device over.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        code: 'SESSION_ALREADY_ACTIVE',
        message: 'Already signed in on an iPhone.',
      }),
    });

    await expect(signIn('tech@example.com', 'password')).rejects.toThrow(
      'Already signed in on an iPhone.',
    );
  });

  it('refreshes a token that is close to expiry before handing it out', async () => {
    // Ten seconds of life left is inside the renewal margin. Returning it would
    // hand the caller a token that dies mid-request.
    fetchMock.mockResolvedValueOnce(ok({ accessToken: stale(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));
    const session = await getSession();

    expect(session?.refreshToken).toBe('refresh-2');
    expect(fetchMock.mock.calls[1][0]).toContain('/auth/refresh');
  });

  it('shares one refresh between concurrent callers', async () => {
    // Refresh tokens rotate. Six parallel requests refreshing separately would
    // present the same retired token five times, which the backend correctly
    // reads as theft and answers by ending every session.
    fetchMock.mockResolvedValueOnce(ok({ accessToken: stale(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));
    await Promise.all([getSession(), getSession(), getSession()]);

    const refreshCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/auth/refresh'),
    );
    expect(refreshCalls).toHaveLength(1);
  });

  it('keeps the session when the API cannot be reached', async () => {
    // Losing the session takes the offline cache with it: cacheKey throws
    // without one, so a technician inside a unit with no signal would have no
    // cached data at all rather than stale data.
    fetchMock.mockResolvedValueOnce(ok({ accessToken: stale(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect((await getSession())?.refreshToken).toBe('refresh-1');
  });

  it('drops the session when the API refuses the refresh', async () => {
    fetchMock.mockResolvedValueOnce(ok({ accessToken: stale(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    // 401 is what the backend answers for a token that is expired, revoked or
    // already replayed. That is the only refusal that means the session is
    // genuinely dead.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });
    expect(await getSession()).toBeNull();
    resetSessionCache();
    expect(await getSession()).toBeNull();
  });

  /**
   * A server fault is not a sign-out.
   *
   * Any non-OK response used to end the session, so a 502 while the backend
   * restarted, or a 530 from a proxy whose origin was down, dumped a
   * technician at the login screen mid-walkthrough — and took the on-device
   * cache with it, since `cacheKey` throws without a session. The token was
   * fine the whole time. Only the API saying so ends a session.
   */
  it.each([
    [502, 'the backend is restarting'],
    [530, 'a proxy whose origin is down'],
    [404, 'a build pointed at an address that moved'],
    [500, 'an unhandled server error'],
  ])('keeps the session through HTTP %i (%s)', async (status) => {
    fetchMock.mockResolvedValueOnce(ok({ accessToken: stale(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    fetchMock.mockResolvedValueOnce({ ok: false, status, json: async () => ({}) });

    expect((await getSession())?.refreshToken).toBe('refresh-1');
    // And it survives a cold start, so the technician is still signed in after
    // the app is reopened rather than merely until it closes.
    resetSessionCache();
    fetchMock.mockResolvedValueOnce({ ok: false, status, json: async () => ({}) });
    expect((await getSession())?.refreshToken).toBe('refresh-1');
  });

  it('clears the device even when sign-out cannot reach the API', async () => {
    fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');

    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await signOut();

    // A technician signing out on a shared handset with no signal must still
    // be signed out.
    resetSessionCache();
    expect(await getSession()).toBeNull();
  });

  it('notifies listeners so the socket can reconnect or drop', async () => {
    const seen: (string | null)[] = [];
    const unsubscribe = onSessionChange((session) => seen.push(session?.authUserId ?? null));

    fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');
    fetchMock.mockResolvedValueOnce(ok({}));
    await signOut();
    unsubscribe();

    expect(seen).toEqual(['auth-user', null]);
  });

  /**
   * The location task sends from a pocket, and on an iPhone it may not renew:
   * rotation retires the old refresh token, and a new one that cannot be saved
   * to a locked keychain turns the next attempt into a replay, which ends every
   * session on the account.
   */
  describe('without renewing', () => {
    it('hands out a token inside the renewal margin rather than renewing it', async () => {
      fetchMock.mockResolvedValueOnce(
        ok({ accessToken: token({ sub: 'auth-user', exp: inSeconds(45) }), refreshToken: 'refresh-1' }),
      );
      await signIn('tech@example.com', 'password');

      const session = await getSession({ renew: false });

      expect(session?.refreshToken).toBe('refresh-1');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('answers null for a token about to expire, and still does not renew', async () => {
      fetchMock.mockResolvedValueOnce(
        ok({ accessToken: token({ sub: 'auth-user', exp: inSeconds(5) }), refreshToken: 'refresh-1' }),
      );
      await signIn('tech@example.com', 'password');

      expect(await getSession({ renew: false })).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // Nothing was given up: an ordinary caller renews it as before.
      fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));
      expect((await getSession())?.refreshToken).toBe('refresh-2');
    });
  });

  /**
   * Renewing early, while the app is on screen, so an iPhone that may not renew
   * from a pocket leaves with most of a token to send with.
   */
  describe('renewing ahead', () => {
    const issued = (secondsAgo: number, lifetime = 3600) =>
      token({ sub: 'auth-user', iat: inSeconds(-secondsAgo), exp: inSeconds(lifetime - secondsAgo) });

    it('renews a token past most of its life', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: issued(30 * 60), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');

      fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));
      await renewSessionAhead();

      expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/auth/refresh');
      expect((await getSession())?.refreshToken).toBe('refresh-2');
    });

    it('leaves a fresh token alone', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: issued(5 * 60), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');

      await renewSessionAhead();

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does nothing without a session', async () => {
      await renewSessionAhead();

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  /**
   * An iPhone keeps the app running behind the lock screen, and the keychain
   * locked. Every caller used to renew from there -- the polls, the upload
   * queue, the error reporter -- and the renewed token could not be saved, so
   * the next request offered the retired one, the server read it as theft and
   * ended every session on the account, and the technician unlocked their phone
   * to the sign-in screen. The office's error log held 11,838 refused keychain
   * reads from one iPhone between 2026-09-14 and 2026-10-01.
   *
   * The session is kept where a locked iPhone can reach it now (2026-12-09),
   * and an iPhone off screen renews once its keychain has taken a test write:
   * see `session-behind-the-lock.test.ts`. These are the phone where it has
   * not -- restarted and never unlocked, or refusing for a reason of its own --
   * which must go on behaving exactly as every iPhone did before.
   */
  describe('behind the lock screen, where the keychain will not take a write', () => {
    let refusing: jest.SpyInstance;
    beforeEach(() => {
      refusing = jest.spyOn(sessionStorage, 'takesWrites').mockResolvedValue(false);
    });
    afterEach(() => {
      refusing.mockRestore();
    });

    const soon = (seconds: number) => token({ sub: 'auth-user', exp: inSeconds(seconds) });
    const refreshTokensSent = () =>
      fetchMock.mock.calls
        .filter(([url]) => String(url).includes('/auth/refresh'))
        .map(([, init]) => (JSON.parse(String(init.body)) as { refreshToken: string }).refreshToken);

    it('does not renew, and says the phone is locked rather than that nobody is signed in', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');
      appIs('background');

      await expect(getSession()).rejects.toBeInstanceOf(SessionUnavailableError);
      // `renew: false` keeps its own answer.
      expect(await getSession({ renew: false })).toBeNull();
      expect(refreshTokensSent()).toEqual([]);
      // Still the technician, for anything that only needs to know who.
      expect(await signedInUserId()).toBe('auth-user');
    });

    it('hands out a token that still has some life in it, without renewing it', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(45), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');
      appIs('background');

      expect((await getSession())?.refreshToken).toBe('refresh-1');
      expect(refreshTokensSent()).toEqual([]);
    });

    it('renews as soon as the app is open again', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');
      appIs('background');
      await expect(getSession()).rejects.toBeInstanceOf(SessionUnavailableError);

      appIs('active');
      fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));

      expect((await getSession())?.refreshToken).toBe('refresh-2');
      expect(refreshTokensSent()).toEqual(['refresh-1']);
    });

    it('does not renew ahead from behind it either', async () => {
      fetchMock.mockResolvedValueOnce(
        ok({
          accessToken: token({ sub: 'auth-user', iat: inSeconds(-50 * 60), exp: inSeconds(10 * 60) }),
          refreshToken: 'refresh-1',
        }),
      );
      await signIn('tech@example.com', 'password');
      appIs('background');

      await renewSessionAhead();

      expect(refreshTokensSent()).toEqual([]);
    });

    it('renews on Android, whose keystore stays open behind the lock screen', async () => {
      platformIs('android');
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');
      appIs('background');

      fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-2' }));

      expect((await getSession())?.refreshToken).toBe('refresh-2');
    });

    it('keeps a renewal the keychain would not take, and never offers the retired token again', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');

      // The phone locks while the renewal is on its way: saving it is refused.
      const write = jest
        .spyOn(sessionStorage, 'setItem')
        .mockRejectedValueOnce(new Error('User interaction is not allowed.'));
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-2' }));
      expect((await getSession())?.refreshToken).toBe('refresh-2');

      // The next renewal offers what the server issued, not what it retired.
      fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-3' }));
      await getSession();
      expect(refreshTokensSent()).toEqual(['refresh-1', 'refresh-2']);
      write.mockRestore();

      // And it is on the phone, so a cold start has it too.
      resetSessionCache();
      expect((await getSession())?.refreshToken).toBe('refresh-3');
    });

    it('ends a session the server refused even while the keychain will not let go of it', async () => {
      fetchMock.mockResolvedValueOnce(ok({ accessToken: soon(5), refreshToken: 'refresh-1' }));
      await signIn('tech@example.com', 'password');

      const remove = jest
        .spyOn(sessionStorage, 'removeItem')
        .mockRejectedValueOnce(new Error('User interaction is not allowed.'));
      fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });

      expect(await getSession()).toBeNull();
      remove.mockRestore();
      // Removed for good once storage answers, so a cold start does not bring it back.
      expect(await getSession()).toBeNull();
      resetSessionCache();
      expect(await getSession()).toBeNull();
    });
  });

  it('does not remember a storage read that failed as being signed out', async () => {
    // An iPhone's keychain refuses reads while the phone is locked. Caching
    // that as "no session" left the process signed out after it was unlocked.
    fetchMock.mockResolvedValueOnce(ok({ accessToken: live(), refreshToken: 'refresh-1' }));
    await signIn('tech@example.com', 'password');
    resetSessionCache();

    const read = jest
      .spyOn(sessionStorage, 'getItem')
      .mockRejectedValueOnce(new Error('User interaction is not allowed.'));

    expect(await getSession()).toBeNull();
    expect((await getSession())?.refreshToken).toBe('refresh-1');
    read.mockRestore();
  });

  it('treats a malformed stored token as signed out', async () => {
    // The chunked SecureStore writer can leave a torn value if the process dies
    // mid-write; that must read as signed out rather than crash the launch.
    await sessionStorage.setItem('texasrenters.session', '{not json');
    resetSessionCache();
    expect(await getSession()).toBeNull();
  });

  describe('reset link request', () => {
    it('resolves for any address the API accepts', async () => {
      // 204 whether or not the address has an account -- the API refuses to say,
      // and a screen that reported "no such account" would give away what the
      // endpoint withholds.
      fetchMock.mockResolvedValueOnce({ ok: true, status: 204, json: async () => ({}) });
      await expect(requestPasswordReset('tech@example.com')).resolves.toBeUndefined();
    });

    it('reports a 404 instead of claiming the link was sent', async () => {
      // This endpoint answers 204 for every address, so a 404 means the request
      // never reached it: a stale API address in the build, or a tunnel that is
      // down. It used to be swallowed as success, which put "a reset link is on
      // its way" in front of the one person who could not afford to wait for it.
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => {
          throw new Error('not json');
        },
      });

      await expect(requestPasswordReset('tech@example.com')).rejects.toThrow('HTTP 404');
    });

    it('carries the API message when the server explains itself', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ message: 'Password reset is unavailable right now.' }),
      });

      await expect(requestPasswordReset('tech@example.com')).rejects.toThrow(
        'Password reset is unavailable right now.',
      );
    });

    it('names the host it could not reach', async () => {
      // "Try again in a moment" is the wrong advice for an app pointed at a
      // server it will never reach; the host is the one detail that lets the
      // office say why.
      fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));

      await expect(requestPasswordReset('tech@example.com')).rejects.toThrow('api.test.invalid');
    });
  });

  it('carries the password-change flag off the token', async () => {
    fetchMock.mockResolvedValue(
      ok({
        accessToken: live({ app_metadata: { must_change_password: true } }),
        refreshToken: 'refresh-1',
      }),
    );

    expect((await signIn('tech@example.com', 'temp')).mustChangePassword).toBe(true);
  });
});
