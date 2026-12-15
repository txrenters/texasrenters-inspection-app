import { LOCATION_NOTICE, needsLocationNotice } from '../src/location/location-consent';

/**
 * The notice before the location prompt (Google Play, 2026-12-16): shown once,
 * only where the phone would ask, and saying what the recording really does.
 */
describe('the location notice', () => {
  it('comes before the prompt on a phone that has not allowed location', () => {
    expect(needsLocationNotice(false, false)).toBe(true);
  });

  it('is shown when the permission could not be read, rather than skipped', () => {
    expect(needsLocationNotice(false, null)).toBe(true);
  });

  it('is not shown to a phone that already allows location: there is no prompt to come before', () => {
    expect(needsLocationNotice(false, true)).toBe(false);
  });

  it('is shown once, whatever the answer was', () => {
    expect(needsLocationNotice(true, false)).toBe(false);
  });

  it('says what is collected, when, that it carries on minimised, and how to pause it', () => {
    const text = [LOCATION_NOTICE.title, ...LOCATION_NOTICE.body].join(' ');

    expect(text).toMatch(/location/i);
    expect(text).toMatch(/Monday to Friday, 7 AM to 6 PM/);
    expect(text).toMatch(/minimised or the screen is locked/);
    expect(text).toMatch(/notification/);
    expect(text).toMatch(/pause it in Settings/);
  });

  it('never words its button as the answer to the system prompt', () => {
    // App Review guideline 5.1.1(iv): a pre-permission screen may not steer it.
    expect(LOCATION_NOTICE.accept).not.toMatch(/allow/i);
  });
});
