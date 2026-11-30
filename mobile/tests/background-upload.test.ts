import {
  createBackgroundUploader,
  photoUploadId,
  wholeFileUploadId,
  type BackgroundUploadNative,
  type BackgroundUploadRecord,
  type BackgroundUploadRequest,
} from '../src/media/background-upload';
import { PhotoUploadError, uploadRoomPhoto } from '../src/media/photo-upload';
import { retryPlanFor } from '../src/media/snapshot-upload';
import { uploadFileInChunks } from '../src/media/tus-upload';
import { MAX_HANDED_OVER_AT_ONCE, MAX_UPLOADS_AT_ONCE, uploadsAtOnce } from '../src/media/upload-slots';
import { backgroundWholeFileSender } from '../src/media/whole-file-upload';

/**
 * Uploads the phone carries on with after the app is put away (2026-11-30).
 *
 * The queue used to hand iOS one or two recordings at a time, only while the
 * app was open, and on Android every upload ended with the app's process.
 * `modules/background-upload` hands each file to the platform instead; these
 * pin down the JavaScript half against a stand-in for it: an upload asked for
 * again attaches to the one already made, an answer that arrived while the
 * app was closed is collected, and a transfer still going is waited out before
 * Cloudflare's offset is read.
 */

const mockFile = { exists: true, size: 0, open: jest.fn() };
jest.mock('expo-file-system', () => ({ File: jest.fn(() => mockFile) }));
jest.mock('expo-file-system/legacy', () => ({
  createUploadTask: () => {
    throw new Error('the expo-file-system uploader is not used when the background one is there');
  },
  FileSystemUploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
  FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
}));
jest.mock('../src/auth/session', () => ({
  getSession: async () => ({ accessToken: 'token-1' }),
}));
jest.mock('../src/config/environment', () => ({
  environment: { apiBaseUrl: 'https://api.test', apiBaseUrls: ['https://api.test'] },
}));

/** The native module, in memory: uploads finish when the test says so. */
function fakeNative() {
  const records = new Map<string, BackgroundUploadRecord>();
  const listeners = new Map<string, Set<(event: never) => void>>();
  const started: BackgroundUploadRequest[] = [];
  const forgotten: string[] = [];
  const emit = (event: string, body: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(body as never);
  };
  const native: BackgroundUploadNative = {
    start: jest.fn(async (request: BackgroundUploadRequest) => {
      const existing = records.get(request.id);
      if (existing) return existing;
      started.push(request);
      const record: BackgroundUploadRecord = { id: request.id, state: 'running', bytesSent: 0, bytesTotal: 0 };
      records.set(request.id, record);
      return record;
    }),
    get: jest.fn(async (id: string) => records.get(id) ?? null),
    list: jest.fn(async () => [...records.values()]),
    forget: jest.fn(async (id: string) => {
      forgotten.push(id);
      records.delete(id);
    }),
    addListener: ((event: string, listener: (event: never) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return { remove: () => set.delete(listener) };
    }) as BackgroundUploadNative['addListener'],
  };
  return {
    native,
    started,
    forgotten,
    listenerCount: () => [...listeners.values()].reduce((total, set) => total + set.size, 0),
    /** The platform finishing an upload, with the app listening. */
    finish(id: string, answer: Partial<BackgroundUploadRecord>, { quietly = false } = {}) {
      const record: BackgroundUploadRecord = {
        ...(records.get(id) ?? { id, bytesSent: 0, bytesTotal: 0 }),
        ...answer,
        state: 'finished',
      };
      records.set(id, record);
      if (!quietly) emit('onUploadFinished', record);
    },
    progress(id: string, bytesSent: number, bytesTotal: number) {
      emit('onUploadProgress', { id, bytesSent, bytesTotal });
    },
    /** An upload the platform already holds, from before a restart. */
    hold(record: BackgroundUploadRecord) {
      records.set(record.id, record);
    },
  };
}

