import type { RoomSnapshot, UploadItem } from '../src/domain/models';
import { clearErrorLog, readErrorLog } from '../src/lib/error-log';
import { VIDEO_STUCK_AFTER_ATTEMPTS } from '../src/lib/work-reports';
import { PhotoUploadError } from '../src/media/photo-upload';
import { MAX_AUTOMATIC_ATTEMPTS, uploadSnapshotNow } from '../src/media/snapshot-upload';
import { ApiUploadRepository } from '../src/repositories/api/repositories';
import { useDemoStore } from '../src/stores/demo.store';

/**
 * Photographs and videos that stop being sent, reported with their job and
 * area (2026-12-02).
 *
 * The upload and photograph paths never reported anything, so a walk whose
 * evidence never left the phone left no trace for the office. Each now
 * reports the one moment it stops: refused, out of attempts, or -- a video,
 * which never gives up by itself -- still retrying long after it should have
 * gone. Retries themselves are not reported. Every id here is invented.
 */

const mockUploadRoomPhoto = jest.fn();
jest.mock('../src/media/photo-upload', () => ({
  ...jest.requireActual('../src/media/photo-upload'),
  uploadRoomPhoto: (...args: unknown[]) => mockUploadRoomPhoto(...args),
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: async () => ({ exists: true, size: 1024 }),
  createUploadTask: () => {
    throw new Error('not reached');
  },
}));
jest.mock('../src/auth/session', () => ({
  getSession: async () => ({ accessToken: 'token' }),
  SessionExpiredError: class SessionExpiredError extends Error {},
}));
// No API address: the tick throws before sending anything, which is the
// plainest way to reach its retry.
jest.mock('../src/config/environment', () => ({
  environment: { apiBaseUrl: undefined, apiBaseUrls: [] },
}));

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const photo = (patch: Partial<RoomSnapshot> = {}): RoomSnapshot => ({
  id: 'photo-1',
  inspectionId: 'insp-1',
  roomId: 'area-1',
  uri: 'file:///photo-1.jpg',
  width: 100,
  height: 100,
  capturedAt: '2026-11-30T15:00:00.000Z',
  ...patch,
});

const port = { update: () => undefined };

beforeEach(async () => {
  mockUploadRoomPhoto.mockReset();
  await clearErrorLog();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('a photograph that stops being sent', () => {
  it('is reported when the server refuses it, with its job and area', async () => {
    mockUploadRoomPhoto.mockRejectedValue(new PhotoUploadError('This inspection is finalized.', 409));

    await uploadSnapshotNow(photo(), port);
    await settled();

    const log = await readErrorLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ source: 'photo-upload', context: { inspectionId: 'insp-1', roomId: 'area-1' } });
    expect(log[0]?.message).toContain('refused by the server (409)');
    expect(log[0]?.message).toContain('This inspection is finalized.');
  });

  it('is not reported while it will still be tried again', async () => {
    mockUploadRoomPhoto.mockRejectedValue(new PhotoUploadError('Service unavailable', 503));

    await uploadSnapshotNow(photo(), port);
    await settled();

    expect(await readErrorLog()).toEqual([]);
  });

  it('is reported once for an area, however many of its photographs stop the same way', async () => {
    mockUploadRoomPhoto.mockRejectedValue(new PhotoUploadError('This inspection is finalized.', 409));

    await uploadSnapshotNow(photo({ id: 'photo-2', roomId: 'area-2' }), port);
    await uploadSnapshotNow(photo({ id: 'photo-3', roomId: 'area-2' }), port);
    await uploadSnapshotNow(photo({ id: 'photo-4', roomId: 'area-3' }), port);
    await settled();

    // A second area is still its own report, so its id is not lost.
    expect((await readErrorLog()).map((entry) => entry.context?.roomId).sort()).toEqual(['area-2', 'area-3']);
  });

  it('is reported once it has used its last automatic attempt', async () => {
    mockUploadRoomPhoto.mockRejectedValue(new Error('Network request failed'));

    await uploadSnapshotNow(photo({ attempts: MAX_AUTOMATIC_ATTEMPTS - 1, uploadStatus: 'FAILED' }), port);
    await settled();

    const [entry] = await readErrorLog();
    expect(entry?.message).toContain(`not sent after ${MAX_AUTOMATIC_ATTEMPTS} attempts`);
    expect(entry?.message).toContain('Network request failed');
    expect(entry?.context).toEqual({ inspectionId: 'insp-1', roomId: 'area-1' });
  });
});

describe('a video that stops being sent', () => {
  const TECHNICIAN = 'tech-1';
  const waiting = (patch: Partial<UploadItem> = {}): UploadItem =>
    ({
      id: 'local-upload-media-1',
      ownerUserId: TECHNICIAN,
      mediaId: 'media-1',
      inspectionId: 'insp-1',
      roomId: 'area-1',
      propertyAddress: '1 Test St',
      roomName: 'Kitchen',
      durationSeconds: 90,
      estimatedSizeMb: 12,
      status: 'PENDING',
      progress: 0,
      processingStatus: 'VIDEO_PROCESSING',
      processingProgress: 0,
      createdAt: new Date().toISOString(),
      ...patch,
    }) as UploadItem;

  beforeEach(() => {
    useDemoStore.setState({ selectedUserId: TECHNICIAN, uploads: [], media: [] });
  });

  it('is reported when it turns FAILED, with its job, area and reason', async () => {
    // Its recording is gone from the phone: it can never be sent.
    useDemoStore.setState({ uploads: [waiting()] });

    await new ApiUploadRepository().tick();
    await settled();

    expect(useDemoStore.getState().uploads[0]?.status).toBe('FAILED');
    const [entry] = await readErrorLog();
    expect(entry).toMatchObject({ source: 'video-upload', context: { inspectionId: 'insp-1', roomId: 'area-1' } });
    expect(entry?.message).toContain('The recording file is no longer on this device.');
  });

  it('is reported once when it is still retrying long after it should have gone', async () => {
    useDemoStore.setState({
      uploads: [waiting({ attemptCount: VIDEO_STUCK_AFTER_ATTEMPTS - 1 })],
      media: [{ id: 'media-1', uri: 'file:///recordings/kitchen.mp4' } as never],
    });

    await new ApiUploadRepository().tick();
    await settled();

    const [after] = useDemoStore.getState().uploads;
    // Still retrying, as before: only now somebody hears of it.
    expect(after).toMatchObject({ status: 'PENDING', attemptCount: VIDEO_STUCK_AFTER_ATTEMPTS });
    const log = await readErrorLog();
    expect(log).toHaveLength(1);
    expect(log[0]?.message).toContain(`still not sent after ${VIDEO_STUCK_AFTER_ATTEMPTS} attempts`);
  });

  it('is not reported for an ordinary retry', async () => {
    useDemoStore.setState({
      uploads: [waiting({ attemptCount: 2 })],
      media: [{ id: 'media-1', uri: 'file:///recordings/kitchen.mp4' } as never],
    });

    await new ApiUploadRepository().tick();
    await settled();

    expect(useDemoStore.getState().uploads[0]?.attemptCount).toBe(3);
    expect(await readErrorLog()).toEqual([]);
  });
});
