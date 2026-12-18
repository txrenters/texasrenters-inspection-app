import { NextResponse, type NextRequest } from 'next/server';

import { PORTAL_COOKIE, REFRESH_COOKIE } from '@/lib/session';
import { apiBaseUrl, applySession, clearSession } from '@/lib/session-cookies';

/**
 * Sign in and sign out.
 *
 * These run on this app's origin so they can set the httpOnly refresh cookie —
 * the browser could not do it itself, which is the whole point. The API is
 * called from here rather than from the page, so the refresh token never
 * reaches script.
 *
 * `force-dynamic` because everything here is cookies and side effects; a cached
 * sign-in would be a security bug rather than a stale page.
 */
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let credentials: { email?: string; password?: string; remember?: unknown };
  try {
    credentials = (await request.json()) as typeof credentials;
  } catch {
    return NextResponse.json({ message: 'A valid request body is required.' }, { status: 400 });
  }

  // The API counts sign-in tries per caller. Called from here it would see this
  // server as the one caller behind every console sign-in, and one person's
  // wrong guesses would use up everybody's tries: so it is told who asked.
  const forwardedFor = request.headers.get('x-forwarded-for');

  let upstream: Response;
  try {
    upstream = await fetch(`${apiBaseUrl()}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
      },
      // `console`: only the technician app is held to one signed-in device. A
      // coordinator who is a technician too must never be refused here, or made
      // to sign their phone out (the office, 2026-09-17).
      body: JSON.stringify({ email: credentials.email, password: credentials.password, client: 'console' }),
    });
  } catch {
    return NextResponse.json(
      { message: 'The administrator API could not be reached.' },
      { status: 503 },
    );
  }

  if (!upstream.ok) {
    const body = (await upstream.json().catch(() => null)) as { message?: string } | null;
    // The API answers every sign-in failure identically; passing its message
    // through keeps it that way rather than inventing a more specific one here.
    return NextResponse.json(
      { message: body?.message ?? 'That email address and password do not match an active account.' },
      // 429 is the API saying "too many tries": passed on as itself, with how
      // long to wait, so it is not shown as a fault of this server.
      {
        status: upstream.status === 401 || upstream.status === 429 ? upstream.status : 502,
        headers:
          upstream.status === 429 && upstream.headers.get('retry-after')
            ? { 'retry-after': upstream.headers.get('retry-after') as string }
            : undefined,
      },
    );
  }

  const session = (await upstream.json()) as {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    mustChangePassword: boolean;
  };

  // The tokens themselves are not returned to the page. It reads what it needs
  // from the access cookie; the refresh token stays out of script entirely.
  const response = NextResponse.json({ mustChangePassword: session.mustChangePassword });
  // Only a literal `true` remembers: anything else keeps the default, a
  // session that ends with the browser. A password sign-in replaces an earlier
  // portal one, so its marker goes too -- and is left alone when there is none.
  applySession(response, session, {
    remember: credentials.remember === true,
    portal: request.cookies.has(PORTAL_COOKIE) ? false : undefined,
  });
  return response;
}

export async function DELETE(request: NextRequest) {
  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;

  // A session from the TR Staff Portal is told where to go next — the
  // portal's dashboard — and passes it on to the page. Every other sign-out is
  // the 204 it always was.
  let signedOutUrl: string | undefined;
  if (refreshToken) {
    const upstream = await fetch(`${apiBaseUrl()}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'ngrok-skip-browser-warning': 'true' },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => undefined);
    if (upstream?.status === 200) {
      const body = (await upstream.json().catch(() => null)) as { signedOutUrl?: unknown } | null;
      if (typeof body?.signedOutUrl === 'string' && body.signedOutUrl.startsWith('https://'))
        signedOutUrl = body.signedOutUrl;
    }
  }

  const response = signedOutUrl
    ? NextResponse.json({ signedOutUrl }, { headers: { 'cache-control': 'no-store' } })
    : new NextResponse(null, { status: 204 });
  // Cookies are cleared whatever the API says. A backend that is unreachable
  // must not leave someone stuck signed in on a shared machine.
  clearSession(response);
  return response;
}