const request = (id = 'upload-1'): BackgroundUploadRequest => ({
  id,
  url: 'https://upload.test/tus/abc',
  method: 'PATCH',
  fileUri: 'file:///take.mp4',
  headers: { 'Upload-Offset': '0' },
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('the background uploader', () => {
  it('hands the file over and resolves with the answer once the platform has sent it', async () => {
    const fake = fakeNative();
    const uploader = createBackgroundUploader(fake.native, 60_000);
    const progress: number[] = [];

    const sent = uploader.send(request(), (bytes) => progress.push(bytes));
    await flush();
    fake.progress('upload-1', 5, 10);
    fake.finish('upload-1', { status: 204, headers: { 'Upload-Offset': '10' } });

    await expect(sent).resolves.toMatchObject({ state: 'finished', status: 204 });
    expect(fake.started).toHaveLength(1);
    expect(progress).toEqual([5]);
    // Collected, so the record is dropped, and nothing is left listening.
    expect(fake.forgotten).toEqual(['upload-1']);
    expect(fake.listenerCount()).toBe(0);
  });

  it('collects an answer that arrived while the app was closed, without sending again', async () => {
    const fake = fakeNative();
    fake.hold({ id: 'upload-1', state: 'finished', bytesSent: 10, bytesTotal: 10, status: 204 });
    const uploader = createBackgroundUploader(fake.native, 60_000);

    await expect(uploader.send(request())).resolves.toMatchObject({ status: 204 });
    expect(fake.started).toHaveLength(0);
    expect(fake.forgotten).toEqual(['upload-1']);
  });

  it('attaches to a transfer still going rather than starting a second beside it', async () => {
    const fake = fakeNative();
    fake.hold({ id: 'upload-1', state: 'running', bytesSent: 4, bytesTotal: 10 });
    const uploader = createBackgroundUploader(fake.native, 60_000);

    const sent = uploader.send(request());
    await flush();
    fake.finish('upload-1', { status: 204 });

    await expect(sent).resolves.toMatchObject({ status: 204 });
    expect(fake.started).toHaveLength(0);
  });

  it('notices an upload that finished without telling it, on its next check', async () => {
    jest.useFakeTimers();
    try {
      const fake = fakeNative();
      const uploader = createBackgroundUploader(fake.native, 5_000);
      const sent = uploader.send(request());
      await jest.advanceTimersByTimeAsync(0);
      // The event went nowhere: JavaScript was reloaded, or asleep.
      fake.finish('upload-1', { status: 204 }, { quietly: true });
      await jest.advanceTimersByTimeAsync(5_000);

      await expect(sent).resolves.toMatchObject({ status: 204 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles nothing when the platform holds nothing under that id', async () => {
    const fake = fakeNative();
    await expect(createBackgroundUploader(fake.native, 60_000).settle('upload-1')).resolves.toBeNull();
    expect(fake.forgotten).toEqual([]);
  });

  it('names a recording by its upload link and a photograph by its idempotency key', () => {
    expect(wholeFileUploadId('https://upload.test/tus/abc')).toBe('tus:https://upload.test/tus/abc');
    expect(photoUploadId('snapshot-1')).toBe('photo:snapshot-1');
  });
});

describe('a recording sent whole through it', () => {
  it('goes as a tus PATCH that Android may resume, and answers with Cloudflare’s status', async () => {
    const fake = fakeNative();
    const send = backgroundWholeFileSender(createBackgroundUploader(fake.native, 60_000));
    const id = wholeFileUploadId('https://upload.test/tus/abc');

    const answer = send({
      url: 'https://upload.test/tus/abc',
      localUri: 'file:///take.mp4',
      headers: { 'Upload-Offset': '0' },
      onProgress: () => undefined,
    });
    await flush();
    fake.finish(id, { status: 204, headers: { 'Upload-Offset': '10' } });

    await expect(answer).resolves.toEqual({ status: 204, headers: { 'Upload-Offset': '10' } });
    expect(fake.started[0]).toMatchObject({ id, method: 'PATCH', tusResume: true, fileUri: 'file:///take.mp4' });
  });

  it('throws when there was no answer at all, so the queue reads the offset and carries on', async () => {
    const fake = fakeNative();
    const send = backgroundWholeFileSender(createBackgroundUploader(fake.native, 60_000));
    const answer = send({
      url: 'https://upload.test/tus/abc',
      localUri: 'file:///take.mp4',
      headers: {},
      onProgress: () => undefined,
    });
    await flush();
    fake.finish(wholeFileUploadId('https://upload.test/tus/abc'), {
      error: 'The upload stopped when the app was closed.',
    });

    await expect(answer).rejects.toThrow('The upload stopped when the app was closed.');
  });

  it('waits out the transfer still going before asking Cloudflare how much it has', async () => {
    const fake = fakeNative();
    const url = 'https://upload.test/tus/abc';
    fake.hold({ id: wholeFileUploadId(url), state: 'running', bytesSent: 3, bytesTotal: 10 });
    const wholeFile = backgroundWholeFileSender(createBackgroundUploader(fake.native, 60_000));
    mockFile.exists = true;
    mockFile.size = 10;
    mockFile.open.mockReturnValue({ offset: 0, readBytes: () => new Uint8Array(0), close() {} });
    const order: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
      order.push(init.method ?? 'GET');
      return { ok: true, status: 200, headers: new Headers({ 'upload-offset': '10' }) };
    }) as never;
    try {
      const done = uploadFileInChunks({ uploadUrl: url, localUri: 'file:///take.mp4', wholeFile });
      await flush();
      // Nothing asked of Cloudflare while the platform is still sending.
      expect(order).toEqual([]);
      order.push('platform finished');
      fake.finish(wholeFileUploadId(url), { status: 204 });

      await expect(done).resolves.toBe(10);
      expect(order).toEqual(['platform finished', 'HEAD']);
      // Nothing sent again: Cloudflare already has it all.
      expect(fake.started).toHaveLength(0);
    } finally {
      global.fetch = originalFetch;
    }
  });
});

describe('how many go at once', () => {
  it('hands four to the platform’s queue, and keeps two where the binary has no such queue', () => {
    expect(uploadsAtOnce(true)).toBe(MAX_HANDED_OVER_AT_ONCE);
    expect(uploadsAtOnce(false)).toBe(MAX_UPLOADS_AT_ONCE);
    expect(MAX_HANDED_OVER_AT_ONCE).toBeGreaterThan(MAX_UPLOADS_AT_ONCE);
  });
});

describe('a photograph sent through it', () => {
  const input = {
    roomId: 'area-1',
    uri: 'file:///photos/kitchen-1.jpg',
    captureType: 'AREA_OVERVIEW' as const,
    idempotencyKey: 'snapshot-1',
    width: 1600.4,
    videoTimestampMs: 1234.6,
  };

  it('goes as a form, under its idempotency key, with the fields the server reads', async () => {
    const fake = fakeNative();
    const result = uploadRoomPhoto(input, createBackgroundUploader(fake.native, 60_000));
    await flush();
    fake.finish(photoUploadId('snapshot-1'), { status: 201, body: JSON.stringify({ id: 'photo-9' }) });

    await expect(result).resolves.toEqual({ id: 'photo-9' });
    expect(fake.started[0]).toMatchObject({
      id: 'photo:snapshot-1',
      url: 'https://api.test/api/v1/technician/rooms/area-1/photos',
      method: 'POST',
      fileUri: 'file:///photos/kitchen-1.jpg',
      headers: { authorization: 'Bearer token-1' },
      multipart: {
        fieldName: 'file',
        mimeType: 'image/jpeg',
        fileName: 'kitchen-1.jpg',
        parameters: {
          idempotencyKey: 'snapshot-1',
          captureType: 'AREA_OVERVIEW',
          width: '1600',
          videoTimestampMs: '1235',
        },
      },
    });
  });

  it('reports the server’s refusal with its status, and a sign-in that ran out is tried again', async () => {
    const fake = fakeNative();
    // Sent after the phone found a signal again, with the token it was handed.
    fake.hold({
      id: photoUploadId('snapshot-1'),
      state: 'finished',
      bytesSent: 0,
      bytesTotal: 0,
      status: 401,
      body: JSON.stringify({ message: 'Token expired' }),
    });

    const failure = await uploadRoomPhoto(input, createBackgroundUploader(fake.native, 60_000)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PhotoUploadError);
    expect((failure as PhotoUploadError).status).toBe(401);
    expect((failure as PhotoUploadError).message).toBe('Token expired');
    expect(retryPlanFor(401, 1).kind).toBe('retry');
  });

  it('counts no answer at all as one to try again', async () => {
    const fake = fakeNative();
    const result = uploadRoomPhoto(input, createBackgroundUploader(fake.native, 60_000)).catch(
      (error: unknown) => error,
    );
    await flush();
    fake.finish(photoUploadId('snapshot-1'), { error: 'The network connection was lost.' });

    const failure = (await result) as PhotoUploadError;
    expect(failure).toBeInstanceOf(PhotoUploadError);
    expect(failure.status).toBeUndefined();
    expect(failure.message).toBe('The network connection was lost.');
    expect(retryPlanFor(failure.status, 1).kind).toBe('retry');
  });
});
