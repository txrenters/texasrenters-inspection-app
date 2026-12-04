import {
  createBackgroundUploader,
  NATIVE_CALL_TIMEOUT_MS,
  NOT_ANSWERING_MESSAGE,
  STALLED_MESSAGE,
  type BackgroundUploadNative,
  type BackgroundUploadRecord,
  type BackgroundUploadRequest,
} from '../src/media/background-upload';
import { createDrainLock, createUploadSlots, type UploadPlan } from '../src/media/upload-slots';
import { backgroundWholeFileSender } from '../src/media/whole-file-upload';

/**
 * No upload holds the phone's queue for ever (2026-12-04).
 *
 * On 2026-12-03 a move-in's first five rooms went up within a minute of each
 * take. Then nothing more left the phone -- no video, no photograph -- for
 * the last forty minutes of the walk, with the app on screen and a signal.
 * End job opened upload links for the ten videos the queue had never
 * started, the job went to the office, and the phone was put away with all
 * ten on it. The Error log had nothing.
 *
 * Every wait in that queue ended only when the platform answered: a transfer
 * handed over, a place among the recordings going up at once, a pass of the
 * runner. These pin down that each now ends, and only while somebody is
 * watching -- behind the lock screen the platform sends as it can, which is
 * the point of handing it over. Everything here is invented.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** The native module, in memory; nothing moves unless the test says so. */
function fakeNative(options: { getNeverAnswers?: boolean; startNeverAnswers?: boolean } = {}) {
  const records = new Map<string, BackgroundUploadRecord>();
  const listeners = new Map<string, Set<(event: never) => void>>();
  const forgotten: string[] = [];
  const native: BackgroundUploadNative = {
    start: jest.fn((request: BackgroundUploadRequest) => {
      if (options.startNeverAnswers) return new Promise<BackgroundUploadRecord>(() => undefined);
      const record: BackgroundUploadRecord = { id: request.id, state: 'running', bytesSent: 0, bytesTotal: 100 };
      records.set(request.id, record);
      return Promise.resolve(record);
    }),
    get: jest.fn((id: string) =>
      options.getNeverAnswers
        ? new Promise<BackgroundUploadRecord | null>(() => undefined)
        : Promise.resolve(records.get(id) ?? null),
    ),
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
    forgotten,
    /** The platform reporting bytes sent, as its record shows them. */
    sent(id: string, bytesSent: number) {
      const record = records.get(id);
      if (record) records.set(id, { ...record, bytesSent });
    },
  };
}

const request = (id = 'tus:https://upload.test/tus/abc'): BackgroundUploadRequest => ({
  id,
  url: 'https://upload.test/tus/abc',
  method: 'PATCH',
  fileUri: 'file:///take.mp4',
  headers: { 'Upload-Offset': '0' },
});

