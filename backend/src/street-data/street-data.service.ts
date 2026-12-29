import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OWN_OFFICE_NAME, isOwnOffice, type AddressSuggestion } from '@texasrenters/shared';
import { CronJob } from 'cron';

import { PrismaService } from '../common/prisma.service';
import { withSystemTenant } from '../database/tenant-context';
import { startsWith, streetBaseKey, typedAddress } from './street-names';
import { dbfTable, shpLineEnds, unzipByEnding } from './tiger-files';

/**
 * The streets of the counties the office works in, kept in this app's own
 * database (the office, 2026-12-29: "can you webscrape all streets and
 * location city in houston" -- "it is like we are creating a client for that
 * address (which is from database)").
 *
 * - `suggest`: the list under the Address box of "New address or client", from
 *   our own rows -- a street by the start of its name, where the house number
 *   typed is inside a range on it -- with its city and ZIP. Where the street is
 *   known and the number is on none of it, it says which numbers are.
 * - `placeOfLine`: where an address is, by its place along the street, for a
 *   new address no geocoder could place.
 * - `loadNext`: fills the tables, a county at a time.
 *
 * **Reading is this app's database only.** A suggestion asks no service: a few
 * indexed reads, answered from memory for ten minutes when the same words are
 * typed again.
 *
 * **Loading is the only outside call, and it is free and bounded.** The Census
 * Bureau's TIGER/Line address ranges (public domain), one ZIP a county, 2 to
 * 15 MB; and GeoNames' postal codes (CC BY 4.0) once, for a ZIP's city. Run by
 * a timer, never by a request: at most one county a run, a county again only
 * after LOAD_AGAIN_AFTER_MS, so five counties are five downloads a year. An
 * outage writes nothing and the next run asks again.
 *
 * A range is the numbers a block *could* hold, not a list of the houses on it:
 * a number inside one is offered though no building has it. So this catches a
 * number on no block of the street, and cannot catch one that is merely not
 * built.
 */

const TIGER_VINTAGE = '2025';
const TIGER_URL = (fips: string) => `https://www2.census.gov/geo/tiger/TIGER${TIGER_VINTAGE}/ADDRFEAT/tl_${TIGER_VINTAGE}_${fips}_addrfeat.zip`;
const GEONAMES_URL = 'https://download.geonames.org/export/zip/US.zip';
/** Harris, Fort Bend, Montgomery, Brazoria, Galveston: where the office's properties are. */
const DEFAULT_COUNTIES = ['48201', '48157', '48339', '48039', '48167'];
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MOST_DOWNLOAD_BYTES = 80 * 1024 * 1024;
const LOAD_AGAIN_AFTER_MS = 400 * 24 * 60 * 60_000;
const FIRST_RUN_DELAY_MS = 3 * 60_000;
const INSERT_BATCH = 2000;
const REMEMBERED_MS = 10 * 60_000;
const REMEMBERED_AT_MOST = 500;
/** How many words of what was typed are tried as the start of a street's name. */
const MOST_NAME_WORDS = 4;
const MOST_SUGGESTIONS = 5;

export interface StreetSuggestions {
  suggestions: AddressSuggestion[];
  /** Said when the street is known and the number is on none of it. */
  hint: string | null;
}

interface RangeRow {
  countyFips: string;
  name: string;
  baseKey: string;
  low: number;
  high: number;
  parity: 'E' | 'O' | 'B';
  zip: string;
  lowLatitude: number;
  lowLongitude: number;
  highLatitude: number;
  highLongitude: number;
}

const wholeNumber = (text: string) => (/^\d{1,7}$/.test(text) ? Number(text) : null);
const parityOf = (number: number) => (number % 2 === 0 ? 'E' : 'O');

/**
 * One side of one street segment as a row, or null where it has no numbers
 * this can read (none, or lettered ones). The numbers run from the start of
 * the line to its end, so the lower one's place is whichever end it is at.
 */
