import { z } from 'zod';

import { clearErrorLog, readErrorLog } from '../src/lib/error-log';
import { drainOfflineWrites, JOB_STOCK_KIND, jobStockEntryId } from '../src/repositories/api/offline-writes';
import { enqueueMutation, QUEUE_ENTRY_MAX_ATTEMPTS, readQueue } from '../src/storage/mutation-queue';
import { ApiConnectionError, ApiRefusalError, SessionExpiredError, storeApiRecord } from '../src/storage/offline-record-cache';
import { dismissWriteRefusals, readWriteRefusals, type RefusedWrite } from '../src/storage/write-refusals';
import { refusedWritesSummary } from '../src/utils/refused-writes';

/**
 * Held writes the server refused after the phone had kept them (2026-12-02).
 *
 * On 2026-11-30 a technician's whole move-in walk never reached the server:
 * no start, no media, no submission, and the job closed in Jobber. A Start job
 * or a Submit Evidence sent later and refused then -- 409, the job is done --
 * was deleted from the queue with no trace on the phone or off it. Now it is
 * written down for the job screen and reported to the office with the job and
 * area. Every id, job and area here is invented.
 */

const mockStore = new Map<string, string>();

jest.mock('../src/storage/demo-storage', () => ({
  demoStorage: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStore.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStore.delete(key);
    },
  },
  demoStorageNow: { getItem: () => null, setItem: () => undefined },
}));
jest.mock('../src/auth/session', () => ({
  signedInUserId: async () => 'tech-1',
  SessionExpiredError: class SessionExpiredError extends Error {},
}));
jest.mock('../src/media/room-snapshot-flush', () => ({
  flushRoomSnapshotsNow: async () => undefined,
}));

const JOB = 'job-0001';
const closed = () => new ApiRefusalError('This job was completed in Jobber.', 409, 'INSPECTION_NOT_ACTIVE');