/** Lets the promises the timers released run. */
async function advance(ms: number) {
  await jest.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-03T21:20:00.000Z'));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('a transfer handed to the platform', () => {
  const uploaderFor = (native: BackgroundUploadNative, watching = () => true) =>
    createBackgroundUploader(native, 5 * SECOND, { stalledAfterMs: 5 * MINUTE, watching });

  it('is stopped and handed back when it sends nothing for five minutes with the app on screen', async () => {
    const fake = fakeNative();
    let answer: BackgroundUploadRecord | undefined;
    void uploaderFor(fake.native)
      .send(request())
      .then((record) => (answer = record));

    await advance(4 * MINUTE + 50 * SECOND);
    expect(answer).toBeUndefined();
    await advance(15 * SECOND);

    expect(answer).toMatchObject({ state: 'finished', error: STALLED_MESSAGE });
    expect(answer?.status).toBeUndefined();
    // Forgotten, which stops it on the platform: the queue starts it again in front of the technician.
    expect(fake.forgotten).toEqual([request().id]);
  });

  it('is left alone for as long as it keeps sending, however slowly', async () => {
    const fake = fakeNative();
    let answer: BackgroundUploadRecord | undefined;
    void uploaderFor(fake.native)
      .send(request())
      .then((record) => (answer = record));

    for (let minute = 1; minute <= 20; minute += 1) {
      fake.sent(request().id, minute);
      await advance(MINUTE);
    }

    expect(answer).toBeUndefined();
    expect(fake.forgotten).toEqual([]);
  });

  it('is never stopped while the app is off screen: the platform sends behind the lock screen as it can', async () => {
    const fake = fakeNative();
    let answer: BackgroundUploadRecord | undefined;
    void uploaderFor(fake.native, () => false)
      .send(request())
      .then((record) => (answer = record));

    await advance(60 * MINUTE);

    expect(answer).toBeUndefined();
    expect(fake.forgotten).toEqual([]);
  });

  it('starts its clock again after JavaScript was asleep, rather than counting the sleep', async () => {
    const fake = fakeNative();
    let answer: BackgroundUploadRecord | undefined;
    void uploaderFor(fake.native)
      .send(request())
      .then((record) => (answer = record));
    await advance(10 * SECOND);

    // Twenty-five minutes behind the lock screen, with no timer firing.
    jest.setSystemTime(Date.now() + 25 * MINUTE);
    await advance(5 * SECOND);
    expect(answer).toBeUndefined();

    // Five more on screen with nothing sent: now it is stopped.
    await advance(5 * MINUTE);
    expect(answer).toMatchObject({ error: STALLED_MESSAGE });
  });

  it('ends even when the native module stops answering', async () => {
    const fake = fakeNative({ getNeverAnswers: true });
    let answer: BackgroundUploadRecord | undefined;
    void uploaderFor(fake.native)
      .send(request())
      .then((record) => (answer = record));

    await advance(5 * MINUTE + NATIVE_CALL_TIMEOUT_MS + 10 * SECOND);

    expect(answer).toMatchObject({ error: STALLED_MESSAGE });
  });

  it('is not waited on for ever when handing it over gets no answer', async () => {
    const fake = fakeNative({ startNeverAnswers: true });
    const sent = uploaderFor(fake.native).send(request());
    const settled = expect(sent).rejects.toThrow(NOT_ANSWERING_MESSAGE);

    await advance(NATIVE_CALL_TIMEOUT_MS);

    await settled;
  });

  it('reaches the video queue as a failure to retry, with the reason in it', async () => {
    const fake = fakeNative();
    const sender = backgroundWholeFileSender(uploaderFor(fake.native));
    const sent = sender({
      url: 'https://upload.test/tus/abc',
      localUri: 'file:///take.mp4',
      headers: {},
      onProgress: () => undefined,
    });
    const settled = expect(sent).rejects.toThrow(STALLED_MESSAGE);

    await advance(5 * MINUTE + 10 * SECOND);

    await settled;
  });
});