export function rangeRow(
  countyFips: string,
  name: string,
  from: string,
  to: string,
  parity: string,
  zip: string,
  ends: { fromLatitude: number; fromLongitude: number; toLatitude: number; toLongitude: number },
): RangeRow | null {
  const first = wholeNumber(from);
  const last = wholeNumber(to);
  if (first === null || last === null || first <= 0 || last <= 0 || !name || !/^\d{5}$/.test(zip)) return null;
  const ascending = first <= last;
  return {
    countyFips,
    name,
    baseKey: streetBaseKey(name),
    low: Math.min(first, last),
    high: Math.max(first, last),
    parity: parity === 'E' || parity === 'O' ? parity : 'B',
    zip,
    lowLatitude: ascending ? ends.fromLatitude : ends.toLatitude,
    lowLongitude: ascending ? ends.fromLongitude : ends.toLongitude,
    highLatitude: ascending ? ends.toLatitude : ends.fromLatitude,
    highLongitude: ascending ? ends.toLongitude : ends.fromLongitude,
  };
}

/** Every side of every segment of a county's TIGER address-range ZIP that has numbers. */
export function rangesOfCounty(countyFips: string, zip: Buffer): RangeRow[] {
  const table = dbfTable(unzipByEnding(zip, '.dbf'));
  const ends = shpLineEnds(unzipByEnding(zip, '.shp'));
  if (ends.length !== table.count) throw new Error('The county file’s table and its lines do not match.');
  const rows: RangeRow[] = [];
  for (let index = 0; index < table.count; index += 1) {
    const line = ends[index];
    if (!line) continue;
    const record = table.row(index);
    const name = record.FULLNAME ?? '';
    for (const side of ['L', 'R'] as const) {
      const row = rangeRow(countyFips, name, record[`${side}FROMHN`] ?? '', record[`${side}TOHN`] ?? '', record[`PARITY${side}`] ?? '', record[`ZIP${side}`] ?? '', line);
      if (row) rows.push(row);
    }
  }
  return rows;
}

/** Texas ZIP codes and the city the post names for each, from GeoNames' tab-separated file. */
export function texasZipCities(file: string): { zip: string; city: string; state: string }[] {
  const seen = new Set<string>();
  const out: { zip: string; city: string; state: string }[] = [];
  for (const line of file.split('\n')) {
    const [country, zip, city, , state] = line.split('\t');
    if (country !== 'US' || state !== 'TX' || !zip || !city || !/^\d{5}$/.test(zip) || seen.has(zip)) continue;
    seen.add(zip);
    out.push({ zip, city: city.trim().slice(0, 120), state: 'TX' });
  }
  return out;
}

