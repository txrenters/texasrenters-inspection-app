import { ValidationPipe } from '@nestjs/common';
import { MACHINE_FORBIDDEN_PERMISSIONS, UserRole, pieceCode, piecesOut, readLabel } from '@texasrenters/shared';

import { InventoryController, MintStockPiecesDto } from '../src/admin/inventory.controller';
import { StockPiecesService } from '../src/admin/stock-pieces.service';
import { ANY_PERMISSIONS_METADATA_KEY, type AuthenticatedUser } from '../src/common/auth';

/**
 * Numbered stickers (the office, 2026-12-15: "each of those filter has it's
 * unique identification"). Every id, name and code here is invented. Taking a
 * sticker out and bringing it back is covered by stock-slips.spec.ts; here,
 * how printing numbers them and how a scanned label is read.
 */

const ORG = 'a0000000-0000-4000-8000-000000000001';
const id = (n: number) => `a0000000-0000-4000-8000-${String(1000 + n).padStart(12, '0')}`;
const FILTER = id(1);
const BATTERY = id(2);
const OLD_PART = id(3);
const keeper = { id: id(801), authUserId: 'auth-1', organizationId: ORG, displayName: 'Sample Stock Keeper', roles: [UserRole.INSPECTION_SUPERVISOR], permissions: ['inventory:manage'], mustChangePassword: false, principalType: 'USER' } as AuthenticatedUser;

function database(highest: number | null = 40) {
  const items = [
    { id: FILTER, organizationId: ORG, code: 'FLT-0003', codeKey: 'flt-0003', active: true, deletedAt: null },
    { id: BATTERY, organizationId: ORG, code: 'PRT-0001', codeKey: 'prt-0001', active: true, deletedAt: null },
    { id: OLD_PART, organizationId: ORG, code: 'PRT-0002', codeKey: 'prt-0002', active: false, deletedAt: null },
  ];
  const pieces: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];
  const locks: string[] = [];
  const db = {
    $queryRaw: jest.fn(async (_: unknown, key: string) => locks.push(key)),
    stockItem: { findMany: jest.fn(async ({ where }: { where: { codeKey: { in: string[] } } }) => items.filter((item) => where.codeKey.in.includes(item.codeKey) && item.active)) },
    stockPiece: {
      aggregate: jest.fn(async () => ({ _max: { number: pieces.length ? Math.max(...pieces.map((one) => one.number as number)) : highest } })),
      createMany: jest.fn(async ({ data }: { data: Record<string, unknown>[] }) => pieces.push(...data)),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => audits.push(data)) },
  };
  const client: unknown = Object.assign(db, { $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> => work(client)) });
  return { pieces, audits, locks, service: new StockPiecesService(client as never) };
}

