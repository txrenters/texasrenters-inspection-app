import { Reflector } from '@nestjs/core';

import {
  AUTH_THROTTLE_LIMITS,
  AUTH_THROTTLE_WINDOW_SECONDS,
  AuthThrottle,
  AuthThrottleGuard,
  type AuthThrottleKind,
} from '../src/auth/auth-throttle';
import { AuthController } from '../src/auth/auth.controller';

/**
 * Sign-in, asking for a reset mail and redeeming a reset link were not counted
 * at all (whole-project review, finding 8, 2026-12-18).
 */
function handlerFor(kind: AuthThrottleKind) {
  const handler = () => undefined;
  AuthThrottle(kind)(handler);
  return handler;
}

function attempt(
  guard: AuthThrottleGuard,
  kind: AuthThrottleKind,
  { email, ip = '203.0.113.7' }: { email?: unknown; ip?: string },
) {
  const headers: Record<string, string> = {};
  const handler = handlerFor(kind);
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({
        body: email === undefined ? {} : { email },
        ip,
        header: () => undefined,
      }),
      getResponse: () => ({ setHeader: (name: string, value: string) => (headers[name] = value) }),
    }),
  };
  return guard.canActivate(context as never).then(
    () => ({ allowed: true, error: undefined, headers }),
    (error: { status: number; code: string }) => ({ allowed: false, error, headers }),
  );
}

async function times(count: number, run: () => Promise<{ allowed: boolean }>) {
  let allowed = 0;
  for (let index = 0; index < count; index += 1) if ((await run()).allowed) allowed += 1;
  return allowed;
}

describe('AuthThrottleGuard', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T15:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  const guard = () => new AuthThrottleGuard(new Reflector());

  it('lets ten tries at one address from one caller through, and refuses the eleventh with 429', async () => {
    const throttle = guard();
    const run = () => attempt(throttle, 'login', { email: 'tech@example.com' });

    expect(await times(10, run)).toBe(10);
    const refused = await run();

    expect(refused).toMatchObject({
      allowed: false,
      error: { status: 429, code: 'TOO_MANY_ATTEMPTS' },
    });
    expect(Number(refused.headers['Retry-After'])).toBe(AUTH_THROTTLE_WINDOW_SECONDS);
  });

  it('reads an address the same whatever its case or padding', async () => {
    const throttle = guard();
    await times(10, () => attempt(throttle, 'login', { email: 'tech@example.com' }));

    expect((await attempt(throttle, 'login', { email: '  TECH@Example.com ' })).allowed).toBe(false);
  });

  it('does not lock a person out because somebody else guessed at their address', async () => {
    const throttle = guard();
    await times(11, () => attempt(throttle, 'login', { email: 'tech@example.com', ip: '198.51.100.9' }));

    expect((await attempt(throttle, 'login', { email: 'tech@example.com' })).allowed).toBe(true);
  });

  it('stops guesses at one address at fifty however many callers they come from', async () => {
    const throttle = guard();
    let caller = 0;
    const run = () =>
      attempt(throttle, 'login', { email: 'tech@example.com', ip: `198.51.100.${(caller += 1)}` });

    expect(await times(200, run)).toBe(AUTH_THROTTLE_LIMITS.login.email);
  });

  it('stops one caller trying one password on many addresses at a hundred', async () => {
    const throttle = guard();
    let person = 0;
    const run = () => attempt(throttle, 'login', { email: `person-${(person += 1)}@example.com` });

    expect(await times(300, run)).toBe(AUTH_THROTTLE_LIMITS.login.ip);
  });

  it('counts a body with no usable address against the caller', async () => {
    const throttle = guard();

    expect(await times(150, () => attempt(throttle, 'login', { email: { $ne: '' } }))).toBe(100);
  });

  it('sends at most three reset mails to one address in fifteen minutes, whoever asks', async () => {
    const throttle = guard();
    let caller = 0;
    const run = () =>
      attempt(throttle, 'reset-request', {
        email: 'office@example.com',
        ip: `198.51.100.${(caller += 1)}`,
      });

    expect(await times(40, run)).toBe(3);
  });

  it('answers the same over the limit for an address nobody has', async () => {
    const throttle = guard();
    await times(3, () => attempt(throttle, 'reset-request', { email: 'nobody@example.com' }));

    expect((await attempt(throttle, 'reset-request', { email: 'nobody@example.com' })).error).toMatchObject({
      status: 429,
      code: 'TOO_MANY_ATTEMPTS',
    });
  });

  it('lets ten tries at redeeming a reset link through per caller', async () => {
    const throttle = guard();

    expect(await times(25, () => attempt(throttle, 'reset-redeem', {}))).toBe(10);
  });

  it('keeps sign-in and reset counts apart', async () => {
    const throttle = guard();
    await times(11, () => attempt(throttle, 'login', { email: 'tech@example.com' }));

    expect((await attempt(throttle, 'reset-request', { email: 'tech@example.com' })).allowed).toBe(true);
  });

  it('starts again when the fifteen minutes are over', async () => {
    const throttle = guard();
    const run = () => attempt(throttle, 'login', { email: 'tech@example.com' });
    await times(11, run);

    jest.advanceTimersByTime(AUTH_THROTTLE_WINDOW_SECONDS * 1_000);

    expect((await run()).allowed).toBe(true);
  });

  it('counts in Redis when it is up, so every replica shares one count', async () => {
    const redis = { incrementInWindow: jest.fn().mockResolvedValue(11) };
    const throttle = new AuthThrottleGuard(new Reflector(), redis as never);

    expect((await attempt(throttle, 'login', { email: 'tech@example.com' })).allowed).toBe(false);
    expect(redis.incrementInWindow).toHaveBeenCalledTimes(3);
    const [key, ttl] = redis.incrementInWindow.mock.calls[0] as [string, number];
    expect(key).toMatch(/^auth-throttle:login:\d+:ip:203\.0\.113\.7$/);
    expect(ttl).toBe(AUTH_THROTTLE_WINDOW_SECONDS * 2);
    // The address never goes into a key as typed.
    expect(JSON.stringify(redis.incrementInWindow.mock.calls)).not.toContain('tech@example.com');
  });

  it('still counts when Redis answers nothing', async () => {
    const redis = { incrementInWindow: jest.fn().mockResolvedValue(undefined) };
    const throttle = new AuthThrottleGuard(new Reflector(), redis as never);

    expect(await times(12, () => attempt(throttle, 'login', { email: 'tech@example.com' }))).toBe(10);
  });

  it('lets a route it was not asked to count through', async () => {
    const context = { getHandler: () => () => undefined };

    await expect(guard().canActivate(context as never)).resolves.toBe(true);
  });
});

describe('the unauthenticated auth routes', () => {
  const reflector = new Reflector();
  const routes: Array<[keyof AuthController, AuthThrottleKind]> = [
    ['signIn', 'login'],
    ['requestPasswordReset', 'reset-request'],
    ['resetPassword', 'reset-redeem'],
  ];

  it.each(routes)('%s is counted as %s', (method, kind) => {
    const handler = AuthController.prototype[method] as () => unknown;

    expect(reflector.get('auth-throttle-kind', handler)).toBe(kind);
    expect(Reflect.getMetadata('__guards__', handler)).toContain(AuthThrottleGuard);
  });
});