/** The reporter writes after the drain returns; let it. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const area = (id: string, name: string) =>
  storeApiRecord(`room:${id}`, z.any(), { id, inspectionId: JOB, name });

beforeEach(async () => {
  mockStore.clear();
  await clearErrorLog();
  // The log echoes each report to the console in a development build.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('a held write the server refuses', () => {
  it('is written down for the job, and the office is told which job', async () => {
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });

    await drainOfflineWrites(async () => {
      throw closed();
    });
    await settled();

    expect(await readQueue()).toEqual([]);
    expect(await readWriteRefusals()).toEqual([
      expect.objectContaining({ id: `start:${JOB}`, kind: 'job-start', inspectionId: JOB, roomId: null, gaveUp: false, reason: 'This job was completed in Jobber.' }),
    ]);
    const [entry] = await readErrorLog();
    expect(entry).toMatchObject({ source: 'queued-write', context: { inspectionId: JOB } });
    expect(entry?.message).toContain('job-start');
    expect(entry?.message).toContain('409 INSPECTION_NOT_ACTIVE');
    expect(entry?.message).toContain('This job was completed in Jobber.');
  });

  it('names the job of an area, which its queued submission does not carry', async () => {
    await area('area-1', 'Kitchen');
    await enqueueMutation({ id: 'complete:area-1', kind: 'room-complete', payload: { roomId: 'area-1' } });

    await drainOfflineWrites(async () => {
      throw closed();
    });
    await settled();

    expect(await readWriteRefusals()).toEqual([
      expect.objectContaining({ kind: 'room-complete', inspectionId: JOB, roomId: 'area-1', roomName: 'Kitchen' }),
    ]);
    expect((await readErrorLog())[0]?.context).toEqual({ inspectionId: JOB, roomId: 'area-1' });
  });

  it('is one report for a whole closed job, not one for each write', async () => {
    await area('area-1', 'Kitchen');
    await area('area-2', 'Garage');
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });
    await enqueueMutation({ id: 'complete:area-1', kind: 'room-complete', payload: { roomId: 'area-1' } });
    await enqueueMutation({ id: 'complete:area-2', kind: 'room-complete', payload: { roomId: 'area-2' } });
    for (const item of ['item-1', 'item-2', 'item-3'])
      await enqueueMutation({ id: `checklist:area-1:${item}`, kind: 'checklist-assessment', payload: { roomId: 'area-1', itemId: item } });

    await drainOfflineWrites(async () => {
      throw closed();
    });
    await settled();

    // Every one let go and written down...
    expect(await readQueue()).toEqual([]);
    expect(await readWriteRefusals()).toHaveLength(6);
    // ...and the office's log has one line for the job, counted by kind.
    const log = await readErrorLog();
    expect(log).toHaveLength(1);
    expect(log[0]?.message).toContain('job-start, room-complete x2, checklist-assessment x3');
    // Two areas, so the report names the job alone.
    expect(log[0]?.context).toEqual({ inspectionId: JOB });
  });

  it('is not written down while it is only waiting for a signal', async () => {
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });

    await drainOfflineWrites(async () => {
      throw new ApiConnectionError('cannot connect', 'transport');
    });
    await settled();

    expect(await readQueue()).toEqual([expect.objectContaining({ id: `start:${JOB}`, attempts: 1 })]);
    expect(await readWriteRefusals()).toEqual([]);
    expect(await readErrorLog()).toEqual([]);
  });

  it('is written down when the phone runs out of attempts, as given up', async () => {
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });

    for (let attempt = 0; attempt < QUEUE_ENTRY_MAX_ATTEMPTS; attempt += 1)
      await drainOfflineWrites(async () => {
        throw new ApiConnectionError('The server is temporarily unavailable.', 'unavailable');
      });
    await settled();

    expect(await readQueue()).toEqual([]);
    const [refusal] = await readWriteRefusals();
    expect(refusal).toMatchObject({ kind: 'job-start', inspectionId: JOB, gaveUp: true });
    expect(refusal?.reason).toContain(`tried ${QUEUE_ENTRY_MAX_ATTEMPTS} times`);
    expect((await readErrorLog())[0]?.message).toContain('dropped after their last attempt');
  });

  it('leaves stock slips to their own record, and still tells the office', async () => {
    await enqueueMutation({
      id: jobStockEntryId('slip-1'),
      kind: JOB_STOCK_KIND,
      payload: { inspectionId: JOB, kind: 'WITHDRAWAL', placeId: 'truck-1', lines: [], named: [], clientRequestId: 'slip-1', queuedAt: '2026-11-30T15:00:00.000Z' },
    });

    await drainOfflineWrites(async () => {
      throw closed();
    });
    await settled();

    expect(await readWriteRefusals()).toEqual([]);
    expect((await readErrorLog())[0]).toMatchObject({ source: 'queued-write', context: { inspectionId: JOB } });
  });

  it('is put away with the rest of the job once read', async () => {
    await area('area-1', 'Kitchen');
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });
    await enqueueMutation({ id: 'complete:area-1', kind: 'room-complete', payload: { roomId: 'area-1' } });
    await drainOfflineWrites(async () => {
      throw closed();
    });

    await dismissWriteRefusals((await readWriteRefusals()).map((row) => row.id));

    expect(await readWriteRefusals()).toEqual([]);
  });
});

describe('held writes when the sign-in has run out', () => {
  // A 401 on the first held write used to be read as the office refusing it,
  // and then the same for every write behind it: the whole queue deleted, each
  // with a "not recorded" note, for work nobody had looked at.
  it('keeps every one of them, writes nothing down and tells the office nothing', async () => {
    await area('area-1', 'Kitchen');
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });
    await enqueueMutation({ id: 'note:area-1', kind: 'room-note', payload: { roomId: 'area-1', note: 'Stain by the sink.' } });
    await enqueueMutation({ id: 'complete:area-1', kind: 'room-complete', payload: { roomId: 'area-1' } });
    let asked = 0;

    const result = await drainOfflineWrites(async () => {
      asked += 1;
      throw new SessionExpiredError();
    });
    await settled();

    expect(asked).toBe(1);
    expect(result).toEqual({ sent: 0, remaining: 3 });
    expect((await readQueue()).map((entry) => [entry.id, entry.attempts])).toEqual([
      [`start:${JOB}`, 0],
      ['note:area-1', 0],
      ['complete:area-1', 0],
    ]);
    expect(await readWriteRefusals()).toEqual([]);
    expect(await readErrorLog()).toEqual([]);
  });

  it('sends them once someone has signed in again', async () => {
    await enqueueMutation({ id: `start:${JOB}`, kind: 'job-start', payload: { inspectionId: JOB, startedAt: '2026-11-30T15:00:00.000Z' } });
    await drainOfflineWrites(async () => {
      throw new SessionExpiredError();
    });
    const sent: string[] = [];

    const result = await drainOfflineWrites(async (path) => {
      sent.push(path);
      return {};
    });

    expect(result).toEqual({ sent: 1, remaining: 0 });
    expect(sent).toEqual([`/api/v1/technician/inspections/${JOB}/start`]);
  });
});

describe('what the job screen says', () => {
  const row = (patch: Partial<RefusedWrite>): RefusedWrite => ({
    id: 'x',
    kind: 'job-start',
    inspectionId: JOB,
    roomId: null,
    roomName: null,
    gaveUp: false,
    reason: 'This job was completed in Jobber.',
    at: '2026-11-30T15:00:00.000Z',
    ...patch,
  });

  it('puts Start job first and names a few areas', () => {
    const summary = refusedWritesSummary([
      row({ id: 'complete:a1', kind: 'room-complete', roomId: 'a1', roomName: 'Kitchen' }),
      row({ id: 'complete:a2', kind: 'room-complete', roomId: 'a2', roomName: 'Garage' }),
      row({ id: `start:${JOB}` }),
    ]);

    expect(summary.lines).toEqual(['Start job', 'Submit Evidence for Kitchen and Garage']);
    // Shared by all three, so said once.
    expect(summary.reasons).toEqual(['This job was completed in Jobber.']);
  });

  it('counts areas past a few, and checklist answers always', () => {
    const areas = ['a1', 'a2', 'a3', 'a4'].map((id) => row({ id: `complete:${id}`, kind: 'room-complete', roomId: id, roomName: id }));
    const answers = ['i1', 'i2'].map((id) => row({ id, kind: 'checklist-assessment', roomId: 'a1', roomName: 'Kitchen' }));

    expect(refusedWritesSummary([...areas, ...answers]).lines).toEqual(['Submit Evidence for 4 areas', '2 checklist answers']);
  });

  it('says something for a kind it has no words for', () => {
    expect(refusedWritesSummary([row({ kind: 'from-a-later-build' })]).lines).toEqual(['Something else saved on this phone']);
  });
});
