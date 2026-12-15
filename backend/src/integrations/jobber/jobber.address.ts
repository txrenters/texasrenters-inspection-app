/**
 * Address matching between Jobber and Propertyware.
 *
 * These two systems share no key, so an address string is the only thing they
 * have in common — and an address string is a bad key. Everything here is
 * therefore built to be *conservative*: it either produces exactly one
 * confident answer or it produces none and sends the property to a human. A
 * wrong link does not fail loudly; it sends a technician to the wrong door and
 * files the photos against somebody else's property.
 */

/** Written forms that mean the same street, collapsed to one. Deliberately
 * short: every entry is a chance to make two different streets look alike. */
const STREET_SUFFIXES: Record<string, string> = {
  street: 'st',
  avenue: 'ave',
  boulevard: 'blvd',
  drive: 'dr',
  road: 'rd',
  lane: 'ln',
  court: 'ct',
  circle: 'cir',
  place: 'pl',
  trail: 'trl',
  parkway: 'pkwy',
  highway: 'hwy',
  terrace: 'ter',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northeast: 'ne',
  northwest: 'nw',
  southeast: 'se',
  southwest: 'sw',
};

/**
 * ZIP+4 down to the five digits both systems reliably agree on.
 *
 * Propertyware and Jobber disagree about the +4 often enough that including it
 * turns real matches into misses, and the five-digit prefix is already narrow
 * enough to be doing the work here.
 */
export function normalizePostalCode(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.slice(0, 5);
}

/**
 * Strips what is written in an address line but is not part of the address.
 *
 * Two things, both observed in live data rather than imagined:
 *
 * **Parenthetical notes.** The office marks retired Jobber properties
 * "(Do not use)", so `3046 Storybook Path Way (Do not use)` never matched the
 * `3046 Storybook Path Way` Propertyware holds. A parenthetical never
 * distinguishes two real addresses, so removing it cannot merge two places.
 *
 * **A city/state/ZIP tail.** Many Propertyware rows carry the whole address in
 * line 1 — `1508B Creekside Ln, Nacogdoches, Texas 75964` — while Jobber sends
 * only the street. Cutting at the first comma leaves the street line, because a
 * US street line does not contain one before the city. Eleven Nacogdoches
 * properties were unmatchable for this reason alone.
 */
function streetPart(value: string | null | undefined): string {
  return (value ?? '').replace(/\([^)]*\)/g, ' ').split(',')[0] ?? '';
}

function normalizeWords(value: string): string {
  return value
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => STREET_SUFFIXES[word] ?? word)
    .join(' ')
    .trim();
}

/**
 * The key two addresses must share to be considered the same place.
 *
 * Street line plus five-digit ZIP, lowercased, punctuation removed and common
 * suffixes collapsed. City and state are deliberately excluded: they are
 * redundant given the ZIP and they disagree constantly ("Ft Worth" / "Fort
 * Worth"), so including them would only ever lose matches.
 *
 * Returns an empty string when there is not enough to match on, which callers
 * must treat as "no key" rather than as a key that happens to be empty —
 * otherwise every address-less property would match every other one.
 */
export function normalizeAddressKey(
  addressLine1: string | null | undefined,
  postalCode: string | null | undefined,
): string {
  const postal = normalizePostalCode(postalCode);
  const street = normalizeWords(streetPart(addressLine1));
  if (!street || !postal) return '';
  return `${street}|${postal}`;
}

/**
 * The keys an address could legitimately be filed under, most specific first.
 *
 * Jobber splits a unit onto its own line — `5288 Facsimile Street` +
 * `unit a201` — while Propertyware writes it inline:
 * `5288 Facsimile Street Unit #A201`. Neither is wrong, and neither matches the
 * other unless the two lines are folded together.
 *
 * Both forms are returned because both are real answers. The unit-bearing key
 * identifies one home and is tried first; the street-only key identifies the
 * building, which is the right answer when Propertyware holds the building and
 * models its units separately. Trying them in that order is what keeps a
 * specific match from being lost to a broader one — never the reverse.
 */
