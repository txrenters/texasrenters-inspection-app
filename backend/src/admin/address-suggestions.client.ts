import { Logger } from '@nestjs/common';
import { addressSuggestions, worthSuggesting, type AddressSuggestion } from '@texasrenters/shared';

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

export class AddressSuggestionsClient {
  private readonly logger = new Logger(AddressSuggestionsClient.name);
  private readonly today = new DailyAllowance('address-suggest', ceilingFrom('ADDRESS_SUGGEST_DAILY_LOOKUPS', DAILY_LOOKUPS));
  private readonly remembered = new Map<string, { at: number; suggestions: AddressSuggestion[] }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Never throws. Empty is "nothing to suggest", whatever the reason: the form does not depend on it. */
  async suggest(typed: string): Promise<AddressSuggestion[]> {
    const line = typed.replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase();
    if (!worthSuggesting(line)) return [];

    const held = this.remembered.get(line);
    if (held && this.now() - held.at < REMEMBERED_MS) return held.suggestions;
    if (!spendFrom(1, [this.today], this.logger)) return [];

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
        return [];
      }
      const suggestions = addressSuggestions(await response.json());
      this.remember(line, suggestions);
      return suggestions;
    } catch (error) {
      // Not remembered: an outage says nothing about the address.
      this.logger.warn({ event: 'address_suggest_request_failed', message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }

  private remember(line: string, suggestions: AddressSuggestion[]) {
    // The oldest goes first: a Map keeps the order things were put in.
    if (this.remembered.size >= REMEMBERED_AT_MOST) this.remembered.delete(this.remembered.keys().next().value as string);
    this.remembered.delete(line);
    this.remembered.set(line, { at: this.now(), suggestions });
  }
}
