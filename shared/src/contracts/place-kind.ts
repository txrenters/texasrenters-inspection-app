import { z } from 'zod';

import { OFFICE_ADDRESS } from './route-plan.js';

/**
 * What an address that is not a managed home is: a store, an office, or
 * something else (the office, 2026-12-30: "stores/offices/others where we can
 * add other addresses like our office address, our store address like home
 * depot with auto detect when we create them").
 *
 * Told from what OpenStreetMap tags the place picked in the list, else from
 * its name. It is a first answer, never the last: the form shows it to be
 * changed, and it can be changed afterwards. Nothing outside this app is asked
 * for it.
 */
export const PLACE_KINDS = ['STORE', 'OFFICE', 'OTHER'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

export const PLACE_KIND_LABELS: Record<PlaceKind, string> = { STORE: 'Store', OFFICE: 'Office', OTHER: 'Other' };

/** What our own office is called where nobody has named it. */
export const OWN_OFFICE_NAME = 'TexasRenters office';

/** Read from a column or an answer that may hold anything. "Other" for what is none of them. */
export const placeKindOf = (value: unknown): PlaceKind => PLACE_KINDS.find((kind) => kind === value) ?? 'OTHER';

const words = (value: string | null | undefined) => (value ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();

/** The chains the crews buy from. Before the office words: "Office Depot" is a store. */
const STORE_CHAINS =
  /\b(home depot|lowes|ace hardware|harbor freight|floor (?:&|and) decor|sherwin williams|benjamin moore|ppg paints|ferguson|hd supply|winsupply|johnstone|grainger|fastenal|menards|tractor supply|northern tool|office ?depot|office ?max|staples|walmart|sams club|costco|best buy|ikea|autozone|oreilly auto|napa auto)\b/;
const STORE_WORDS = /\b(stores?|suppl(?:y|ies)|hardware|lumber|paints?|depot|appliances?|warehouse|wholesale|nursery)\b/;
const OFFICE_WORDS = /\b(offices?|headquarters|hq|leasing|realty|property management)\b/;

/** What a name says the place is; null where it says nothing. */
export function placeKindFromName(name: string | null | undefined): PlaceKind | null {
  // "Post Office" is not an office anybody here works in.
  const said = words(name).replace(/\bpost office\b/g, ' ');
  if (STORE_CHAINS.test(said)) return 'STORE';
  if (OFFICE_WORDS.test(said)) return 'OFFICE';
  return STORE_WORDS.test(said) ? 'STORE' : null;
}

/** What OpenStreetMap's tag says the place is -- "shop=doityourself" is Home Depot's; null where it says nothing. */
export function placeKindFromTag(key: unknown, value: unknown): PlaceKind | null {
  if (key === 'shop' || (key === 'building' && (value === 'retail' || value === 'supermarket'))) return 'STORE';
  if (key === 'office' || (key === 'building' && value === 'office')) return 'OFFICE';
  return null;
}

const [OWN_STREET = '', , , OWN_STATE_ZIP = ''] = OFFICE_ADDRESS.split(',').map((part) => part.trim());
const OWN_ZIP = OWN_STATE_ZIP.split(' ')[1] ?? '';

/** Whether an address is our own office's: its street and ZIP, whatever suite is written after. */
export function isOwnOffice(address: { street1?: string | null; postalCode?: string | null }): boolean {
  const street = words(address.street1).replace(/\bfreeway\b/, 'fwy');
  const own = words(OWN_STREET);
  return (street === own || street.startsWith(`${own} `)) && (address.postalCode ?? '').trim().startsWith(OWN_ZIP);
}

/**
 * The one answer both the form and the server give. A place named by nothing
 * but its street is told by its address alone: "200 Depot Ln" is no store.
 */
export function detectPlaceKind(place: { name?: string | null; street1?: string | null; postalCode?: string | null }): PlaceKind {
  if (isOwnOffice(place)) return 'OFFICE';
  if (words(place.name) === words(place.street1)) return 'OTHER';
  return placeKindFromName(place.name) ?? 'OTHER';
}

/** "Edit": an address's own name and what it is. The address itself is not part of it. */
export const editPlaceSchema = z.object({
  name: z
    .string()
    .trim()
    .max(160)
    .transform((value) => value.replace(/\s+/g, ' '))
    .pipe(z.string().min(1, 'Enter a name.')),
  placeKind: z.enum(PLACE_KINDS),
});
export type EditPlaceInput = z.input<typeof editPlaceSchema>;

/**
 * The two lists of "Properties & addresses": the homes under management (and
 * the demo ones), and the addresses made in this app. Without it a property
 * search answers from both, as the Schedule's does.
 */
export const PROPERTY_DIRECTORIES = ['HOMES', 'PLACES'] as const;
export type PropertyDirectory = (typeof PROPERTY_DIRECTORIES)[number];