export function addressKeyCandidates(
  addressLine1: string | null | undefined,
  addressLine2: string | null | undefined,
  postalCode: string | null | undefined,
): string[] {
  const postal = normalizePostalCode(postalCode);
  const street = normalizeWords(streetPart(addressLine1));
  if (!street || !postal) return [];
  const unit = normalizeWords(streetPart(addressLine2));
  return unit ? [`${street} ${unit}|${postal}`, `${street}|${postal}`] : [`${street}|${postal}`];
}

/**
 * Trailing words that may be dropped when two systems disagree about whether
 * the street type was written at all.
 *
 * Listed explicitly rather than derived from `STREET_SUFFIXES`, and every entry
 * is an abbreviation that is essentially never part of a street's *name*. That
 * restraint is the whole safety property, and the queue supplies the
 * counterexample: `2318 Madeup Ridge Ln`. Had `ridge` been droppable — it is a
 * real USPS street type — then `madeup ridge ln` would lose `ln` while
 * `madeup ridge` lost `ridge`, and the two would stop matching each other. The
 * same argument rules out `way`, `path`, `run`, `creek`, `hollow` and every
 * other type that reads naturally as part of a name.
 *
 * Directionals from `STREET_SUFFIXES` (`n`, `se`, …) are deliberately absent
 * too: they are not types, and a street ending in one is naming a direction,
 * not decorating itself with a droppable word.
 */
const DROPPABLE_STREET_TYPES: ReadonlySet<string> = new Set([
  'st',
  'ave',
  'blvd',
  'dr',
  'rd',
  'ln',
  'ct',
  'cir',
  'pl',
  'trl',
  'pkwy',
  'hwy',
  'ter',
]);

/**
 * The street with a trailing type removed — `2318 madeup ridge ln` → `2318 madeup ridge`.
 *
 * Only the last word, and only when at least a number and a name survive it. A
 * street genuinely called `2455 Park` must not become `2455`, which would be a
 * house number matching every other house number in the ZIP.
 */
function withoutStreetType(street: string): string {
  const words = street.split(' ').filter(Boolean);
  if (words.length < 3) return street;
  return DROPPABLE_STREET_TYPES.has(words.at(-1)!) ? words.slice(0, -1).join(' ') : street;
}

/**
 * The looser key, for addresses that disagree only about the street type.
 *
 * Jobber's property record says `2318 Madeup Ridge`; Propertyware says
 * `2318 Madeup Ridge Ln`. Same house number, same street, same ZIP+4 — one
 * system simply never recorded the type. `STREET_SUFFIXES` cannot bridge that:
 * it collapses `lane` onto `ln`, and neither of those equals nothing at all.
 * Half the properties sitting in the mapping queue were exactly this, and 76
 * active buildings carry no street type, so it is a standing source of them
 * rather than a one-off.
 *
 * Returned for *both* spellings, unchanged street included — that is what lets
 * the side without a type find the side with one. The strict key is what keeps
 * this honest: this tier is consulted only after that one has failed, and only
 * when it names exactly one building.
 *
 * Dropping the type does lose information — `123 Oak St` and `123 Oak Ave`
 * collapse together. The uniqueness requirement is what makes that safe: a ZIP
 * holding both produces two candidates and therefore no match at all, which is
 * the same answer a person would give.
 */
export function looseAddressKey(
  addressLine1: string | null | undefined,
  postalCode: string | null | undefined,
): string {
  const postal = normalizePostalCode(postalCode);
  const street = normalizeWords(streetPart(addressLine1));
  if (!street || !postal) return '';
  return `${withoutStreetType(street)}|${postal}`;
}

/**
 * Whether two street lines name the same house, with no ZIP to go on: a Xero
 * invoice's Reference against the address of a visit already found another way
 * (2026-11-13). Never a search on its own -- without the ZIP one line can be
 * two houses in two towns. Both must start with a house number, so "WO#44511"
 * names nothing; the street type may be missing from one, as `looseAddressKey`
 * allows.
 */
export function sameStreetLine(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizeWords(streetPart(a));
  const right = normalizeWords(streetPart(b));
  if (!/^\d/.test(left) || !/^\d/.test(right)) return false;
  return left === right || withoutStreetType(left) === withoutStreetType(right);
}

export interface AddressCandidate {
  id: string;
  addressLine1: string | null;
  postalCode: string | null;
}

