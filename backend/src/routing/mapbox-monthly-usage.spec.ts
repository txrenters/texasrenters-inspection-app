import { Logger } from '@nestjs/common';
import { MAPBOX_METRICS, type MapboxMetric } from '@texasrenters/shared';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import type { PrismaService } from '../common/prisma.service';
import { MapboxDirectionsClient } from './mapbox-directions.client';
import { MapboxMonthlyUsage, MONTHLY_CEILINGS } from './mapbox-monthly-usage';
import { SpendMapboxDto } from './mapbox-usage.controller';

/**
 * The month's cap on Mapbox (the office, 2026-12-18: "add monthly cap on the
 * mapbox so we will not go beyond 20$").
 *
 * The table is stood in for by what its one statement does: add when it fits
 * and answer the row, or answer nothing. The values are read in the order the
 * statement names them -- month, metric, amount, amount, ceiling, ceiling.
 */
function table() {
  const rows = new Map<string, number>();
  const $queryRaw = jest.fn(async (_sql: TemplateStringsArray, ...values: unknown[]) => {
    const [month, metric, amount, , ceiling] = values as [string, string, number, number, number];
    const used = (rows.get(`${month} ${metric}`) ?? 0) + amount;
    if (used > ceiling) return [];
    rows.set(`${month} ${metric}`, used);
    return [{ used }];
  });
  return { rows, $queryRaw, prisma: { $queryRaw } as unknown as PrismaService };
}

const saved = { ...process.env };
let warn: jest.SpyInstance;
let error: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2027-01-15T12:00:00Z') });
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  process.env = { ...saved };
});

describe('the month’s Mapbox cap', () => {
  /** Mapbox's prices, read on 2026-12-18: what is free each month, then dollars per 1,000. */
  const PRICES: Record<MapboxMetric, { free: number; perThousand: number }> = {
    matrix: { free: 100_000, perThousand: 2 },
    directions: { free: 100_000, perThousand: 2 },
    'map-loads': { free: 50_000, perThousand: 5 },
  };

  it('bills nothing in a month that reaches every ceiling, and leaves the $20 untouched', () => {
    const bill = MAPBOX_METRICS.reduce((sum, metric) => {
      const past = Math.max(0, MONTHLY_CEILINGS[metric] - PRICES[metric].free);
      return sum + (past / 1_000) * PRICES[metric].perThousand;
    }, 0);
    expect(bill).toBe(0);
  });

  /**
   * October's $764 day, asked for again and spread over a month of releases:
   * 400,000 elements, each day a new process whose daily ceiling starts at
   * nothing. Only the count in the table is carried from one to the next.
   */
  it('stops a runaway at the ceiling, whatever the daily allowance and however often it restarts', async () => {
    process.env.MAPBOX_TOKEN = 'pk.test';
    const realFetch = global.fetch;
    let billed = 0;
    global.fetch = jest.fn(async (url: string) => {
      const count = (url.split('/driving/')[1] ?? '').split('?')[0]!.split(';').length;
      billed += count * count;
      return { ok: true, json: async () => ({ code: 'Ok', durations: [[0]] }) };
    }) as unknown as typeof fetch;
    const { prisma } = table();
    const points = Array.from({ length: 10 }, (_, index) => ({
      latitude: 29.8,
      longitude: -95.4 + index / 1000,
    }));

    try {
      for (let day = 1; day <= 20; day += 1) {
        jest.setSystemTime(new Date(Date.UTC(2027, 0, day, 12)));
        const client = new MapboxDirectionsClient(new MapboxMonthlyUsage(prisma));
        for (let asked = 0; asked < 200; asked += 1) await client.matrix(points);
      }
    } finally {
      global.fetch = realFetch;
    }
    // 20 days of 200 matrices of 100 elements; the month stops at its ceiling.
    expect(billed).toBe(MONTHLY_CEILINGS.matrix);
  });

  it('keeps each metric on its own count, and starts again with the next UTC month', async () => {
    process.env.MAPBOX_MONTHLY_MATRIX_ELEMENTS = '100';
    const { prisma, rows } = table();
    const usage = new MapboxMonthlyUsage(prisma);

    expect(await usage.spend('matrix', 100)).toBe(true);
    expect(await usage.spend('matrix', 1)).toBe(false);
    expect(await usage.spend('directions', 1)).toBe(true);
    expect([usage.paused('matrix'), usage.paused('directions')]).toEqual([true, false]);

    // Still January in Texas, already February where Mapbox counts.
    jest.setSystemTime(new Date('2027-02-01T00:30:00Z'));
    expect(usage.paused('matrix')).toBe(false);
    expect(await usage.spend('matrix', 100)).toBe(true);
    expect([...rows]).toEqual([
      ['2027-01 matrix', 100],
      ['2027-01 directions', 1],
      ['2027-02 matrix', 100],
    ]);
  });

  it('says a month is spent once, not once a call', async () => {
    process.env.MAPBOX_MONTHLY_MAP_LOADS = '0';
    const usage = new MapboxMonthlyUsage(table().prisma);
    await usage.spend('map-loads', 1);
    await usage.spend('map-loads', 1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({
      event: 'monthly_allowance_reached',
      allowance: 'mapbox-map-loads',
      month: '2027-01',
      ceiling: 0,
    });
  });

  /** An uncounted call is what this exists to stop, but an outage is not the month's end. */
  it('turns a call away when it cannot be counted, without calling the month spent', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('no database')),
    } as unknown as PrismaService;
    const usage = new MapboxMonthlyUsage(prisma);
    expect(await usage.spend('matrix', 4)).toBe(false);
    expect(usage.paused('matrix')).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'mapbox_monthly_usage_unavailable' }),
    );
  });
});

describe('what the console may take at once', () => {
  const problems = (body: object) =>
    validateSync(plainToInstance(SpendMapboxDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).map((each) => each.property);

  it('is a known metric and at most one full matrix', () => {
    expect(problems({ metric: 'matrix', amount: 625 })).toEqual([]);
    expect(problems({ metric: 'map-loads', amount: 1 })).toEqual([]);
    expect(problems({ metric: 'geocoding', amount: 1 })).toEqual(['metric']);
    // Nor may a browser give back what it took, or empty the month in one request.
    for (const amount of [0, -100, 1.5, 626, '5'])
      expect(problems({ metric: 'matrix', amount })).toEqual(['amount']);
  });
});
