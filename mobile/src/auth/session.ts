import { resolveApiUrl } from '@texasrenters/shared';
import { AppState, Platform } from 'react-native';

import { environment } from '../config/environment';
import { deviceId } from './device-id';
import { sessionStorage } from './session-storage';

/**
 * The technician's session, held on the device.
 *
 * Tokens live in the chunked SecureStore adapter — keychain/keystore rather
 * than plaintext SQLite, split across numbered chunks because SecureStore caps
 * values near 2 KB.
 */

const STORAGE_KEY = 'texasrenters.session';

/** Matches the web client. Refresh before expiry, not after. */
const RENEW_MARGIN_SECONDS = 60;

/**
 * How much life a token needs to be used without renewing it.
 *
 * Inside the renewal margin, but not so close to the end that it expires on
 * the way to the server.
 */
const UNRENEWED_MARGIN_SECONDS = 10;

export interface MobileSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch seconds, read from the token rather than stored separately. */
  expiresAt: number;
  /** Epoch seconds the token was issued, when it says. */
  issuedAt?: number;
  authUserId: string;
  mustChangePassword: boolean;
}

// SessionExpiredError deliberately stays in storage/offline-record-cache, which
// already owns it. A second class with the same name would satisfy no
// `instanceof` check written against the first — and the whole 401 path in
// TexasRentersProviders branches on exactly that.

/**
 * The session is on this phone and good, but its token has run out and cannot
 * be renewed just now: the phone is locked.
 *
 * Not "signed out", and must never be read as it. Answered instead of `null`
 * so no caller mistakes it for a missing session -- `null` is what sends a
 * technician to the sign-in screen. A request that gets this was simply not
 * sent, and the next one made with the app on screen renews and goes.
 */
export class SessionUnavailableError extends Error {
  constructor() {
    super('The phone is locked, so the session will be renewed when the app is next open.');
    this.name = 'SessionUnavailableError';
  }
}

/**
 * Whether a renewed session could be saved right now.
 *
 * Renewing rotates the refresh token: the server retires the old one as it
 * issues the new one, and reads the old one being offered again as theft,
 * ending every session on the account. So a renewal whose new token cannot be
 * saved signs the technician out at the next attempt.
 *
 * That was an iPhone in a pocket. The session lived in the keychain's default
 * class, which iOS locks shortly after the screen, and the app keeps running
 * behind the lock screen for the location task -- with the upload queue, the
 * error reporter and every poll running alongside it. The office's error log
 * held 11,838 refused keychain reads from one iPhone between 2026-09-14 and
 * 2026-10-01, nearly all with the phone locked. So an iPhone renewed only with
 * the app on screen, which is the one place a phone is certainly unlocked.
 *
 * And so its positions stopped reaching the office an hour after the app left
 * the screen, when the token it left with ran out (production, 2026-11-24 to
 * 2026-12-04: a third to a half of a busy day's positions arrived 1.5 to 2
 * hours late). The session is now kept where a locked iPhone can reach it --
 * see `session-storage.native` -- so an iPhone off screen may renew too.
 *
 * On the keychain's own word, though, not on that reasoning: off screen, a
 * test write is made first, and if the keychain refuses it this answers "no",
 * exactly as it did before. On screen it is not asked, and nor is Android,
 * whose keystore has always stayed usable behind the lock screen.
 */
export async function sessionMaySaveNow(): Promise<boolean> {
  if (Platform.OS !== 'ios' || AppState.currentState === 'active') return true;
  return sessionStorage.takesWrites().catch(() => false);
}

function decodeBase64Url(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  if (typeof atob === 'function') return atob(normalized);
  return Buffer.from(normalized, 'base64').toString('binary');
}

/**
 * Read the claims without verifying the signature.
 *
 * Nothing is authorized on this basis — the backend verifies every token on
 * every request. This only decides when to refresh and what the gate shows, so
 * a forged token buys an app that believes it is signed in and is refused by
 * the API a moment later.
 */
function claimsOf(accessToken: string) {
  const payload = accessToken.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(decodeBase64Url(payload)) as {
      sub?: string;
      exp?: number;
      iat?: number;
      app_metadata?: { must_change_password?: boolean };
    };
    if (!claims.sub || typeof claims.exp !== 'number') return null;
    return claims;
  } catch {
    return null;
  }
}

function toSession(accessToken: string, refreshToken: string): MobileSession | null {
  const claims = claimsOf(accessToken);
  if (!claims) return null;
  return {
    accessToken,
    refreshToken,
    expiresAt: claims.exp!,
    ...(typeof claims.iat === 'number' ? { issuedAt: claims.iat } : {}),
    authUserId: claims.sub!,
    mustChangePassword: claims.app_metadata?.must_change_password === true,
  };
}