/**
 * Groups candidates by their normalized key.
 *
 * Built once per sync run rather than queried per property: the building set is
 * small enough to hold, and normalizing in the database would mean keeping a
 * second copy of these rules in SQL.
 */
export function buildAddressIndex(candidates: readonly AddressCandidate[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const candidate of candidates) {
    const key = normalizeAddressKey(candidate.addressLine1, candidate.postalCode);
    if (!key) continue;
    const existing = index.get(key);
    if (existing) existing.push(candidate.id);
    else index.set(key, [candidate.id]);
  }
  return index;
}

/**
 * The same buildings, filed under their street-type-less key.
 *
 * A separate map rather than extra entries in the strict one, so the two tiers
 * cannot be confused for each other: a hit here is a weaker claim and is only
 * allowed to decide when the strict index had nothing to say.
 *
 * Collisions are the point of keeping the ids rather than the count. Every
 * building in a ZIP whose address differs only by type lands on one key, and
 * `matchBuilding` refuses anything with more than one candidate.
 */
export function buildLooseAddressIndex(
  candidates: readonly AddressCandidate[],
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const candidate of candidates) {
    const key = looseAddressKey(candidate.addressLine1, candidate.postalCode);
    if (!key) continue;
    const existing = index.get(key);
    if (existing) existing.push(candidate.id);
    else index.set(key, [candidate.id]);
  }
  return index;
}

export type AddressMatch =
  | { outcome: 'MATCHED'; buildingId: string }
  | { outcome: 'NONE' }
  | { outcome: 'AMBIGUOUS'; buildingIds: string[] };

/**
 * Exactly one candidate, or nothing.
 *
 * Two buildings sharing a normalized address is a real situation — a duplex
 * entered twice, a complex whose units carry the street address — and there is
 * no tiebreak available here that would not be a guess.
 */
export function matchBuilding(
  index: Map<string, string[]>,
  keys: string | readonly string[],
): AddressMatch {
  /**
   * The first key that hits anything decides, including when what it hits is
   * ambiguous.
   *
   * Falling past an ambiguous specific key to a broader one would answer a
   * question nobody asked: if two homes share `5288 facsimile st unit a201`,
   * quietly linking the building instead hides a real conflict behind a match
   * that looks clean.
   */
  for (const key of typeof keys === 'string' ? [keys] : keys) {
    if (!key) continue;
    const candidates = index.get(key);
    if (!candidates?.length) continue;
    if (candidates.length > 1) return { outcome: 'AMBIGUOUS', buildingIds: candidates };
    return { outcome: 'MATCHED', buildingId: candidates[0] };
  }
  return { outcome: 'NONE' };
}

/**
 * The strict answer, falling back to the street-type-less one only if there was
 * no strict answer at all.
 *
 * The order is the safety property, and it runs one way only. A strict
 * `AMBIGUOUS` is returned as it stands rather than retried loosely: a looser
 * key can only ever gather *more* candidates, so falling through could not
 * resolve the conflict and would merely hide it behind a broader question.
 *
 * The fallback exists because two systems disagreeing about `Ln` is the single
 * most common reason a real property sits in the mapping queue — and a
 * coordinator resolving it by hand is doing nothing a computer could not, on an
 * address whose house number, street name and ZIP already agree exactly.
 */
export function matchBuildingWithFallback(
  index: Map<string, string[]>,
  looseIndex: Map<string, string[]>,
  keys: string | readonly string[],
  looseKey: string,
): AddressMatch {
  const strict = matchBuilding(index, keys);
  if (strict.outcome !== 'NONE' || !looseKey) return strict;
  return matchBuilding(looseIndex, looseKey);
}

/**
 * A building, with the name the office gave it.
 */
export interface NamedAddressCandidate extends AddressCandidate {
  name: string | null;
}

/**
 * Every tier a Jobber address is tried against, in order, kept together so
 * none can be passed without the others.
 *
 * `strict` decides. `loose` is consulted only when `strict` had nothing at
 * all, and `byName` only when the address had nothing at all; each only when
 * it names exactly one building.
 */
