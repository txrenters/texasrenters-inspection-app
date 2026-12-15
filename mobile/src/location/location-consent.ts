import { OFFICE_HOURS_TEXT } from '@texasrenters/shared';

/**
 * Whether the location notice goes up before recording can start.
 *
 * Only when the phone would otherwise ask: a technician who already allowed
 * location sees no system prompt, so there is nothing for the notice to come
 * before, and the phones already in the field are not interrupted by it.
 * `null` is a permission that could not be read -- treated as not allowed, so
 * the notice is shown rather than skipped.
 */
export function needsLocationNotice(seen: boolean, foregroundGranted: boolean | null): boolean {
  return !seen && foregroundGranted !== true;
}

/**
 * The notice itself, in words that stay true.
 *
 * Google Play's rule for location: before the system prompt, say in the app
 * that location is collected, what for, and that it carries on while the app
 * is not on screen. Every claim here is what `shift-tracking.ts` does --
 * office hours only, minimised included, a notification while it runs, a
 * pause in Settings. No "Allow" on the button: App Review rejects copy that
 * steers the system prompt's answer (guideline 5.1.1(iv)).
 */
export const LOCATION_NOTICE = {
  title: 'Your location is shared with the office',
  body: [
    'TexasRenters Inspection collects your location so the office can see where you are on the dispatch map and time your visits and drives.',
    `It is recorded ${OFFICE_HOURS_TEXT}, Texas time, including while the app is minimised or the screen is locked. Never on weekends or holidays.`,
    'A notification shows the whole time it is recording. You can pause it in Settings.',
  ],
  next: 'Your phone asks for location access next.',
  accept: 'Continue',
  decline: 'Not now',
} as const;