const isExpired = (session: MobileSession, margin = RENEW_MARGIN_SECONDS) =>
  session.expiresAt - margin <= Math.floor(Date.now() / 1000);

/**
 * Cached in memory as well as on disk.
 *
 * `getSession()` is called on **every** API request, on every cache key
 * derivation, and on every upload chunk. Going to SecureStore each time would
 * put a keychain read — and on Android a decrypt — in front of all of them.
 */
let cached: MobileSession | null | undefined;
let inFlightRefresh: Promise<MobileSession | null> | null = null;

/**
 * What the server answered a renewal with, that the keychain would not take.
 *
 * By the time the answer arrives the server has already retired the refresh
 * token it replaced, and offering that one again ends every session on the
 * account. So the answer is used from memory at once, whether or not it could
 * be saved, and saved the next time the keychain will take it -- a phone locked
 * while a renewal was on its way no longer turns the next request into a
 * replay.
 */
let unsaved: { session: MobileSession | null } | null = null;

type Listener = (session: MobileSession | null) => void;
const listeners = new Set<Listener>();

function publish(session: MobileSession | null) {
  cached = session;
  for (const listener of listeners) listener(session);
}

async function save(session: MobileSession | null) {
  if (session)
    await sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ accessToken: session.accessToken, refreshToken: session.refreshToken }),
    );
  else await sessionStorage.removeItem(STORAGE_KEY);
}

async function persist(session: MobileSession | null) {
  await save(session);
  unsaved = null;
  publish(session);
}

async function adopt(session: MobileSession | null) {
  publish(session);
  try {
    await save(session);
    unsaved = null;
  } catch {
    unsaved = { session };
  }
}

async function saveUnsaved() {
  if (!unsaved || !(await sessionMaySaveNow())) return;
  const pending = unsaved;
  try {
    await save(pending.session);
    if (unsaved === pending) unsaved = null;
  } catch {
    // Still refused. Kept for the next call.
  }
}

async function load(): Promise<MobileSession | null> {
  if (cached !== undefined) return cached;
  let raw: string | null;
  try {
    raw = await sessionStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage that refused to answer, which is not the same as storage that
    // holds no session -- and must not be remembered as one. An iPhone's
    // keychain refuses every read while the phone is locked, and the location
    // task reads the session from a pocket. Caching `null` here would leave
    // this process signed out after the phone was unlocked, with a perfectly
    // good session sitting in the keychain.
    return null;
  }
  try {
    if (!raw) return (cached = null);
    const stored = JSON.parse(raw) as { accessToken?: string; refreshToken?: string };
    if (!stored.accessToken || !stored.refreshToken) return (cached = null);
    return (cached = toSession(stored.accessToken, stored.refreshToken));
  } catch {
    // A corrupt or partially written record reads as signed out rather than
    // taking the launch down. The chunked writer can leave a torn value if the
    // process dies mid-write.
    return (cached = null);
  }
}

function endpoint(path: string) {
  const baseUrl = environment.apiBaseUrls[0] ?? environment.apiBaseUrl;
  if (!baseUrl) throw new Error('The TexasRenters API URL is not configured for this app build.');
  return resolveApiUrl(baseUrl, path);
}

/**
 * The current session, refreshed first if it is close to expiry.
 *
 * Concurrent callers share one refresh. Refresh tokens rotate, so a screen
 * firing several requests at once would otherwise present the same retired
 * token repeatedly — which the backend correctly treats as a stolen token and
 * answers by ending every session for the account.
 *
 * Never renewed where the renewal could not be saved (`sessionMaySaveNow`):
 * rotation retires the old refresh token either way, and offering it again
 * later ends the session. That used to be the caller's to remember, and only
 * the location task did -- every poll, upload and error report renewed from
 * behind the lock screen. The token is handed out while it still has a little
 * life in it; after that a caller that asked to renew gets
 * `SessionUnavailableError` -- not `null`, which would read as signed out --
 * and one that passed `renew: false` gets `null`, as it always did.
 */
export async function getSession({ renew = true }: { renew?: boolean } = {}): Promise<
  MobileSession | null
> {
  await saveUnsaved();
  const current = await load();
  if (!current) return null;
  if (!isExpired(current)) return current;
  if (renew && (await sessionMaySaveNow())) return renewNow(current);
  if (!isExpired(current, UNRENEWED_MARGIN_SECONDS)) return current;
  if (!renew) return null;
  throw new SessionUnavailableError();
}

