import type { JobStock, JobStockItem, PhoneCatalogItem } from '@texasrenters/shared';

import { jobStockSchema } from '../src/repositories/api/job-stock-schema';
import { JOB_STOCK_KIND, QueuedOfflineError, drainOfflineWrites, jobStockEntryId, sendSavedFirst } from '../src/repositories/api/offline-writes';
import { ApiConnectionError } from '../src/storage/offline-record-cache';
import { useNetworkStore } from '../src/stores/network.store';
import { scanPiece } from '../src/utils/item-scan';
import { jobsToScanFor, piecesOutOfTruck, type PendingSlip } from '../src/utils/job-stock';

/**
 * A sticker for every piece, scanned to take out (the office, 2026-12-15:
 * "we scan to take out, it will show how many are remaining cause each that we
 * take out will be scanned and automatically deducted"). Every item, truck,
 * job and address here is invented.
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
}));
jest.mock('../src/media/room-snapshot-flush', () => ({ flushRoomSnapshotsNow: async () => undefined }));

beforeEach(() => {
  mockStore.clear();
  useNetworkStore.setState({ isOnline: true, isResolved: true });
});

const filter = (quantity: number): JobStockItem => ({ itemId: 'item-filter', code: 'FLT-0003', name: 'Filter 20x25x1', unit: 'each', quantity });
const CATALOG: PhoneCatalogItem[] = [
  { itemId: 'item-filter', code: 'FLT-0003', name: 'Filter 20x25x1', unit: 'each' },
  { itemId: 'item-battery', code: 'PRT-0001', name: 'Battery, 9 V', unit: 'each' },
];
const known = { catalog: CATALOG, placeName: 'Truck 1' };

describe('a scanned sticker', () => {
  it('takes out that one piece and says how many are left', () => {
    expect(scanPiece('flt-0003.0042', 'WITHDRAWAL', [filter(20)], new Set(), known)).toEqual({
      take: { item: filter(20), piece: 42, code: 'FLT-0003.0042' },
      said: { words: 'FLT-0003.0042 · Filter 20x25x1: taken. 19 left in Truck 1.', bad: false },
    });
  });

  it('is refused once it is out: each label goes out once', () => {
    expect(scanPiece('FLT-0003.0042', 'WITHDRAWAL', [filter(20)], new Set([42]), known)).toEqual({
      take: null,
      said: { words: 'FLT-0003.0042 has already been taken out. Each label goes out once.', bad: true },
    });
  });

  it('refuses an item\'s own label, which has no number and would count again on every scan', () => {
    expect(scanPiece('FLT-0003', 'WITHDRAWAL', [filter(20)], new Set(), known).said).toEqual({
      words: "This is FLT-0003's own label, with no piece number. Ask the office to print numbered labels for it, or use + below.",
      bad: true,
    });
  });

  it('says apart a code no item has, an item not in this truck, and a truck with none left', () => {
    expect(scanPiece('ZZZ-9', 'WITHDRAWAL', [filter(20)], new Set(), known).said.words).toBe('ZZZ-9 is not an item code. Check the label.');
    expect(scanPiece('ZZZ-9.0001', 'WITHDRAWAL', [filter(20)], new Set(), known).said.words).toBe('ZZZ-9.0001 is not a label of an item in use. Check the label.');
    expect(scanPiece('PRT-0001.0043', 'WITHDRAWAL', [filter(20)], new Set(), known).said.words).toBe('PRT-0001 is not in Truck 1.');
    expect(scanPiece('FLT-0003.0044', 'WITHDRAWAL', [filter(0)], new Set(), known).said.words).toBe('None of Filter 20x25x1 is left in Truck 1.');
  });

  it('puts back only a piece taken for this job from this truck', () => {
    expect(scanPiece('FLT-0003.0042', 'RETURN', [filter(2)], new Set([42]), known)).toMatchObject({ take: { piece: 42 }, said: { words: 'FLT-0003.0042 · Filter 20x25x1: going back into Truck 1.', bad: false } });
    expect(scanPiece('FLT-0003.0041', 'RETURN', [filter(2)], new Set([42]), known)).toMatchObject({ take: null, said: { words: 'FLT-0003.0041 was not taken from Truck 1 for this job.', bad: true } });
  });
});

describe('the stickers out for a job', () => {
  const recorded: JobStock['slips'] = [
    { id: 'slip-1', number: 'WD-0031', kind: 'WITHDRAWAL', at: '2026-12-15T15:00:00.000Z', place: 'Truck 1', placeId: 'truck-1', reversed: false, lines: [{ ...filter(2), pieces: [41, 42] }], clientRequestId: null },
    { id: 'slip-2', number: 'RT-0004', kind: 'RETURN', at: '2026-12-15T15:10:00.000Z', place: 'Truck 1', placeId: 'truck-1', reversed: false, lines: [{ ...filter(1), pieces: [41] }], clientRequestId: null },
    { id: 'slip-3', number: 'WD-0032', kind: 'WITHDRAWAL', at: '2026-12-15T15:20:00.000Z', place: 'Truck 2', placeId: 'truck-2', reversed: false, lines: [{ ...filter(1), pieces: [50] }], clientRequestId: null },
  ];
  const waiting: PendingSlip[] = [
    { inspectionId: 'job-1', kind: 'WITHDRAWAL', placeId: 'truck-1', lines: [{ itemId: 'item-filter', quantity: 1, pieces: [43] }], named: [filter(1)], clientRequestId: 'slip-key-0009', queuedAt: '2026-12-15T15:30:00.000Z' },
  ];

  it('counts what the office has and what this phone holds unsent, from this truck', () => {
    expect([...piecesOutOfTruck(recorded, waiting, 'truck-1')].sort()).toEqual([42, 43]);
    expect([...piecesOutOfTruck(recorded, waiting, 'truck-2')]).toEqual([50]);
  });

  it('keeps a slip line\'s stickers through the kept copy, and none for one from an older server', () => {
    const reply = { places: [], stock: [], slips: recorded, taken: [], catalog: CATALOG };
    expect(jobStockSchema.parse(JSON.parse(JSON.stringify(jobStockSchema.parse(reply)))).slips[0]!.lines[0]!.pieces).toEqual([41, 42]);
    const older = { ...reply, slips: [{ ...recorded[0]!, lines: [filter(2)] }] };
    expect(jobStockSchema.parse(older).slips[0]!.lines[0]!.pieces).toEqual([]);
  });

  it('sends the sticker with the slip, also when it waited for the signal', async () => {
    const slip = waiting[0]!;
    await expect(
      sendSavedFirst({ id: jobStockEntryId(slip.clientRequestId), kind: JOB_STOCK_KIND, payload: { ...slip } }, async () => {
        throw new ApiConnectionError('cannot connect', 'transport');
      }),
    ).rejects.toBeInstanceOf(QueuedOfflineError);
    const calls: unknown[] = [];
    await drainOfflineWrites(async (_path, _method, body) => {
      calls.push(body);
      return {};
    });
    expect(calls).toEqual([{ kind: 'WITHDRAWAL', placeId: 'truck-1', lines: [{ itemId: 'item-filter', quantity: 1, pieces: [43] }], clientRequestId: 'slip-key-0009' }]);
  });
});

describe('choosing the job on My truck', () => {
  const job = (id: string, status: string, scheduledAt: string, scheduledStartAt?: string) => ({ id, status: status as never, scheduledAt, scheduledStartAt, property: { id: `p-${id}`, address: `${id} Sample St`, cityStateZip: '', imageTone: 'a' as never } });

  it('offers today\'s jobs not finished, and a started one first, then by time', () => {
    const jobs = jobsToScanFor(
      [
        job('300', 'SCHEDULED', '2026-12-15T06:00:00.000Z', '2026-12-15T21:00:00.000Z'),
        job('100', 'SCHEDULED', '2026-12-15T06:00:00.000Z', '2026-12-15T15:00:00.000Z'),
        job('200', 'IN_PROGRESS', '2026-12-14T06:00:00.000Z'),
        job('400', 'SCHEDULED', '2026-12-16T06:00:00.000Z'),
      ],
      '2026-12-15',
      () => 'a time',
    );
    expect(jobs).toEqual([
      { id: '200', address: '200 Sample St', started: true, at: null },
      { id: '100', address: '100 Sample St', started: false, at: 'a time' },
      { id: '300', address: '300 Sample St', started: false, at: 'a time' },
    ]);
  });
});