@Injectable()
export class StreetDataService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StreetDataService.name);
  private readonly remembered = new Map<string, { at: number; answer: StreetSuggestions }>();
  private job?: CronJob;
  private firstRun?: ReturnType<typeof setTimeout>;
  private loading = false;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (process.env.STREET_DATA_ENABLED === 'false') {
      this.logger.log({ event: 'street_data_loading_disabled' });
      return;
    }
    // Hourly, and one county a run: a first deploy has all five within a few hours, then nothing for a year.
    const expression = process.env.STREET_DATA_CRON ?? '41 * * * *';
    this.job = new CronJob(expression, () => void this.loadNext());
    this.job.start();
    this.firstRun = setTimeout(() => void this.loadNext(), FIRST_RUN_DELAY_MS);
    // Never hold the process open for this.
    this.firstRun.unref?.();
  }

  onModuleDestroy() {
    this.job?.stop();
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  private counties(): string[] {
    const set = (process.env.STREET_DATA_COUNTIES ?? '').split(',').map((fips) => fips.trim()).filter((fips) => /^\d{5}$/.test(fips));
    return set.length ? set.slice(0, 20) : DEFAULT_COUNTIES;
  }

  /**
   * The list for what is typed. Never throws: with no rows loaded, or the
   * database not answering, there is nothing to suggest and the form is typed
   * as before.
   */
  async suggest(typed: string): Promise<StreetSuggestions> {
    const nothing: StreetSuggestions = { suggestions: [], hint: null };
    const line = typed.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);
    const asked = typedAddress(line);
    if (!asked || !asked.words.length || asked.words.join(' ').length < 2) return nothing;
    const held = this.remembered.get(line);
    if (held && Date.now() - held.at < REMEMBERED_MS) return held.answer;
    try {
      const answer = await this.find(asked);
      if (this.remembered.size >= REMEMBERED_AT_MOST) this.remembered.delete(this.remembered.keys().next().value as string);
      this.remembered.set(line, { at: Date.now(), answer });
      return answer;
    } catch (error) {
      this.logger.warn({ event: 'street_suggest_failed', message: error instanceof Error ? error.message : String(error) });
      return nothing;
    }
  }

  private async find(asked: { number: number; words: string[]; zip: string | null }): Promise<StreetSuggestions> {
    const { number, zip } = asked;
    const parity = parityOf(number);
    const inZip = zip ? Prisma.sql`AND "zip" = ${zip}` : Prisma.empty;
    // The longest run of words first: "gulf fwy webster" finds nothing, "gulf fwy" does.
    const prefixes = Array.from({ length: Math.min(asked.words.length, MOST_NAME_WORDS) }, (_, index) =>
      asked.words.slice(0, Math.min(asked.words.length, MOST_NAME_WORDS) - index).join(' '),
    );
    for (const prefix of prefixes) {
      const rows = await this.prisma.$queryRaw<Array<{ name: string; zip: string }>>`
        SELECT "name", "zip"
          FROM "StreetRange"
         WHERE "baseKey" LIKE ${startsWith(prefix)}
           AND "low" <= ${number} AND "high" >= ${number}
           AND ("parity" = 'B' OR "parity" = ${parity})
           ${inZip}
         GROUP BY "name", "zip", "baseKey"
         ORDER BY ("baseKey" = ${prefix}) DESC, "name", "zip"
         LIMIT ${MOST_SUGGESTIONS}
      `;
      if (rows.length) return { suggestions: await this.asSuggestions(number, rows), hint: null };
    }
    // The street, with the number on none of it: say which blocks of it are nearest that number.
    for (const prefix of prefixes) {
      const nearest = await this.prisma.$queryRaw<Array<{ name: string; zip: string; low: number; high: number }>>`
        SELECT "name", "zip", "low", "high"
          FROM "StreetRange"
         WHERE "baseKey" LIKE ${startsWith(prefix)}
           ${inZip}
         GROUP BY "name", "zip", "low", "high"
         ORDER BY LEAST(ABS("low" - ${number}), ABS("high" - ${number})), "name", "zip"
         LIMIT 3
      `;
      if (!nearest.length) continue;
      const cities = await this.citiesOf(nearest.map((row) => row.zip));
      const where = nearest
        .map((row) => `${row.name} ${row.low}–${row.high} in ${[cities.get(row.zip), row.zip].filter(Boolean).join(' ')}`)
        .join('; ');
      return { suggestions: [], hint: `No ${number} on that street in our street list. Nearest numbers: ${where}. Check the number.` };
    }
    return { suggestions: [], hint: null };
  }

  private async asSuggestions(number: number, rows: readonly { name: string; zip: string }[]): Promise<AddressSuggestion[]> {
    const cities = await this.citiesOf(rows.map((row) => row.zip));
    return rows.map((row) => {
      const address = { street1: `${number} ${row.name}`, city: cities.get(row.zip) ?? '', state: 'TX', postalCode: row.zip };
      // A street says nothing of what stands on it, except at our own office.
      const ours = isOwnOffice(address);
      return { name: ours ? OWN_OFFICE_NAME : null, ...address, kind: ours ? 'OFFICE' : null };
    });
  }

  private async citiesOf(zips: readonly string[]): Promise<Map<string, string>> {
    const found = await this.prisma.zipCity.findMany({ where: { zip: { in: [...new Set(zips)] } }, select: { zip: true, city: true } });
    return new Map(found.map((row) => [row.zip, row.city]));
  }

  /**
   * Where "18251 Gulf Freeway, Webster, TX 77598" is, by how far its number is
   * along the block that holds it. Null where no block does, and never throws.
   */
  async placeOfLine(line: string): Promise<{ latitude: number; longitude: number } | null> {
    const [street = '', ...rest] = line.split(',');
    const asked = typedAddress(street);
    if (!asked || !asked.words.length) return null;
    const zip = /\b(\d{5})(?:-\d{4})?\s*$/.exec(rest.join(','))?.[1] ?? asked.zip;
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ low: number; high: number; lowLatitude: Prisma.Decimal; lowLongitude: Prisma.Decimal; highLatitude: Prisma.Decimal; highLongitude: Prisma.Decimal }>
      >`
        SELECT "low", "high", "lowLatitude", "lowLongitude", "highLatitude", "highLongitude"
          FROM "StreetRange"
         WHERE "baseKey" = ${asked.words.join(' ')}
           AND "low" <= ${asked.number} AND "high" >= ${asked.number}
           AND ("parity" = 'B' OR "parity" = ${parityOf(asked.number)})
           ${zip ? Prisma.sql`AND "zip" = ${zip}` : Prisma.empty}
         ORDER BY ("high" - "low")
         LIMIT 1
      `;
      const row = rows[0];
      if (!row) return null;
      const along = row.high > row.low ? (asked.number - row.low) / (row.high - row.low) : 0.5;
      return {
        latitude: Number(row.lowLatitude) + (Number(row.highLatitude) - Number(row.lowLatitude)) * along,
        longitude: Number(row.lowLongitude) + (Number(row.highLongitude) - Number(row.lowLongitude)) * along,
      };
    } catch (error) {
      this.logger.warn({ event: 'street_place_failed', message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /**
   * The timer's run: the ZIP codes' cities if there are none, then the first
   * county not read yet, or read longer ago than LOAD_AGAIN_AFTER_MS. One
   * county a run. Never throws.
   */
  async loadNext(now: Date = new Date()): Promise<{ county: string | null; rows: number }> {
    if (this.loading) return { county: null, rows: 0 };
    this.loading = true;
    try {
      return await withSystemTenant(async () => {
        if ((await this.prisma.zipCity.count()) === 0) await this.loadZipCities();
        const loads = await this.prisma.streetDataLoad.findMany({ select: { countyFips: true, loadedAt: true } });
        const loadedAt = new Map(loads.map((load) => [load.countyFips, load.loadedAt.getTime()]));
        const due = this.counties().find((fips) => now.getTime() - (loadedAt.get(fips) ?? 0) > LOAD_AGAIN_AFTER_MS);
        if (!due) return { county: null, rows: 0 };
        return { county: due, rows: await this.loadCounty(due, now) };
      });
    } catch (error) {
      this.logger.warn({ event: 'street_data_load_failed', message: error instanceof Error ? error.message : String(error) });
      return { county: null, rows: 0 };
    } finally {
      this.loading = false;
    }
  }

  private async download(url: string): Promise<Buffer> {
    const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MOST_DOWNLOAD_BYTES) throw new Error('The download is larger than expected.');
    return bytes;
  }

  private async loadZipCities(): Promise<void> {
    const cities = texasZipCities(unzipByEnding(await this.download(GEONAMES_URL), 'us.txt').toString('utf8'));
    if (!cities.length) throw new Error('The postal code file held no Texas ZIP codes.');
    await this.prisma.zipCity.createMany({ data: cities, skipDuplicates: true });
    this.logger.log({ event: 'zip_cities_loaded', rows: cities.length });
  }

  /**
   * One county, read whole before anything is written. Its old rows go and the
   * new ones come in batches; the county is marked read only at the end, so a
   * run that stops half way is done again by the next.
   */
  private async loadCounty(countyFips: string, now: Date): Promise<number> {
    const rows = rangesOfCounty(countyFips, await this.download(TIGER_URL(countyFips)));
    if (!rows.length) throw new Error(`County ${countyFips} held no address ranges.`);
    await this.prisma.streetDataLoad.deleteMany({ where: { countyFips } });
    await this.prisma.streetRange.deleteMany({ where: { countyFips } });
    for (let at = 0; at < rows.length; at += INSERT_BATCH)
      await this.prisma.streetRange.createMany({ data: rows.slice(at, at + INSERT_BATCH) });
    await this.prisma.streetDataLoad.create({ data: { countyFips, rows: rows.length, vintage: TIGER_VINTAGE, loadedAt: now } });
    this.remembered.clear();
    this.logger.log({ event: 'street_data_loaded', countyFips, rows: rows.length });
    return rows.length;
  }
}