/**
 * Start a renewal, or join the one under way.
 *
 * Nothing in here is awaited, and that is the point of it. Asking whether a
 * renewal could be saved takes a moment on a locked iPhone, and a renewal
 * another caller began can finish in that moment. So the token offered is the
 * one held *now*, read in the same breath as the renewal is started -- not the
 * one the caller saw before it asked, which by then may be the one the server
 * has just retired, and offering that is a replay.
 */
function renewNow(seen: MobileSession): Promise<MobileSession | null> {
  if (inFlightRefresh) return inFlightRefresh;
  const held = cached === undefined ? seen : cached;
  if (!held) return Promise.resolve(null);
  if (held !== seen && !isExpired(held)) return Promise.resolve(held);
  inFlightRefresh = refresh(held.refreshToken).finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

/**
 * Who is signed in, without renewing anything.
 *
 * Enough to scope what is stored on the phone to its technician, which an
 * expired token does just as well -- and asking `getSession` for it renewed the
 * token, or failed behind the lock screen, only to read the user id.
 */
export async function signedInUserId(): Promise<string | null> {
  return (await load())?.authUserId ?? null;
}

/**
 * Renew early, while the app is on screen, once the token is past most of its
 * life.
 *
 * For an iPhone in a pocket whose keychain will not take a renewal. The
 * location task sends from the background, and where it may not renew (see
 * `sessionMaySaveNow`) it stops sending the moment the token expires. Tokens
 * were renewed only a minute before expiry, so a technician could leave a
 * property with minutes of token left and the drive went unsent. Renewing here
 * once the token is past `RENEW_AHEAD_SHARE` of its life means leaving the app
 * always leaves more than half of a token's life to send with -- over half an
 * hour at the default.
 *
 * An iPhone may now renew from a pocket as well, so this is the second line
 * rather than the only one: it is what is left on a phone where that fails.
 *
 * Only call this with the app on screen: the renewed token has to be saved.
 */
const RENEW_AHEAD_SHARE = 0.4;

export async function renewSessionAhead(): Promise<void> {
  if (!(await sessionMaySaveNow())) return;
  const current = await load();
  if (!current?.issuedAt) return;
  const lifetime = current.expiresAt - current.issuedAt;
  const used = Math.floor(Date.now() / 1000) - current.issuedAt;
  if (lifetime <= 0 || used < lifetime * RENEW_AHEAD_SHARE) return;

  await renewNow(current);
}

async function refresh(refreshToken: string): Promise<MobileSession | null> {
  let response: Response;
  try {
    response = await fetch(endpoint('/api/v1/auth/refresh'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // Unreachable API. The token is probably still good, so the session is kept
    // and the caller gets the expired one — which the offline paths need, since
    // losing the session takes the on-device cache with it.
    return cached ?? null;
  }

  if (!response.ok) {
    // Only the API's own refusal ends a session.
    //
    // The backend answers 401 for a refresh token that is expired, revoked or
    // replayed -- that, and only that, means the session is genuinely dead.
    // Everything else is a fault between the handset and the server: a 502
    // while the backend restarts, a 530 from a proxy whose origin is down, a
    // 404 from a build pointed at an address that has moved. The token is very
    // likely still good, and treating those as a dead session signs a
    // technician out mid-walkthrough for something that was never about them.
    //
    // It also costs more than a sign-in: losing the session takes the
    // on-device cache with it, which is the same reason the unreachable case
    // above keeps it. A handset that cannot reach the server and a handset the
    // server could not answer for are the same situation from here.
    if (response.status !== 401 && response.status !== 403) return cached ?? null;

    await adopt(null);
    return null;
  }

  const body = (await response.json()) as { accessToken: string; refreshToken: string };
  const next = toSession(body.accessToken, body.refreshToken);
  // Used at once, saved when the keychain will take it: see `unsaved`.
  await adopt(next);
  return next;
}

/**
 * The account is signed in on another handset.
 *
 * A distinct type because the login screen has to treat it differently from a
 * wrong password: this one is answerable, by taking the other device over, and
 * offering that on a genuine credential failure would be nonsense.
 */
export class SessionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionConflictError';
  }
}

export async function signIn(
  email: string,
  password: string,
  options: { takeOver?: boolean } = {},
): Promise<MobileSession> {
  // Named before the request so the server can tell "this phone again" from
  // "a second phone". Without it a reinstall is indistinguishable from a
  // colleague signing in, because uninstalling never reaches the server.
  const device = await deviceId();

  const url = endpoint('/api/v1/auth/login');

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        // Omitted rather than sent false: a first attempt should never carry a
        // flag that ends somebody else's session.
        ...(options.takeOver ? { takeOverExistingSession: true } : {}),
        // Omitted when secure storage refused, which the server reads as an
        // unknown device and handles exactly as it did before this existed.
        ...(device ? { deviceId: device } : {}),
      }),
    });
  } catch {
    // An unreachable server is not a wrong password, and saying so sends the
    // one person who cannot sign in to change a password that was always
    // right. Names the host, because a build pointed at an address that no
    // longer answers fails this way forever and only somebody who can read
    // the host has any chance of saying why.
    throw new Error(
      `Could not reach the TexasRenters server${apiHost(url)}. Check your signal, then try again.`,
    );
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
      code?: string;
    } | null;

    // The code, not the status: 409 alone would not tell the screen whether it
    // can offer a way forward.
    if (body?.code === 'SESSION_ALREADY_ACTIVE')
      throw new SessionConflictError(
        body.message ?? 'This account is already signed in on another device.',
      );

    // The server's own words whenever it has any. A real rejection carries
    // `INVALID_CREDENTIALS` and says so itself.
    if (body?.message) throw new Error(body.message);

    // No JSON body means the answer did not come from the API at all -- a
    // proxy or tunnel error page, a 413, a 502. This used to report "that
    // email address and password do not match", which is a claim about the
    // credentials that nothing here has checked: the request never reached the
    // password comparison. `requestPasswordReset` below was fixed for exactly
    // this and sign-in was left behind, so the one screen that mattered kept
    // blaming the password for every fault between the handset and the server.
    throw new Error(
      `The TexasRenters server did not accept the sign-in (HTTP ${response.status}). Your password was not checked -- ask the office whether the server is reachable.`,
    );
  }
  const issued = (await response.json()) as { accessToken: string; refreshToken: string };
  const session = toSession(issued.accessToken, issued.refreshToken);
  if (!session) throw new Error('The session could not be established.');
  await persist(session);
  return session;
}

