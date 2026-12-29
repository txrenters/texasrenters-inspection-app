import { deflateRawSync } from 'node:zlib';

import { StreetDataService, rangeRow, rangesOfCounty, texasZipCities } from '../src/street-data/street-data.service';
import { startsWith, streetBaseKey, typedAddress } from '../src/street-data/street-names';
import { dbfTable, shpLineEnds, unzipByEnding, zipEntries } from '../src/street-data/tiger-files';

/**
 * This app's own list of streets, for the Address box of "New address or
 * client" (the office, 2026-12-29: "it is like we are creating a client for
 * that address (which is from database)"). The files here are made by hand in
 * the Census's formats; the addresses are a store's, public. The database is a
 * stub.
 */

/** A ZIP of the files given, deflated, as the Census packs a county. */
function zipOf(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    entry.write(name, 46);
    locals.push(local, packed);
    central.push(entry);
    offset += local.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const FIELDS: [string, number][] = [['FULLNAME', 100], ['LFROMHN', 12], ['LTOHN', 12], ['RFROMHN', 12], ['RTOHN', 12], ['ZIPL', 5], ['ZIPR', 5], ['PARITYL', 1], ['PARITYR', 1]];
/** A dBASE table of street segments, in the Census's layout for the fields this reads. */
function dbfOf(rows: Record<string, string>[]): Buffer {
  const headerLength = 32 + FIELDS.length * 32 + 1;
  const recordLength = 1 + FIELDS.reduce((sum, [, length]) => sum + length, 0);
  const out = Buffer.alloc(headerLength + rows.length * recordLength, 0x20);
  out.fill(0, 0, headerLength);
  out.writeUInt32LE(rows.length, 4);
  out.writeUInt16LE(headerLength, 8);
  out.writeUInt16LE(recordLength, 10);
  FIELDS.forEach(([name, length], index) => {
    out.write(name, 32 + index * 32, 'latin1');
    out[32 + index * 32 + 11] = 0x43;
    out[32 + index * 32 + 16] = length;
  });
  out[headerLength - 1] = 0x0d;
  rows.forEach((row, index) => {
    let at = headerLength + index * recordLength + 1;
    for (const [name, length] of FIELDS) {
      out.write((row[name] ?? '').padEnd(length), at, 'latin1');
      at += length;
    }
  });
  return out;
}

/** A shapefile of lines, each `[longitude, latitude]` points; `null` is a record that is no line. */
function shpOf(lines: ([number, number][] | null)[]): Buffer {
  const records = lines.map((points, index) => {
    const content = points ? Buffer.alloc(44 + 4 + points.length * 16) : Buffer.alloc(4);
    if (points) {
      content.writeInt32LE(3, 0);
      content.writeInt32LE(1, 36);
      content.writeInt32LE(points.length, 40);
      points.forEach(([x, y], at) => {
        content.writeDoubleLE(x, 48 + at * 16);
        content.writeDoubleLE(y, 56 + at * 16);
      });
    }
    const header = Buffer.alloc(8);
    header.writeInt32BE(index + 1, 0);
    header.writeInt32BE(content.length / 2, 4);
    return Buffer.concat([header, content]);
  });
  const head = Buffer.alloc(100);
  head.writeInt32BE(9994, 0);
  return Buffer.concat([head, ...records]);
}

const GULF = { FULLNAME: 'Gulf Fwy', LFROMHN: '18101', LTOHN: '18399', RFROMHN: '18398', RTOHN: '18100', ZIPL: '77598', ZIPR: '77598', PARITYL: 'O', PARITYR: 'E' };
const county = () =>
  zipOf({
    'tl_2025_48201_addrfeat.dbf': dbfOf([GULF, { FULLNAME: 'N Fry Rd', LFROMHN: '', LTOHN: '', RFROMHN: '100', RTOHN: '198', ZIPL: '', ZIPR: '77449', PARITYL: '', PARITYR: 'E' }, { ...GULF, FULLNAME: 'Gone St' }]),
    'tl_2025_48201_addrfeat.shp': shpOf([[[-95.16, 29.55], [-95.158, 29.553], [-95.15, 29.56]], [[-95.72, 29.8], [-95.72, 29.81]], null]),
    'tl_2025_48201_addrfeat.prj': Buffer.from('x'),
  });

describe('the Census files, read without a library', () => {
  it('finds each file in the ZIP and unpacks it whole', () => {
    const zip = county();
    expect([...zipEntries(zip).keys()]).toEqual(['tl_2025_48201_addrfeat.dbf', 'tl_2025_48201_addrfeat.shp', 'tl_2025_48201_addrfeat.prj']);
    expect(unzipByEnding(zip, '.prj').toString()).toBe('x');
    expect(() => unzipByEnding(zip, '.xml')).toThrow('holds no .xml');
    expect(() => zipEntries(Buffer.from('not a zip at all, whatever it says'))).toThrow('Not a ZIP');
  });

  it('reads the table by field name, and each line by where it starts and ends, longitude first', () => {
    const zip = county();
    const table = dbfTable(unzipByEnding(zip, '.dbf'));
    expect(table.count).toBe(3);
    expect(table.row(0)).toMatchObject({ FULLNAME: 'Gulf Fwy', LFROMHN: '18101', ZIPL: '77598', PARITYR: 'E' });
    expect(shpLineEnds(unzipByEnding(zip, '.shp'))).toEqual([
      { fromLongitude: -95.16, fromLatitude: 29.55, toLongitude: -95.15, toLatitude: 29.56 },
      { fromLongitude: -95.72, fromLatitude: 29.8, toLongitude: -95.72, toLatitude: 29.81 },
      null,
    ]);
  });

  it('is a row a side that has numbers, with the lower number’s place whichever end it is at', () => {
    const rows = rangesOfCounty('48201', county());
    expect(rows.map((row) => [row.name, row.baseKey, row.low, row.high, row.parity, row.zip])).toEqual([
      ['Gulf Fwy', 'gulf fwy', 18101, 18399, 'O', '77598'],
      ['Gulf Fwy', 'gulf fwy', 18100, 18398, 'E', '77598'],
      ['N Fry Rd', 'fry rd', 100, 198, 'E', '77449'],
    ]);
    // The left side counts up along the line; the right side counts down it.
    expect(rows[0]).toMatchObject({ lowLongitude: -95.16, highLongitude: -95.15 });
    expect(rows[1]).toMatchObject({ lowLongitude: -95.15, highLongitude: -95.16 });
  });

  it('leaves out a side with no numbers, lettered numbers, no name or no ZIP', () => {
    const ends = { fromLatitude: 1, fromLongitude: 2, toLatitude: 3, toLongitude: 4 };
    expect(rangeRow('48201', 'Main St', '', '', 'E', '77002', ends)).toBeNull();
    expect(rangeRow('48201', 'Main St', 'A100', 'A198', 'E', '77002', ends)).toBeNull();
    expect(rangeRow('48201', '', '100', '198', 'E', '77002', ends)).toBeNull();
    expect(rangeRow('48201', 'Main St', '100', '198', 'E', '', ends)).toBeNull();
    expect(rangeRow('48201', 'Main St', '100', '198', '', '77002', ends)?.parity).toBe('B');
  });

  it('refuses a county file whose table and lines do not match, so nothing is written from it', () => {
    const zip = zipOf({ 'a.dbf': dbfOf([GULF, GULF]), 'a.shp': shpOf([[[-95, 29], [-95, 30]]]) });
    expect(() => rangesOfCounty('48201', zip)).toThrow('do not match');
  });

  it('reads the Texas ZIP codes’ cities, once each', () => {
    const file = ['US\t77598\tWebster\tTexas\tTX\tHarris', 'US\t77598\tWebster Again\tTexas\tTX\tHarris', 'US\t70112\tNew Orleans\tLouisiana\tLA\tOrleans', 'junk'].join('\n');
    expect(texasZipCities(file)).toEqual([{ zip: '77598', city: 'Webster', state: 'TX' }]);
  });
});

describe('a street as it is found by', () => {
  it('is the same street however its direction and ending are written', () => {
    for (const typed of ['North Fry Road', 'N Fry Rd', 'n. fry rd', 'Fry Rd']) expect(streetBaseKey(typed)).toBe('fry rd');
    expect(streetBaseKey('Gulf Freeway')).toBe('gulf fwy');
    // A street called North keeps its name.
    expect(streetBaseKey('North')).toBe('n');
  });

  it('reads a typed line as a house number, the words after it, and a ZIP where one ends it', () => {
    expect(typedAddress('18251 Gulf Freeway Webster TX 77598')).toEqual({ number: 18251, words: ['gulf', 'fwy', 'webster'], zip: '77598' });
    expect(typedAddress('1111 n fry')).toEqual({ number: 1111, words: ['fry'], zip: null });
    expect(typedAddress('home depot webster')).toBeNull();
    expect(typedAddress('0 main')).toBeNull();
  });

  it('makes what was typed plain in a LIKE pattern', () => {
    expect(startsWith('50%_off')).toBe('50\\%\\_off%');
  });
});

describe('the list under the Address box, from this app’s own streets', () => {
  type Row = Record<string, unknown>;
  function harness(answers: Row[][]) {
    const queries: unknown[][] = [];
    const prisma = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        queries.push([strings.join('?'), ...values]);
        return answers.shift() ?? [];
      }),
      zipCity: { findMany: jest.fn(async () => [{ zip: '77598', city: 'Webster' }]), count: jest.fn(async () => 1) },
      streetDataLoad: { findMany: jest.fn(async () => []) },
    };
    return { service: new StreetDataService(prisma as never), prisma, queries };
  }

  it('offers the street the number is on, with its city and ZIP, trying the longest run of words first', async () => {
    const { service, prisma } = harness([[], [{ name: 'Gulf Fwy', zip: '77598' }]]);
    expect(await service.suggest('18251 Gulf Freeway Webster')).toEqual({
      suggestions: [{ name: null, street1: '18251 Gulf Fwy', city: 'Webster', state: 'TX', postalCode: '77598', kind: null }],
      hint: null,
    });
    // "gulf fwy webster" first, then "gulf fwy": two reads, and no third.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('names our own office, and says it is one', async () => {
    const { service } = harness([[{ name: 'Katy Fwy', zip: '77007' }]]);
    const { suggestions } = await service.suggest('5225 katy fwy');
    expect(suggestions).toEqual([expect.objectContaining({ name: 'TexasRenters office', street1: '5225 Katy Fwy', kind: 'OFFICE' })]);
  });

  it('answers the same words again from memory, with no read', async () => {
    const { service, prisma } = harness([[{ name: 'Gulf Fwy', zip: '77598' }]]);
    await service.suggest('18251 gulf fwy');
    await service.suggest('  18251   GULF fwy ');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('says which numbers are nearest when the street is known and the number is on none of it', async () => {
    // Two words typed: two reads for the number, then the nearest blocks of the longest run that has any.
    const { service } = harness([[], [], [], [{ name: 'Gulf Fwy', zip: '77598', low: 18101, high: 18399 }]]);
    const answer = await service.suggest('18521 gulf fwy');
    expect(answer.suggestions).toEqual([]);
    expect(answer.hint).toBe('No 18521 on that street in our street list. Nearest numbers: Gulf Fwy 18101–18399 in Webster 77598. Check the number.');
  });

  it('has nothing to say of a line with no house number, or a street it does not hold, and reads nothing for the first', async () => {
    const none = harness([]);
    expect(await none.service.suggest('home depot webster')).toEqual({ suggestions: [], hint: null });
    expect(none.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(await harness([[], []]).service.suggest('12 zzzz')).toEqual({ suggestions: [], hint: null });
  });

  it('is empty, and never an error, when the database does not answer', async () => {
    const { service, prisma } = harness([]);
    prisma.$queryRaw.mockRejectedValue(new Error('down'));
    expect(await service.suggest('18251 gulf fwy')).toEqual({ suggestions: [], hint: null });
    expect(await service.placeOfLine('18251 Gulf Freeway, Webster, TX 77598')).toBeNull();
  });

  it('places an address by how far its number is along its block', async () => {
    const { service, queries } = harness([[{ low: 18101, high: 18301, lowLatitude: 29.55, lowLongitude: -95.16, highLatitude: 29.56, highLongitude: -95.15 }]]);
    const place = await service.placeOfLine('18201 Gulf Freeway, Webster, TX 77598');
    expect(place?.latitude).toBeCloseTo(29.555, 6);
    expect(place?.longitude).toBeCloseTo(-95.155, 6);
    // By the street's whole name, the number, its side of the street, and the ZIP.
    expect(queries[0]!.slice(1, 5)).toEqual(['gulf fwy', 18201, 18201, 'O']);
    expect(JSON.stringify(queries[0]![5])).toContain('77598');
  });

  it('loads nothing while every county is read and recent: no download, no write', async () => {
    const { service, prisma } = harness([]);
    const recent = ['48201', '48157', '48339', '48039', '48167'].map((countyFips) => ({ countyFips, loadedAt: new Date() }));
    prisma.streetDataLoad.findMany.mockResolvedValue(recent as never);
    const fetched = jest.spyOn(globalThis, 'fetch');
    expect(await service.loadNext()).toEqual({ county: null, rows: 0 });
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });
});