describe("the recordings' places in the queue", () => {
  const whole: UploadPlan = { path: 'whole-file', alone: false };
  const chunks: UploadPlan = { path: 'chunks', alone: true };
  const inFront = { filming: false, handOverNow: true };

  function slots(limit: number, options: { watching?: () => boolean } = {}) {
    let foreground: () => void = () => undefined;
    const created = createUploadSlots(limit, {
      stalledAfterMs: 10 * MINUTE,
      watching: options.watching ?? (() => true),
      onForeground: (listener) => {
        foreground = listener;
      },
    });
    return { slots: created, backOnScreen: () => foreground() };
  }

  it('stop keeping the others waiting once a recording has moved nothing for ten minutes on screen', () => {
    const { slots: queue } = slots(1);
    queue.start('stuck', whole);
    expect(queue.mayStart(whole, inFront)).toBe(false);

    jest.setSystemTime(Date.now() + 10 * MINUTE);

    expect(queue.mayStart(whole, inFront)).toBe(true);
    // Still its own: never started a second time beside itself.
    expect(queue.holds('stuck')).toBe(true);
    // Named once.
    expect(queue.newlyStalled()).toEqual(['stuck']);
    expect(queue.newlyStalled()).toEqual([]);
  });

  it('do the same for one sent alone, which kept every other recording back', () => {
    const { slots: queue } = slots(4);
    queue.start('alone', chunks);
    expect(queue.mayStart(whole, inFront)).toBe(false);

    jest.setSystemTime(Date.now() + 10 * MINUTE);

    expect(queue.mayStart(whole, inFront)).toBe(true);
  });

  it('stay taken by a recording that keeps moving', () => {
    const { slots: queue } = slots(1);
    queue.start('slow', whole);
    for (let minute = 0; minute < 30; minute += 3) {
      jest.setSystemTime(Date.now() + 3 * MINUTE);
      queue.moved('slow');
    }

    expect(queue.mayStart(whole, inFront)).toBe(false);
    expect(queue.newlyStalled()).toEqual([]);
  });

  it('count no time the app spent off screen, and start counting again when it is back', () => {
    let onScreen = false;
    const { slots: queue, backOnScreen } = slots(1, { watching: () => onScreen });
    queue.start('pocket', whole);

    jest.setSystemTime(Date.now() + 40 * MINUTE);
    expect(queue.mayStart(whole, inFront)).toBe(false);

    onScreen = true;
    backOnScreen();
    jest.setSystemTime(Date.now() + 9 * MINUTE);
    expect(queue.mayStart(whole, inFront)).toBe(false);
    jest.setSystemTime(Date.now() + MINUTE);
    expect(queue.mayStart(whole, inFront)).toBe(true);
  });

  it('let a stalled recording chunk again once nothing else is moving beside it', () => {
    const { slots: queue } = slots(2);
    queue.start('chunked', chunks);
    queue.start('stuck', whole);
    expect(queue.mayChunk('chunked', false)).toBe(false);

    jest.setSystemTime(Date.now() + 10 * MINUTE);
    queue.moved('chunked');

    expect(queue.mayChunk('chunked', false)).toBe(true);
  });
});

describe("the upload runner's passes", () => {
  function lock(options: { watching?: () => boolean } = {}) {
    let foreground: () => void = () => undefined;
    const created = createDrainLock({
      stalledAfterMs: 10 * MINUTE,
      watching: options.watching ?? (() => true),
      onForeground: (listener) => {
        foreground = listener;
      },
    });
    return { lock: created, backOnScreen: () => foreground() };
  }

  it('run one at a time', () => {
    const { lock: runner } = lock();
    const first = runner.acquire();
    expect(first).toEqual({ token: expect.any(Number) });
    expect(runner.acquire()).toBeNull();

    runner.release(first!.token);

    expect(runner.acquire()).not.toBeNull();
  });

  it('start beside one that has run for ten minutes on screen, and say how long it ran', () => {
    const { lock: runner } = lock();
    const stuck = runner.acquire()!;

    jest.setSystemTime(Date.now() + 10 * MINUTE);
    const next = runner.acquire();

    expect(next).toEqual({ token: expect.any(Number), replacedAfterMs: 10 * MINUTE });
    // The stuck one ending late does not free the place of the one that replaced it.
    runner.release(stuck.token);
    expect(runner.acquire()).toBeNull();
    runner.release(next!.token);
    expect(runner.acquire()).not.toBeNull();
  });

  it('count no time off screen: a pass waiting behind the lock screen is the platform sending', () => {
    let onScreen = false;
    const { lock: runner, backOnScreen } = lock({ watching: () => onScreen });
    runner.acquire();

    jest.setSystemTime(Date.now() + 40 * MINUTE);
    expect(runner.acquire()).toBeNull();

    onScreen = true;
    backOnScreen();
    jest.setSystemTime(Date.now() + 9 * MINUTE);
    expect(runner.acquire()).toBeNull();
    jest.setSystemTime(Date.now() + MINUTE);
    expect(runner.acquire()).toMatchObject({ replacedAfterMs: 10 * MINUTE });
  });
});
