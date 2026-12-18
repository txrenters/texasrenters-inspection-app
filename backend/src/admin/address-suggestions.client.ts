import { Logger } from '@nestjs/common';
import { addressSuggestions, typedHouseNumber, worthSuggesting, type AddressSuggestion } from '@texasrenters/shared';

import { ceilingFrom, DailyAllowance, spendFrom } from '../common/daily-allowance';

/**
 * The list under the Address box of "New address or client" (the office,
 * 2026-12-18, with "1111" typed: "can you add suggestion in buttom").
 *
 * Photon, which answers from OpenStreetMap as it is typed. Not Census, which
 * reads only a whole address. Not Mapbox, which draws the map: what it
 * suggests is "for temporary use only", and the address picked here is saved;
 * keeping it lawfully is Mapbox's permanent lookup, $5 a block of 1,000 with
 * no free allowance. OpenStreetMap's answers may be kept (ODbL), as the
 * timesheet's stop names already are. The office chose the free one.
 *
 * Only what is typed in that box is sent -- no client, no user, and nothing
 * that says whose application asks.
 *
 * **Free, and still capped.** This is asked while typing, the path October's
 * Mapbox bill came down, and Photon's public service is shared: extensive use
 * is throttled or blocked. So the window waits for a pause before asking, the
 * same words are answered from memory for ten minutes, and a day has a
 * ceiling (`ADDRESS_SUGGEST_DAILY_LOOKUPS`). Past it, or with Photon down,
 * there are no suggestions and the form is typed as it was before.
 */

const ENDPOINT = 'https://photon.komoot.io/api/';
const REQUEST_TIMEOUT_MS = 4_000;
/** Lookups a day, across every organization: some forty addresses' typing an hour, all day. */
const DAILY_LOOKUPS = 2_000;
const REMEMBERED_MS = 10 * 60_000;
const REMEMBERED_AT_MOST = 500;
/** More than are shown: places with no house number or outside Texas are dropped after. */
const ASKED_FOR = 12;
/** Downtown Houston, where the work is: nearer places are listed first. */
const NEAR = { lat: '29.76', lon: '-95.37' };
/** Texas, roughly; the state is checked again on each answer. */
const WITHIN = '-106.65,25.84,-93.51,36.5';

/**
 * The Census geocoder's reading of a whole address, as a suggestion: `null`
 * for "no such address", `undefined` for "could not be asked".
 */
export type WholeAddressReader = (typed: string) => Promise<AddressSuggestion | null | undefined>;
/** Census lookups a day made for the list, apart from the ones a press of Find makes. */
const DAILY_WHOLE_ADDRESS_LOOKUPS = 1_000;
/** A house number, a street of at least two words, and something after: a city or a ZIP is what Census reads an address by. */
const WHOLE_ADDRESS_WORDS = 4;

export class AddressSuggestionsClient {
  private readonly logger = new Logger(AddressSuggestionsClient.name);
  private readonly today = new DailyAllowance('address-suggest', ceilingFrom('ADDRESS_SUGGEST_DAILY_LOOKUPS', DAILY_LOOKUPS));
  private readonly wholeToday = new DailyAllowance(
    'address-suggest-census',
    ceilingFrom('ADDRESS_SUGGEST_CENSUS_DAILY_LOOKUPS', DAILY_WHOLE_ADDRESS_LOOKUPS),
  );
  private readonly remembered = new Map<string, { at: number; suggestions: AddressSuggestion[] }>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly whole?: WholeAddressReader,
  ) {}

  /**
   * Never throws. Empty is "nothing to suggest", whatever the reason: the form does not depend on it.
   *
   * A line that begins with a house number is answered only with places at
   * that number (2026-12-18: "9086 N Point DR" brought back a credit union and
   * a school with "Point" in their names). Where OpenStreetMap has none --
   * most plain homes -- and a city or a ZIP looks to have been typed, the free
   * Census geocoder is asked for the address as a whole, once, and its answer
   * is the suggestion. Each has a ceiling of its own; both are free.
   */
  async suggest(typed: string): Promise<AddressSuggestion[]> {
    const asTyped = typed.replace(/\s+/g, ' ').trim().slice(0, 120);
    const line = asTyped.toLowerCase();
    if (!worthSuggesting(line)) return [];

    const held = this.remembered.get(line);
    if (held && this.now() - held.at < REMEMBERED_MS) return held.suggestions;

    const houseNumber = typedHouseNumber(line);
    // Null where OpenStreetMap could not be asked: an outage says nothing about the address, and is not remembered.
    const places = spendFrom(1, [this.today], this.logger) ? await this.fromOpenStreetMap(line, houseNumber) : null;
    if (places?.length) {
      this.remember(line, places);
      return places;
    }

    const wholeAddress =
      this.whole && houseNumber && line.split(' ').length >= WHOLE_ADDRESS_WORDS && spendFrom(1, [this.wholeToday], this.logger)
        ? await this.whole(asTyped).catch(() => undefined)
        : null;
    const suggestions = wholeAddress ? [wholeAddress] : [];
    if (places !== null && wholeAddress !== undefined) this.remember(line, suggestions);
    return suggestions;
  }

  private async fromOpenStreetMap(line: string, houseNumber: string | null): Promise<AddressSuggestion[] | null> {
    const url = new URL(ENDPOINT);
    url.searchParams.set('q', line);
    url.searchParams.set('limit', String(ASKED_FOR));
    url.searchParams.set('lang', 'en');
    url.searchParams.set('layer', 'house');
    url.searchParams.set('lat', NEAR.lat);
    url.searchParams.set('lon', NEAR.lon);
    url.searchParams.set('bbox', WITHIN);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: { accept: 'application/json' } });
      if (!response.ok) {
        this.logger.warn({ event: 'address_suggest_http_error', status: response.status });
        return null;
      }
      return addressSuggestions(await response.json(), houseNumber);
    } catch (error) {
      this.logger.warn({ event: 'address_suggest_request_failed', message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  private remember(line: string, suggestions: AddressSuggestion[]) {
    // The oldest goes first: a Map keeps the order things were put in.
    if (this.remembered.size >= REMEMBERED_AT_MOST) this.remembered.delete(this.remembered.keys().next().value as string);
    this.remembered.delete(line);
    this.remembered.set(line, { at: this.now(), suggestions });
  }
}
