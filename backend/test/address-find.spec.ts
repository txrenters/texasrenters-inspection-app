import { PropertyGeocodingService } from '../src/admin/property-geocoding.service';
import type { PrismaService } from '../src/common/prisma.service';

/**
 * "Find" on the New client form (the office, 2026-12-17, asked for a free
 * way): an address typed on one line, read by the Census geocoder. Never
 * Google, once a press, capped a day, and nothing is written. Invented.
 */

const census = (matches: unknown[]) => ({ ok: true, json: async () => ({ result: { addressMatches: matches } }) });
const MATCH = { matchedAddress: '1111 SAMPLE RD, KATY, TX, 77449', coordinates: { x: -95.7, y: 29.8 } };

describe('Find', () => {
  const realFetch = global.fetch;
  const realKey = process.env.GOOGLE_SERVER_API_KEY;
  const realCeiling = process.env.ADDRESS_FIND_DAILY_LOOKUPS;
  let asked: string[];
  const answer = (reply: unknown) => {
    global.fetch = jest.fn(async (url: unknown) => {
      asked.push(String(url));
      if (reply instanceof Error) throw reply;
      return reply;
    }) as unknown as typeof fetch;
  };
  // A Google key is set, as on the server: Find must still not use it.
  const service = () => {
    process.env.GOOGLE_SERVER_API_KEY = 'a-key';
    return new PropertyGeocodingService({} as PrismaService);
  };

  beforeEach(() => {
    asked = [];
  });
  afterEach(() => {
    global.fetch = realFetch;
    process.env.GOOGLE_SERVER_API_KEY = realKey;
    if (realCeiling === undefined) delete process.env.ADDRESS_FIND_DAILY_LOOKUPS;
    else process.env.ADDRESS_FIND_DAILY_LOOKUPS = realCeiling;
  });

  it('asks Census alone, once, and reads the answer into street, city, state and ZIP', async () => {
    answer(census([MATCH]));
    await expect(service().findAddress('  1111 N Sample Rd   katy ')).resolves.toEqual({
      street1: '1111 N Sample Rd',
      city: 'Katy',
      state: 'TX',
      postalCode: '77449',
      matched: '1111 SAMPLE RD, KATY, TX, 77449',
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('geocoding.geo.census.gov');
    expect(asked[0]).not.toContain('google');
  });

  it('is null where nothing matched, and asks nothing for a few characters', async () => {
    answer(census([]));
    await expect(service().findAddress('1 Nowhere At All')).resolves.toBeNull();
    await expect(service().findAddress('11')).resolves.toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('is "could not ask" when Census is down or the day’s allowance is spent, which is not "no such address"', async () => {
    answer(new Error('down'));
    await expect(service().findAddress('1111 N Sample Rd katy')).resolves.toBeUndefined();

    process.env.ADDRESS_FIND_DAILY_LOOKUPS = '1';
    answer(census([MATCH]));
    const capped = service();
    await expect(capped.findAddress('1111 N Sample Rd katy')).resolves.toMatchObject({ city: 'Katy' });
    await expect(capped.findAddress('1111 N Sample Rd katy')).resolves.toBeUndefined();
    // The second was not sent.
    expect(asked).toHaveLength(2);
  });
});
