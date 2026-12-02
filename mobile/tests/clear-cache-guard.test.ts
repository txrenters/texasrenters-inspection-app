import { clearCacheBlockedMessage, unsentLocalEvidence } from '../src/utils/clear-cache-guard';

/**
 * Clear Local Cache deletes every recording and photograph on the phone. It
 * was held back by unsent videos alone, so photographs still waiting for a
 * signal went with the rest (2026-12-02).
 */
describe('what Clear Local Cache would lose', () => {
  it('counts every photograph the server does not have yet', () => {
    expect(
      unsentLocalEvidence({
        uploads: [],
        snapshots: [
          { uploadStatus: 'PENDING' },
          { uploadStatus: 'UPLOADING' },
          { uploadStatus: 'FAILED' },
          // Never tried yet.
          {},
          { uploadStatus: 'UPLOADED' },
        ],
      }),
    ).toEqual({ videos: 0, photos: 4 });
  });

  it('still counts videos as it did', () => {
    expect(unsentLocalEvidence({ uploads: [{ status: 'PENDING' }, { status: 'FAILED' }, { status: 'COMPLETED' }], snapshots: [] })).toEqual({
      videos: 2,
      photos: 0,
    });
  });

  it('blocks on photographs alone', () => {
    expect(clearCacheBlockedMessage({ videos: 0, photos: 1 })).toBe(
      '1 photo on this phone has not reached TexasRenters yet. Clearing now would delete it. Let it finish sending first.',
    );
  });

  it('names both when both are waiting', () => {
    expect(clearCacheBlockedMessage({ videos: 2, photos: 5 })).toContain('2 videos and 5 photos on this phone have not reached');
  });

  it('lets the cache be cleared when everything has gone', () => {
    expect(clearCacheBlockedMessage({ videos: 0, photos: 0 })).toBeNull();
  });
});
