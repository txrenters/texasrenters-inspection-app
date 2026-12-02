import { describe, expect, it } from 'vitest';

import {
  completedWithNothingFromApp,
  COULD_NOT_GET_IN_PREFIX,
  NOTHING_FROM_APP_REASON,
  visitStateOf,
} from '../src/contracts/visit-state.js';

/**
 * A move-in or move-out Jobber closed with nothing from the app (2026-12-02):
 * still a finished visit, flagged by its reason.
 */
describe('a visit Jobber closed with nothing from the app', () => {
  it('is flagged when finished with that reason', () => {
    expect(completedWithNothingFromApp({ status: 'COMPLETED', completionBlockedReason: NOTHING_FROM_APP_REASON })).toBe(
      true,
    );
  });

  it('still reads as done: Jobber is right that it is finished', () => {
    expect(visitStateOf({ status: 'COMPLETED', completionBlockedReason: NOTHING_FROM_APP_REASON })).toBe('DONE');
  });

  it('is not flagged once reopened, whatever the reason still says', () => {
    expect(
      completedWithNothingFromApp({ status: 'IN_PROGRESS', completionBlockedReason: NOTHING_FROM_APP_REASON }),
    ).toBe(false);
  });

  it('is not flagged for any other reason, or none', () => {
    expect(completedWithNothingFromApp({ status: 'COMPLETED', completionBlockedReason: null })).toBe(false);
    expect(completedWithNothingFromApp({ status: 'COMPLETED' })).toBe(false);
    expect(
      completedWithNothingFromApp({
        status: 'TECHNICIAN_SUBMITTED',
        completionBlockedReason: `${COULD_NOT_GET_IN_PREFIX}: tenant not home`,
      }),
    ).toBe(false);
    expect(
      completedWithNothingFromApp({ status: 'TBD', completionBlockedReason: 'Pending administrator determination.' }),
    ).toBe(false);
  });
});