describe('printing numbered stickers', () => {
  it('numbers each one on from the office\'s highest, across items, under the office\'s lock', async () => {
    const { service, pieces, audits, locks } = database(40);
    // Asked for by code, in any case: a receipt's lines name only the code.
    const minted = await service.mint(keeper, { lines: [{ code: 'flt-0003', count: 2 }, { code: 'PRT-0001', count: 1 }] });
    expect(minted.pieces).toEqual([
      { code: 'FLT-0003', number: 41, label: 'FLT-0003.0041' },
      { code: 'FLT-0003', number: 42, label: 'FLT-0003.0042' },
      { code: 'PRT-0001', number: 43, label: 'PRT-0001.0043' },
    ]);
    expect(pieces[0]).toMatchObject({ itemId: FILTER });
    expect(pieces[2]).toMatchObject({ itemId: BATTERY });
    expect(pieces).toHaveLength(3);
    expect(pieces[0]).toMatchObject({ organizationId: ORG, createdByName: 'Sample Stock Keeper' });
    expect(locks).toEqual([`stock-pieces:${ORG}`]);
    expect(audits[0]).toMatchObject({ action: 'STOCK_PIECES_PRINTED', metadata: { from: 41, to: 43 } });
    // The next print runs on; nothing is reused.
    expect((await service.mint(keeper, { lines: [{ code: 'FLT-0003', count: 1 }] })).pieces[0]!.number).toBe(44);
  });

  it('starts at 1 for an office that never printed one', async () => {
    const { service } = database(null);
    expect((await service.mint(keeper, { lines: [{ code: 'FLT-0003', count: 1 }] })).pieces[0]).toMatchObject({ number: 1, label: 'FLT-0003.0001' });
  });

  it('refuses none, more than one print, an item twice, and one switched off', async () => {
    const { service, pieces } = database();
    await expect(service.mint(keeper, { lines: [{ code: 'FLT-0003', count: 0 }] })).rejects.toMatchObject({ code: 'STOCK_PIECES_NONE' });
    await expect(service.mint(keeper, { lines: [{ code: 'FLT-0003', count: 400 }, { code: 'PRT-0001', count: 201 }] })).rejects.toMatchObject({ code: 'STOCK_PIECES_TOO_MANY' });
    await expect(service.mint(keeper, { lines: [{ code: 'FLT-0003', count: 1 }, { code: 'flt-0003', count: 1 }] })).rejects.toMatchObject({ code: 'STOCK_PIECES_ITEM_TWICE' });
    await expect(service.mint(keeper, { lines: [{ code: 'PRT-0002', count: 1 }] })).rejects.toMatchObject({ code: 'STOCK_ITEM_NOT_FOUND', message: 'PRT-0002 is not an item in use. Labels are printed for items switched on.' });
    expect(pieces).toHaveLength(0);
  });

  it('is for whoever keeps the stock or receives a delivery, which no API key may hold', () => {
    const allowed = Reflect.getMetadata(ANY_PERMISSIONS_METADATA_KEY, InventoryController.prototype.mintPieces) as string[];
    expect(allowed).toEqual(['inventory:manage', 'purchasing:receive']);
    expect(MACHINE_FORBIDDEN_PERMISSIONS).toContain('inventory:manage');
  });

  it('takes how many of each item, and nothing else', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const check = (value: unknown) => pipe.transform(value, { type: 'body', metatype: MintStockPiecesDto });
    await expect(check({ lines: [{ code: 'FLT-0003', count: 2 }] })).resolves.toMatchObject({ lines: [{ code: 'FLT-0003', count: 2 }] });
    for (const bad of [{ lines: [] }, { lines: [{ code: 'FLT-0003', count: 0 }] }, { lines: [{ code: 'FLT-0003', count: 601 }] }, { lines: [{ code: '', count: 1 }] }, { lines: [{ code: 'FLT-0003', count: 1, number: 5 }] }])
      await expect(check(bad)).rejects.toBeDefined();
  });
});

describe('reading a scanned label', () => {
  it('tells a numbered sticker from an item\'s own label, and never mixes the two', () => {
    expect(pieceCode('FLT-0003', 42)).toBe('FLT-0003.0042');
    expect(pieceCode('FLT-0003', 123456)).toBe('FLT-0003.123456');
    expect(readLabel(' flt-0003.0042 ')).toEqual({ code: 'FLT-0003', piece: 42 });
    expect(readLabel('FLT-0003')).toEqual({ code: 'FLT-0003', piece: null });
    // An item code may end in digits after a dash: that is never a piece number.
    expect(readLabel('FLT-0003-0042')).toEqual({ code: 'FLT-0003-0042', piece: null });
    expect(readLabel('FLT-0003.0000')).toEqual({ code: 'FLT-0003.0000', piece: null });
    expect(readLabel('https://example.com/a.1')).toMatchObject({ piece: null });
  });

  it('knows which stickers are still out for a job, from the slips that stand', () => {
    const slips = [
      { kind: 'WITHDRAWAL' as const, reversed: false, placeId: 'truck-1', lines: [{ pieces: [41, 42] }] },
      { kind: 'RETURN' as const, reversed: false, placeId: 'truck-1', lines: [{ pieces: [41] }] },
      { kind: 'WITHDRAWAL' as const, reversed: true, placeId: 'truck-1', lines: [{ pieces: [43] }] },
      { kind: 'WITHDRAWAL' as const, reversed: false, placeId: 'truck-2', lines: [{ pieces: [44] }, {}] },
    ];
    expect([...piecesOut(slips)].sort()).toEqual([42, 44]);
    expect([...piecesOut(slips, 'truck-1')]).toEqual([42]);
  });
});
