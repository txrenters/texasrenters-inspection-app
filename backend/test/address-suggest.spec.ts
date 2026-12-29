import { AddressSuggestionsClient } from '../src/admin/address-suggestions.client';

/**
 * The list under the Address box of "New address or client" (the office,
 * 2026-12-18): asked of OpenStreetMap's Photon while typing. Free, and it is
 * the path October's Mapbox bill came down -- so the same words are answered
 * from memory, and a day has a ceiling. Invented.
 */

const HOUSE = { housenumber: '1111', street: 'North Sample Road', city: 'Katy', state: 'Texas', postcode: '77449', countrycode: 'US' };
const photon = (...places: Record<string, unknown>[]) => ({ ok: true, json: async () => ({ features: places.map((properties) => ({ properties })) }) });

describe('address suggestions', () => {
  const realFetch = global.fetch;
  const realCeiling = process.env.ADDRESS_SUGGEST_DAILY_LOOKUPS;
  let asked: URL[];
  const answer = (reply: unknown) => {
    global.fetch = jest.fn(async (url: unknown) => {
      asked.push(new URL(String(url)));
      if (reply instanceof Error) throw reply;
      return reply;
    }) as unknown as typeof fetch;
  };

  beforeEach(() => {
    asked = [];
    delete process.env.ADDRESS_SUGGEST_DAILY_LOOKUPS;
  });
  afterEach(() => {
    global.fetch = realFetch;
    if (realCeiling === undefined) delete process.env.ADDRESS_SUGGEST_DAILY_LOOKUPS;
    else process.env.ADDRESS_SUGGEST_DAILY_LOOKUPS = realCeiling;
  });

  it('asks Photon for houses near Houston, sending the typed words and nothing else', async () => {
    answer(photon(HOUSE));
    await expect(new AddressSuggestionsClient().suggest('  1111 N  Sample ')).resolves.toEqual([
      { name: null, kind: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.host).toBe('photon.komoot.io');
    expect(Object.fromEntries(asked[0]!.searchParams)).toEqual({
      q: '1111 n sample',
      limit: '12',
      lang: 'en',
      layer: 'house',
      lat: '29.76',
      lon: '-95.37',
      bbox: '-106.65,25.84,-93.51,36.5',
    });
    const sent = (global.fetch as jest.Mock).mock.calls[0]![1] as { headers: Record<string, string> };
    expect(Object.keys(sent.headers)).toEqual(['accept']);
  });

  it('asks nothing for a house number alone or a couple of letters', async () => {
    answer(photon(HOUSE));
    const client = new AddressSuggestionsClient();
    await expect(client.suggest('1111')).resolves.toEqual([]);
    await expect(client.suggest('sa')).resolves.toEqual([]);
    await expect(client.suggest('')).resolves.toEqual([]);
    expect(asked).toEqual([]);
  });

  it('answers the same words from memory for ten minutes, however they are spaced or cased, then asks again', async () => {
    answer(photon(HOUSE));
    let now = 1_000_000;
    const client = new AddressSuggestionsClient(() => now);
    await client.suggest('1111 N Sample');
    await client.suggest('1111  n sample ');
    now += 9 * 60_000;
    await expect(client.suggest('1111 N SAMPLE')).resolves.toHaveLength(1);
    expect(asked).toHaveLength(1);
    now += 2 * 60_000;
    await client.suggest('1111 N Sample');
    expect(asked).toHaveLength(2);
  });

  it('is empty when Photon is down or refuses, and does not remember that', async () => {
    const client = new AddressSuggestionsClient();
    answer(new Error('down'));
    await expect(client.suggest('1111 N Sample')).resolves.toEqual([]);
    answer({ ok: false, status: 429 });
    await expect(client.suggest('1111 N Sample')).resolves.toEqual([]);
    answer(photon(HOUSE));
    await expect(client.suggest('1111 N Sample')).resolves.toHaveLength(1);
    // Asked each time: neither failure was kept as an answer.
    expect(asked).toHaveLength(3);
    await client.suggest('1111 N Sample');
    expect(asked).toHaveLength(3);
  });

  it('stops at the day’s ceiling, and still answers from memory past it', async () => {
    process.env.ADDRESS_SUGGEST_DAILY_LOOKUPS = '2';
    answer(photon(HOUSE));
    const client = new AddressSuggestionsClient();
    await client.suggest('Sample One');
    await client.suggest('Sample Two');
    await expect(client.suggest('Sample Three')).resolves.toEqual([]);
    await expect(client.suggest('sample one')).resolves.toHaveLength(1);
    expect(asked).toHaveLength(2);
  });

  // The office, 2026-12-18, with "9086 N Point DR" typed and a credit union, a school and a church under it.
  it('answers a line that begins with a house number only with places at that number', async () => {
    answer(
      photon(
        { ...HOUSE, name: 'Sample Point Credit Union', housenumber: '141', street: 'North Sample Drive', city: 'Lumberton' },
        { ...HOUSE, housenumber: '9086', street: 'North Sample Point Drive', city: 'Beach City', postcode: '77523' },
      ),
    );
    const client = new AddressSuggestionsClient();
    await expect(client.suggest('9086 N Sample Point DR')).resolves.toEqual([
      { name: null, kind: null, street1: '9086 N Sample Point Dr', city: 'Beach City', state: 'TX', postalCode: '77523' },
    ]);
    // A name typed with no number in front still finds the place by its name.
    await expect(client.suggest('Sample Point Credit')).resolves.toHaveLength(2);
  });

  describe('a home OpenStreetMap does not hold', () => {
    const CENSUS = { name: null, kind: null, street1: '9086 N Sample Point Dr', city: 'Beach City', state: 'TX', postalCode: '77523' };
    const other = { ...HOUSE, name: 'Sample Point Credit Union', housenumber: '141' };
    const realWhole = process.env.ADDRESS_SUGGEST_CENSUS_DAILY_LOOKUPS;
    afterEach(() => {
      if (realWhole === undefined) delete process.env.ADDRESS_SUGGEST_CENSUS_DAILY_LOOKUPS;
      else process.env.ADDRESS_SUGGEST_CENSUS_DAILY_LOOKUPS = realWhole;
    });

    it('is read by Census as a whole address once a city or a ZIP looks typed, as it was typed, and remembered', async () => {
      answer(photon(other));
      const whole = jest.fn().mockResolvedValue(CENSUS);
      const client = new AddressSuggestionsClient(undefined, whole);

      // A number and a street alone: Census reads an address by its city or ZIP, and is not asked.
      await expect(client.suggest('9086 N Sample')).resolves.toEqual([]);
      expect(whole).not.toHaveBeenCalled();

      await expect(client.suggest('9086 N Sample Point Dr  Beach City')).resolves.toEqual([CENSUS]);
      expect(whole).toHaveBeenCalledTimes(1);
      // Its capitals kept: the street is saved as the office wrote it.
      expect(whole).toHaveBeenCalledWith('9086 N Sample Point Dr Beach City');
      await expect(client.suggest('9086 n sample point dr beach city')).resolves.toEqual([CENSUS]);
      expect(whole).toHaveBeenCalledTimes(1);
      expect(asked).toHaveLength(2);
    });

    it('is not asked of Census where OpenStreetMap has the house, or where no house number was typed', async () => {
      answer(photon({ ...HOUSE, housenumber: '9086' }));
      const whole = jest.fn().mockResolvedValue(CENSUS);
      const client = new AddressSuggestionsClient(undefined, whole);
      await expect(client.suggest('9086 N Sample Rd Katy')).resolves.toHaveLength(1);
      answer(photon());
      await expect(client.suggest('Sample Supply Store Katy')).resolves.toEqual([]);
      expect(whole).not.toHaveBeenCalled();
    });

    it('is empty and asked again when Census could not be asked, and empty for good when it has no such address', async () => {
      answer(photon(other));
      const whole = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('down')).mockResolvedValue(null);
      const client = new AddressSuggestionsClient(undefined, whole);
      const typed = '9086 N Sample Point Dr Beach City';
      await expect(client.suggest(typed)).resolves.toEqual([]);
      await expect(client.suggest(typed)).resolves.toEqual([]);
      await expect(client.suggest(typed)).resolves.toEqual([]);
      expect(whole).toHaveBeenCalledTimes(3);
      // "No such address" is an answer: it is not asked again.
      await expect(client.suggest(typed)).resolves.toEqual([]);
      expect(whole).toHaveBeenCalledTimes(3);
    });

    it('still asks Census when OpenStreetMap is down, and stops at a ceiling of its own', async () => {
      process.env.ADDRESS_SUGGEST_CENSUS_DAILY_LOOKUPS = '2';
      answer(new Error('down'));
      const whole = jest.fn().mockResolvedValue(CENSUS);
      const client = new AddressSuggestionsClient(undefined, whole);
      await expect(client.suggest('9086 N Sample Point Dr Beach City')).resolves.toEqual([CENSUS]);
      await expect(client.suggest('9087 N Sample Point Dr Beach City')).resolves.toEqual([CENSUS]);
      await expect(client.suggest('9088 N Sample Point Dr Beach City')).resolves.toEqual([]);
      expect(whole).toHaveBeenCalledTimes(2);
    });
  });

  /**
   * A day far busier than the office has: 400 addresses, each typed with a
   * pause after every character from the third on (some 25 lookups an
   * address), and every one of them typed twice in the same ten minutes. The
   * second typing costs nothing, and the day never passes its ceiling.
   */
  it('a runaway day of typing asks no more than the ceiling, and a repeat costs nothing', async () => {
    answer(photon(HOUSE));
    const client = new AddressSuggestionsClient(() => 5_000_000);
    const typeOut = async (address: string) => {
      for (let length = 3; length <= address.length; length += 1) await client.suggest(address.slice(0, length));
    };
    await typeOut('100 Sample Store Rd, Katy TX');
    const once = asked.length;
    expect(once).toBeLessThanOrEqual(26);
    await typeOut('100 Sample Store Rd, Katy TX');
    expect(asked).toHaveLength(once);

    for (let house = 101; house < 500; house += 1) {
      await typeOut(`${house} Sample Store Rd, Katy TX`);
      await typeOut(`${house} Sample Store Rd, Katy TX`);
    }
    expect(asked).toHaveLength(2_000);
  });
});