export interface BuildingIndex {
  strict: Map<string, string[]>;
  loose: Map<string, string[]>;
  byName: { strict: Map<string, string[]>; loose: Map<string, string[]> };
}

function houseNumber(line: string | null | undefined): string {
  const first = normalizeWords(streetPart(line)).split(' ')[0] ?? '';
  return /^\d/.test(first) ? first : '';
}

/**
 * A building's name, filed as an address, when the name is one.
 *
 * Propertyware keeps two forms of the same house. The address line is the
 * postal form -- `5150 Faux Bird Ln`, `3307 Pretend Rdg` -- and the name is
 * what the office typed: `5150 Fauxbird Lane`, `3307 Pretend Ridge`. Jobber
 * holds what the office typed too, so the name is often the only form the two
 * share (2026-12-09: a move-in at one such house, and visits at another, sat
 * in the mapping queue with "No active property matches this address" while
 * both were active properties here).
 *
 * Only a name that starts with the house number of the building's own address.
 * A name is free text and may be a label ("Oak duplex"), or carry another
 * house's number by mistake. Requiring the number to agree means the name can
 * only ever bridge how the street is written, never which house it is; the ZIP
 * is the building's own, as for its address.
 */
export function namesAsAddresses(candidates: readonly NamedAddressCandidate[]): AddressCandidate[] {
  return candidates.flatMap((candidate) => {
    const number = houseNumber(candidate.addressLine1);
    if (!number || houseNumber(candidate.name) !== number) return [];
    return [{ id: candidate.id, addressLine1: candidate.name, postalCode: candidate.postalCode }];
  });
}

/** Every tier, built once for a run from the buildings it may link to. */
export function buildBuildingIndex(candidates: readonly NamedAddressCandidate[]): BuildingIndex {
  const named = namesAsAddresses(candidates);
  return {
    strict: buildAddressIndex(candidates),
    loose: buildLooseAddressIndex(candidates),
    byName: { strict: buildAddressIndex(named), loose: buildLooseAddressIndex(named) },
  };
}

/**
 * The building's address first, its name only when the address had no answer
 * at all.
 *
 * The same one-way rule as `matchBuildingWithFallback`: an address that is
 * ambiguous stays ambiguous, because the names can only add candidates, and an
 * address that matches is never overruled by somebody else's name.
 */
export function matchBuildingByAddressOrName(
  index: BuildingIndex,
  keys: string | readonly string[],
  looseKey: string,
): AddressMatch {
  const byAddress = matchBuildingWithFallback(index.strict, index.loose, keys, looseKey);
  if (byAddress.outcome !== 'NONE') return byAddress;
  return matchBuildingWithFallback(index.byName.strict, index.byName.loose, keys, looseKey);
}

/**
 * The Jobber client's name, as the street line with the unit Jobber's own
 * address leaves out (2026-12-16).
 *
 * The office names a Jobber client after the home, unit and all --
 * `11 Mockingbird Boulevard #43` -- and often gives its property the building's
 * street alone, with nothing on line 2. Propertyware holds the unit, so the
 * street alone matches none of its homes, and a finished move-in sat in the
 * mapping queue with no inspection to invoice.
 *
 * Only when Jobber's address names no unit, and only a name that is that same
 * street with words after it: the house number and the street are Jobber's
 * own address, so the name can only say which unit, never which house. The
 * ZIP stays the address's. Null otherwise.
 */
export function clientNameAsAddress(
  addressLine1: string | null | undefined,
  addressLine2: string | null | undefined,
  clientName: string | null | undefined,
): string | null {
  if (normalizeWords(streetPart(addressLine2))) return null;
  const street = normalizeWords(streetPart(addressLine1));
  const name = normalizeWords(streetPart(clientName));
  if (!/^\d/.test(street) || !name.startsWith(`${street} `)) return null;
  return clientName ?? null;
}

/** A Jobber property's address as the console shows it: `206 Winding Road • Friendswood, Texas • 77546`. */
export function formatJobberAddress(address: {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
}): string | null {
  return (
    [
      address.addressLine1,
      address.addressLine2,
      [address.city, address.state].filter(Boolean).join(', '),
      address.postalCode,
    ]
      .filter(Boolean)
      .join(' • ') || null
  );
}
