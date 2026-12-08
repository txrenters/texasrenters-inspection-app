import { describe, expect, it } from 'vitest';

import {
  applyPresenceToPhones,
  presenceOfTechnician,
  type TechnicianPhone,
} from '../src/contracts/technician-location.js';

/**
 * What the console holds about each technician's phone, as their app opens
 * and closes (2026-12-09).
 *
 * The row for a phone with nothing newer to say falls back to the sign-in
 * records: when it was last in touch, and whether the account has ever signed
 * in. Those come with the list the console asks for once a minute; a presence
 * event between two asks says only "open" or "closed", and must not lose them.
 */

const phone = (app: TechnicianPhone['app']): TechnicianPhone => ({
  technicianId: 'tech-1',
  displayName: 'Amy Example',
  app,
  tracking: null,
});

describe('an app opening or closing, folded into the phones a console holds', () => {
  it('keeps what the sign-in records said when the app closes', () => {
    const phones = [
      phone({ connected: true, lastSeenAt: null, lastUsedAt: '2026-12-04T23:03:00.000Z', everSignedIn: true }),
    ];

    const [next] = applyPresenceToPhones(phones, {
      technicianId: 'tech-1',
      connected: false,
      lastSeenAt: null,
    });

    expect(next!.app).toEqual({
      connected: false,
      lastSeenAt: null,
      lastUsedAt: '2026-12-04T23:03:00.000Z',
      everSignedIn: true,
    });
  });

  it('takes the time the event gives, and keeps the last one known when it gives none', () => {
    const phones = [phone({ connected: true, lastSeenAt: '2026-12-08T15:00:00.000Z', everSignedIn: true })];

    const closed = applyPresenceToPhones(phones, {
      technicianId: 'tech-1',
      connected: false,
      lastSeenAt: '2026-12-08T15:47:00.000Z',
    });
    expect(closed[0]!.app.lastSeenAt).toBe('2026-12-08T15:47:00.000Z');

    const again = applyPresenceToPhones(closed, { technicianId: 'tech-1', connected: true, lastSeenAt: null });
    expect(again[0]!.app.lastSeenAt).toBe('2026-12-08T15:47:00.000Z');
    expect(presenceOfTechnician(null, again[0], Date.parse('2026-12-08T16:00:00.000Z'))).toBe('ONLINE');
  });

  it('no longer says "never signed in" once that app has connected, even after it closes with no time', () => {
    const never = [phone({ connected: false, lastSeenAt: null, lastUsedAt: null, everSignedIn: false })];

    const open = applyPresenceToPhones(never, { technicianId: 'tech-1', connected: true, lastSeenAt: null });
    expect(open[0]!.app.everSignedIn).toBe(true);

    const closed = applyPresenceToPhones(open, { technicianId: 'tech-1', connected: false, lastSeenAt: null });
    expect(closed[0]!.app).toEqual({ connected: false, lastSeenAt: null, lastUsedAt: null, everSignedIn: true });
  });

  it('does not invent a sign-in record the server did not send', () => {
    // Absent means the server could not read the records: it stays absent.
    const unknown = [phone({ connected: false, lastSeenAt: null })];

    const [open] = applyPresenceToPhones(unknown, { technicianId: 'tech-1', connected: true, lastSeenAt: null });

    expect(open!.app).toEqual({ connected: true, lastSeenAt: null });
  });

  it('a close alone does not turn "never signed in" into "signed in"', () => {
    const never = [phone({ connected: false, lastSeenAt: null, lastUsedAt: null, everSignedIn: false })];

    const [closed] = applyPresenceToPhones(never, { technicianId: 'tech-1', connected: false, lastSeenAt: null });

    expect(closed!.app.everSignedIn).toBe(false);
  });

  it('returns the same list when the event is about nobody in it', () => {
    const phones = [phone({ connected: false, lastSeenAt: null, everSignedIn: true })];

    expect(applyPresenceToPhones(phones, { technicianId: 'someone-else', connected: true, lastSeenAt: null })).toBe(
      phones,
    );
  });
});