/**
 * End the session on this device.
 *
 * The stored tokens go whatever the API says. A technician signing out on a
 * shared handset in a unit with no signal must still be signed out.
 */
/**
 * Ask the office to mail a reset link.
 *
 * Here, beside sign-in, because it is the other request made by somebody who
 * is **not** signed in. It used to go through the repository's `writeJson`,
 * which begins by reading the session and throwing `SessionExpiredError` when
 * there is none -- so the one screen a locked-out technician reaches answered
 * "Your session has expired. Sign in again", which is both untrue and the
 * exact thing they were trying to fix.
 *
 * Resolves whatever the address turns out to be. The server answers the same
 * way for a real address and an invented one so the form cannot be used to
 * discover which technicians exist, and a screen that reported "no such
 * account" would give away precisely what the endpoint withholds.
 */
export async function requestPasswordReset(email: string) {
  const url = endpoint('/api/v1/auth/request-password-reset');

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: email.trim() }),
    });
  } catch {
    // Named, because this is the failure a locked-out technician actually hits
    // and "try again in a moment" is the wrong advice for it: an app pointed at
    // a server it cannot reach will fail this way forever, and only somebody
    // who can read the host has any chance of saying why.
    throw new Error(
      `Could not reach the TexasRenters server${apiHost(url)}. Check your signal, then ask the office to send you a reset link.`,
    );
  }

  if (response.ok) return;

  // A 404 used to be swallowed as success. This endpoint never returns one --
  // it answers 204 for every address, real or not -- so a 404 means the request
  // never reached the handler at all: a stale API address in the build, or a
  // tunnel that is no longer up. Treating it as sent put "a reset link is on
  // its way" in front of the one person who could not afford to keep waiting.
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  if (body?.message) throw new Error(body.message);

  // No JSON body means the answer did not come from the API -- a proxy or
  // tunnel error page. The status is the only thing worth carrying, and it is
  // the first thing anyone diagnosing this will ask for.
  throw new Error(
    `The TexasRenters server did not accept the request (HTTP ${response.status}). Ask the office to send you a reset link.`,
  );
}

/** ` at api.example.com`, or nothing if the URL will not parse. */
function apiHost(url: string) {
  try {
    return ` at ${new URL(url).host}`;
  } catch {
    return '';
  }
}

export async function signOut() {
  const current = await load();
  await persist(null);
  if (!current) return;
  await fetch(endpoint('/api/v1/auth/logout'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: current.refreshToken }),
  }).catch(() => undefined);
}

/** Notifies on sign-in, sign-out and refresh, so the socket can reconnect. */
export function onSessionChange(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test seam: drops the in-memory copy so the next read comes from storage. */
export function resetSessionCache() {
  cached = undefined;
  inFlightRefresh = null;
  unsaved = null;
}
