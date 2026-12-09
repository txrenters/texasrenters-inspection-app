import { MAX_USEFUL_ACCURACY_M } from '@texasrenters/shared';

import {
  locationNotice,
  POSITION_SPEAKS_FOR_NOW_MS,
  readingFrom,
  type LocationReading,
} from '../src/location/location-notice';
import { OFFICE_HOURS_NOW, WEEKEND_NOW } from './office-hours-clock';

/**
 * The Home screen's notice that the office cannot see this phone (canvas
 * board 5, approved 2026-12-09). Exercised as the rule rather than through a
 * renderer, as the phone's other screen rules are.
 */

const NOW = OFFICE_HOURS_NOW; // Tuesday 24 November 2026, 10 AM in Texas

function reading(overrides: Partial<LocationReading> = {}): LocationReading {
  return { permission: 'GRANTED', approximateOnly: null, lastPosition: null, ...overrides };
}

const denied = reading({ permission: 'DENIED' });

describe('locationNotice', () => {
  it('says location is off for the app, what that costs, and where it is ever shared', () => {
    expect(locationNotice(denied, NOW)).toEqual({
      kind: 'LOCATION_OFF',
      title: 'Location is off for this app',
      body: 'Your position is not reaching the office, so dispatch cannot see you on the map.',
      footer: 'Location is only ever shared Monday to Friday, 7 AM to 6 PM.',
    });
  });

  it('says Precise Location is off when Android allows only an approximate position', () => {
    expect(locationNotice(reading({ approximateOnly: true }), NOW)).toEqual({
      kind: 'APPROXIMATE_ONLY',
      title: 'Precise Location is off',
      body: 'The phone gives only an approximate position. It is too rough for the map, so none is sent to the office.',
      footer: 'Location is only ever shared Monday to Friday, 7 AM to 6 PM.',
    });
  });

  it('says nothing when the phone can send a position', () => {
    expect(locationNotice(reading({ approximateOnly: false }), NOW)).toBeNull();
    expect(locationNotice(reading({ lastPosition: { accuracyMeters: 12, at: NOW - 60_000 } }), NOW)).toBeNull();
    expect(locationNotice(reading(), NOW)).toBeNull();
  });

  it('shows only when location would be shared: never at night, at the weekend or on a holiday', () => {
    const tuesday630am = Date.parse('2026-11-24T12:30:00.000Z');
    const tuesday559pm = Date.parse('2026-11-24T23:59:00.000Z');
    const tuesday6pm = Date.parse('2026-11-25T00:00:00.000Z');
    const thanksgiving10am = Date.parse('2026-11-26T16:00:00.000Z');

    expect(locationNotice(denied, tuesday559pm)?.kind).toBe('LOCATION_OFF');
    expect(locationNotice(denied, tuesday630am)).toBeNull();
    expect(locationNotice(denied, tuesday6pm)).toBeNull();
    expect(locationNotice(denied, WEEKEND_NOW)).toBeNull();
    expect(locationNotice(denied, thanksgiving10am)).toBeNull();
  });

  it('says nothing before the phone has been read', () => {
    expect(locationNotice(null, NOW)).toBeNull();
  });

  it('says nothing when the app has not asked yet: there is no switch in Settings to change', () => {
    expect(locationNotice(reading({ permission: 'UNDETERMINED' }), NOW)).toBeNull();
  });

  describe('on an iPhone, which does not report its Precise Location switch', () => {
    it('reads it from a recent position too rough to send', () => {
      const approximate = reading({ lastPosition: { accuracyMeters: 3000, at: NOW - 5 * 60_000 } });
      expect(locationNotice(approximate, NOW)?.kind).toBe('APPROXIMATE_ONLY');
    });

    it('draws the line where the phone and the API stop sending', () => {
      const at = NOW - 60_000;
      expect(
        locationNotice(reading({ lastPosition: { accuracyMeters: MAX_USEFUL_ACCURACY_M, at } }), NOW),
      ).toBeNull();
      expect(
        locationNotice(reading({ lastPosition: { accuracyMeters: MAX_USEFUL_ACCURACY_M + 1, at } }), NOW)?.kind,
      ).toBe('APPROXIMATE_ONLY');
    });

    it('does not judge now by an old position, or by one with no accuracy given', () => {
      const old = NOW - POSITION_SPEAKS_FOR_NOW_MS - 60_000;
      expect(locationNotice(reading({ lastPosition: { accuracyMeters: 3000, at: old } }), NOW)).toBeNull();
      expect(locationNotice(reading({ lastPosition: { accuracyMeters: null, at: NOW } }), NOW)).toBeNull();
    });

    it('goes by itself as soon as a usable position arrives', () => {
      const rough = reading({ lastPosition: { accuracyMeters: 3000, at: NOW - 10 * 60_000 } });
      const fine = reading({ lastPosition: { accuracyMeters: 30, at: NOW } });
      expect(locationNotice(rough, NOW)).not.toBeNull();
      expect(locationNotice(fine, NOW)).toBeNull();
    });
  });

  it('never tells the technician which answer to pick (App Review guideline 5.1.1(iv))', () => {
    const notices = [locationNotice(denied, NOW)!, locationNotice(reading({ approximateOnly: true }), NOW)!];
    for (const notice of notices) {
      const words = `${notice.title} ${notice.body} ${notice.footer}`;
      expect(words).not.toMatch(/\b(allow|always|while using|turn (it )?on|switch (it )?on|enable|please|must|should|need to)\b/i);
    }
  });
});

describe('readingFrom', () => {
  const position = { coords: { accuracy: 3000 }, timestamp: NOW };

  it('maps the location library’s permission answer', () => {
    expect(readingFrom({ granted: true, status: 'granted' }, null, 'ios').permission).toBe('GRANTED');
    expect(readingFrom({ granted: false, status: 'denied' }, null, 'ios').permission).toBe('DENIED');
    expect(readingFrom({ granted: false, status: 'undetermined' }, null, 'ios').permission).toBe('UNDETERMINED');
  });

  it('takes Android’s own word on an approximate position', () => {
    const coarse = { granted: true, status: 'granted', android: { accuracy: 'coarse' as const } };
    const fine = { granted: true, status: 'granted', android: { accuracy: 'fine' as const } };
    expect(readingFrom(coarse, null, 'android').approximateOnly).toBe(true);
    expect(readingFrom(fine, null, 'android').approximateOnly).toBe(false);
  });

  it('leaves an iPhone to its last position', () => {
    expect(readingFrom({ granted: true, status: 'granted' }, position, 'ios')).toEqual({
      permission: 'GRANTED',
      approximateOnly: null,
      lastPosition: { accuracyMeters: 3000, at: NOW },
    });
  });
});
