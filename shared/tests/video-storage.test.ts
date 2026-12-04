import { describe, expect, it } from 'vitest';

import {
  MAX_TAKE_SECONDS,
  MAX_VIDEO_SECONDS,
  streamReservationSeconds,
  videoStorageState,
} from '../src/contracts/video-storage';

/**
 * Cloudflare Stream holds an upload's `maxDurationSeconds` of the plan until
 * the video lands. Every upload asked for thirty minutes until the plan filled
 * on 2026-12-04.
 */
describe('streamReservationSeconds', () => {
  it('holds a full take and a minute, not thirty minutes', () => {
    expect(streamReservationSeconds(90)).toBe(MAX_TAKE_SECONDS + 60);
    expect(streamReservationSeconds(MAX_TAKE_SECONDS)).toBe(MAX_TAKE_SECONDS + 60);
  });

  it('never holds less than a take, for a rescued take whose length was estimated short', () => {
    expect(streamReservationSeconds(0)).toBe(MAX_TAKE_SECONDS + 60);
    expect(streamReservationSeconds(Number.NaN)).toBe(MAX_TAKE_SECONDS + 60);
    expect(streamReservationSeconds(-5)).toBe(MAX_TAKE_SECONDS + 60);
  });

  it('holds more for a longer video an older app declares, up to what the server accepts', () => {
    expect(streamReservationSeconds(900.2)).toBe(901 + 60);
    expect(streamReservationSeconds(MAX_VIDEO_SECONDS)).toBe(MAX_VIDEO_SECONDS);
  });
});

describe('videoStorageState', () => {
  it('is FULL as on 2026-12-04, 1,003 of 1,000 minutes', () => {
    expect(videoStorageState(1003, 1000)).toBe('FULL');
  });

  it('is FULL once what is left would not hold one more take', () => {
    // Eleven minutes a take: Cloudflare refuses before the plan is reached.
    expect(videoStorageState(990, 1000)).toBe('FULL');
    expect(videoStorageState(989, 1000)).toBe('NEARLY_FULL');
  });

  it('is NEARLY_FULL from 90% of the plan', () => {
    expect(videoStorageState(900, 1000)).toBe('NEARLY_FULL');
    expect(videoStorageState(899, 1000)).toBe('OK');
  });

  it('is OK with no limit reported', () => {
    expect(videoStorageState(5000, null)).toBe('OK');
    expect(videoStorageState(5000, 0)).toBe('OK');
  });
});
