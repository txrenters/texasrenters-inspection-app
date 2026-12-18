/* Injection tokens are runtime imports required by Nest metadata. */
import { createHash } from 'node:crypto';

import { Inject, Injectable, Optional, SetMetadata } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { RedisCacheConnection } from '../cache/redis-cache.connection';
import { ApplicationError } from '../common/errors';
import { clientContext } from './client-context';

/** Every limit below is counted over one of these. */
export const AUTH_THROTTLE_WINDOW_SECONDS = 15 * 60;
/** Keep the in-process fallback from growing without bound on a long-lived process. */
const MAX_TRACKED_KEYS = 20_000;

export type AuthThrottleKind = 'login' | 'reset-request' | 'reset-redeem';

/**
 * How many tries each unauthenticated route allows in fifteen minutes.
 *
 * Three counts, because each one alone has a hole:
 * - `pair` (address + caller) is what a person mistyping a password meets. It
 *   is low, and it is theirs alone: somebody else guessing at their address
 *   from another network does not lock them out.
 * - `email` is the ceiling on guesses at one account however many networks
 *   they come from. The caller's address is read from `x-forwarded-for`, which
 *   a caller can write themselves, so `pair` and `ip` alone could be walked
 *   around; this one cannot, because the account being guessed at is the key.
 * - `ip` holds one caller trying many addresses with one password.
 *
 * A reset request sends a mail, which is billed and lands in a real inbox, so
 * its per-address count is the lowest here.
 */
export const AUTH_THROTTLE_LIMITS: Record<
  AuthThrottleKind,
  { pair?: number; email?: number; ip: number }
> = {
  login: { pair: 10, email: 50, ip: 100 },
  'reset-request': { email: 3, ip: 10 },
  'reset-redeem': { ip: 10 },
};

const AUTH_THROTTLE_KIND = 'auth-throttle-kind';
/** Marks an unauthenticated route as counted by `AuthThrottleGuard`. */
export const AuthThrottle = (kind: AuthThrottleKind) => SetMetadata(AUTH_THROTTLE_KIND, kind);

interface LocalWindow {
  count: number;
  resetAtMs: number;
}

/**
 * Limits tries at sign-in, at asking for a reset mail and at redeeming a reset
 * link. Until this, none of the three was counted at all.
 *
 * A guard rather than a check in the handler: guards run before validation, so
 * a flood of malformed bodies is counted too. For the same reason the address
 * is read from the raw body and may be anything.
 *
 * Every try is counted, right or wrong, and the answer over the limit is the
 * same 429 whether or not the address has an account: the count is keyed on
 * what was typed, never on what was found.
 *
 * Counted in Redis where it is up, so every replica shares one count. The
 * in-process fallback keeps a Redis outage from removing the limit; each
 * replica then enforces the whole limit alone.
 */
@Injectable()
export class AuthThrottleGuard implements CanActivate {
  private readonly local = new Map<string, LocalWindow>();

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Optional() @Inject(RedisCacheConnection) private readonly redis?: RedisCacheConnection,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const kind = this.reflector.get<AuthThrottleKind | undefined>(
      AUTH_THROTTLE_KIND,
      context.getHandler(),
    );
    if (!kind) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const limits = AUTH_THROTTLE_LIMITS[kind];
    const ip = clientContext(request).ipAddress ?? 'unknown';
    const email = typedEmail(request.body);

    const counted: Array<[key: string, limit: number]> = [[`ip:${ip}`, limits.ip]];
    if (email && limits.email) counted.push([`email:${email}`, limits.email]);
    if (email && limits.pair) counted.push([`pair:${email}:${ip}`, limits.pair]);

    const nowSeconds = Math.floor(Date.now() / 1000);
    const window = Math.floor(nowSeconds / AUTH_THROTTLE_WINDOW_SECONDS);
    // All of them are counted before any is judged: a caller over one limit
    // still uses up the others, so being refused is never free.
    const counts = await Promise.all(
      counted.map(([key]) => this.count(`auth-throttle:${kind}:${window}:${key}`)),
    );
    if (counts.every((count, index) => count <= counted[index]![1])) return true;

    const retryAfter = (window + 1) * AUTH_THROTTLE_WINDOW_SECONDS - nowSeconds;
    context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(retryAfter));
    throw new ApplicationError(
      429,
      'TOO_MANY_ATTEMPTS',
      `Too many attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minutes.`,
    );
  }

  private async count(key: string) {
    return (
      (await this.redis?.incrementInWindow(key, AUTH_THROTTLE_WINDOW_SECONDS * 2)) ??
      this.localCount(key)
    );
  }

  private localCount(key: string) {
    const now = Date.now();
    if (this.local.size > MAX_TRACKED_KEYS) {
      for (const [tracked, window] of this.local)
        if (window.resetAtMs <= now) this.local.delete(tracked);
    }
    const existing = this.local.get(key);
    if (existing && existing.resetAtMs > now) {
      existing.count += 1;
      return existing.count;
    }
    this.local.set(key, { count: 1, resetAtMs: now + AUTH_THROTTLE_WINDOW_SECONDS * 1_000 });
    return 1;
  }
}

/**
 * The address the caller typed, as a short hash: it goes into a Redis key, and
 * neither an address nor a megabyte of junk belongs there.
 */
function typedEmail(body: unknown) {
  const email = (body as { email?: unknown } | undefined)?.email;
  if (typeof email !== 'string') return undefined;
  const normalized = email.trim().toLowerCase().slice(0, 320);
  if (!normalized) return undefined;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}
