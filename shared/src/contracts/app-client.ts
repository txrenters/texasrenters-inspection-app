import { z } from 'zod';

import { OWN_OFFICE_NAME, PLACE_KINDS, isOwnOffice, placeKindFromName, placeKindFromTag, type PlaceKind } from './place-kind.js';

/**
 * A client and the address work is done at, made in this app (the office,
 * 2026-12-17, with Jobber's "Create client or address", "Select or create a
 * client" and "New client" windows: "can we add a feature to add new client
 * and their address the same how as jobber works?"; and, with a store's
 * receipt: "this is the type of address mostly our user setup").
 *
 * Until now every place a job could be made at came from Propertyware, so a
 * job at a supplier's store or anybody's address that is not a managed home
 * could only be made in Jobber. A client here is this app's own record and is
 * sent to nobody: not to Jobber, and not to Propertyware, which nothing here
 * writes to.
 *
 * Its address is a row of the same table the properties are in, under its own
 * `sourceSystem`, which the Propertyware sync never reads or touches (as a
 * demo property's is). That is what makes the address searchable in the
 * Schedule's window, bookable as a job, and a pin on the map, with nothing
 * else changed.
 */
export const CLIENT_PROPERTY_SOURCE_SYSTEM = 'client';

/** Whether this place is a client's address made here, not a home from Propertyware. */
export const isClientProperty = (property: { sourceSystem?: string | null }) =>
  property.sourceSystem === CLIENT_PROPERTY_SOURCE_SYSTEM;

/** Jobber's titles, in its order. None is "No title". */
export const CLIENT_TITLES = ['Mr.', 'Ms.', 'Mrs.', 'Miss.', 'Dr.'] as const;
export type ClientTitle = (typeof CLIENT_TITLES)[number];

/** How many new addresses one organization may add in a day: each is looked up once for the map. */
export const CLIENT_ADDRESSES_PER_DAY = 100;

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value.replace(/\s+/g, ' '));

/** The address work is done at. Street, city, state and ZIP are what the map needs to place it. */
export const clientAddressSchema = z.object({
  street1: line(200).pipe(z.string().min(1, 'Enter the street.')),
  street2: line(200).default(''),
  city: line(100).pipe(z.string().min(1, 'Enter the city.')),
  state: line(50).pipe(z.string().min(1, 'Enter the state.')),
  postalCode: line(20).pipe(z.string().min(1, 'Enter the ZIP code.')),
  country: line(60).default('United States'),
});
export type ClientAddressInput = z.input<typeof clientAddressSchema>;

const contactSchema = z
  .object({
    name: line(120).default(''),
    phone: line(40).default(''),
    email: line(200).default(''),
  })
  .refine((contact) => contact.name || contact.phone || contact.email, 'A contact needs a name, a phone or an email.');

const emailOrNone = line(200).refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'That email does not look right.');

const clientFields = {
  title: z.enum(CLIENT_TITLES).nullable().default(null),
  firstName: line(80).default(''),
  lastName: line(80).default(''),
  companyName: line(160).default(''),
  phone: line(40).default(''),
  email: emailOrNone.default(''),
  leadSource: line(120).default(''),
  /** "Additional contacts": other people to call for this client. */
  contacts: z.array(contactSchema).max(10).default([]),
  /** Null is "Billing address is the same as property address". */
  billingAddress: clientAddressSchema.nullable().default(null),
};

const named = (client: { firstName: string; lastName: string; companyName: string }) =>
  Boolean(client.firstName || client.lastName || client.companyName);

/**
 * "New client": an address, and the client it is one of when a name is given.
 *
 * The name is not required (the office, 2026-12-17: "it is like finding a
 * address first, then there is address and without client, then we can add
 * client"): with none, the address is saved by itself, and a client is added
 * to it later (`addClientSchema`). What else was typed without a name -- a
 * phone, a lead source -- has nobody to belong to and is refused, not dropped.
 */
export const newClientSchema = z
  .object({
    /** One key a form: Save pressed twice makes one client. */
    requestKey: z.string().uuid(),
    ...clientFields,
    /** What the place itself is called, "The Home Depot": what it is listed by, ahead of a client's name. */
    placeName: line(160).default(''),
    /** Null is "tell it from the name": the server detects it as the form does. */
    placeKind: z.enum(PLACE_KINDS).nullable().default(null),
    address: clientAddressSchema,
  })
  .refine((client) => named(client) || !(client.phone || client.email || client.leadSource || client.contacts.length || client.billingAddress), {
    message: 'Enter a first name, a last name or a company name for the client, or leave the client’s details empty to save the address alone.',
    path: ['firstName'],
  });
export type NewClientInput = z.input<typeof newClientSchema>;

/** Whether a "New client" form names a client, or is an address alone. */
export const namesClient = named;

/** "+ Add client": a client for an address made here that has none yet. The address is not part of it. */
export const addClientSchema = z
  .object({ requestKey: z.string().uuid(), ...clientFields })
  .refine(named, { message: 'Enter a first name, a last name or a company name.', path: ['firstName'] });
export type AddClientInput = z.input<typeof addClientSchema>;

/** An address your team saved in Jobber, chosen in the search: it is made a place here. */
export const jobberAddressSchema = z.object({ requestKey: z.string().uuid(), jobberPropertyId: z.string().trim().min(1).max(200) });
export type JobberAddressInput = z.input<typeof jobberAddressSchema>;

/** A row of the search for an address saved in Jobber and not a place here yet. */
export interface JobberAddressOption {
  jobberPropertyId: string;
  /** The Jobber client it is one of, where the copy has it. */
  clientName: string | null;
  /** On one line, as Jobber holds it. */
  address: string;
}

/**
 * What "Find" made of an address typed on one line (2026-12-17): the US Census
 * geocoder's one answer, free and keyless. The street is kept as it was typed
 * where that can be told -- Census writes "1111 FRY RD" for "1111 N Fry Rd" --
 * and `matched` is the answer in its own words, shown so a wrong city is seen
 * before Save.
 */
export interface FoundAddress {
  street1: string;
  city: string;
  state: string;
  postalCode: string;
  matched: string;
}

const titleCase = (words: string) => words.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** Reads Census's "1111 FRY RD, KATY, TX, 77449" against what was typed. Null when it is not that shape. */
export function foundAddress(typed: string, matched: string): FoundAddress | null {
  const parts = matched.split(',').map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => !part)) return null;
  const [street, city, state, postalCode] = parts as [string, string, string, string];
  const line = typed.replace(/\s+/g, ' ').trim();
  // What was typed before the city or the ZIP is the street as the office writes it.
  const lower = line.toLowerCase();
  const ends = [lower.lastIndexOf(city.toLowerCase()), lower.lastIndexOf(postalCode)].filter((at) => at > 0);
  const own = ends.length ? line.slice(0, Math.min(...ends)).replace(/[\s,]+$/, '') : '';
  // Only where it starts with the same house number: anything else is not the street.
  const number = street.split(' ')[0]!;
  return { street1: own.startsWith(`${number} `) ? own : titleCase(street), city: titleCase(city), state, postalCode, matched };
}

/**
 * One line of the list under the Address box (the office, 2026-12-18, with
 * "1111" typed: "can you add suggestion in buttom"): an address OpenStreetMap
 * holds, written as Jobber and the post write one in Houston -- "1111
 * Westheimer Rd", "TX" -- so a place picked from it reads as the same place
 * does in Jobber and Propertyware. `name` is the store's, where it is one.
 */
export interface AddressSuggestion {
  name: string | null;
  street1: string;
  city: string;
  state: string;
  /** Empty where OpenStreetMap has none: it is typed. */
  postalCode: string;
  /** What its tag, else its name, says it is; null where neither says (a plain house). */
  kind: PlaceKind | null;
}

/**
 * Whether what is typed is worth asking about: three characters, a letter
 * among them. A house number alone ("1111") names thousands of houses and
 * OpenStreetMap answers it with county roads.
 */
export const worthSuggesting = (typed: string) => {
  const line = typed.replace(/\s+/g, ' ').trim();
  return line.length >= 3 && /[a-z]/i.test(line);
};

/** The house number a typed line begins with -- "9086" of "9086 N Point Dr" -- once it is followed by more; null where it begins with none. */
export const typedHouseNumber = (typed: string): string | null => /^\s*(\d+[a-z]?)\s+\S/i.exec(typed)?.[1] ?? null;

/** The post's short street endings, for the words OpenStreetMap spells out. */
const STREET_ENDINGS: Record<string, string> = {
  avenue: 'Ave',
  boulevard: 'Blvd',
  circle: 'Cir',
  court: 'Ct',
  drive: 'Dr',
  expressway: 'Expy',
  freeway: 'Fwy',
  highway: 'Hwy',
  lane: 'Ln',
  parkway: 'Pkwy',
  place: 'Pl',
  road: 'Rd',
  square: 'Sq',
  street: 'St',
  terrace: 'Ter',
  trail: 'Trl',
};
const DIRECTIONS: Record<string, string> = { north: 'N', south: 'S', east: 'E', west: 'W' };

/**
 * "North Main Avenue" as "N Main Ave", "Main Street West" as "Main St W". A
 * direction is shortened only where a name stands beside it: "North Street"
 * is a street called North, and stays.
 */
export function shortStreet(street: string): string {
  const words = street.replace(/\s+/g, ' ').trim().split(' ');
  const last = words.length - 1;
  const after = last >= 2 ? DIRECTIONS[words[last]!.toLowerCase()] : undefined;
  if (after) words[last] = after;
  const ending = after ? last - 1 : last;
  const short = ending >= 1 ? STREET_ENDINGS[words[ending]!.toLowerCase()] : undefined;
  if (short) words[ending] = short;
  const before = ending >= 2 ? DIRECTIONS[words[0]!.toLowerCase()] : undefined;
  if (before) words[0] = before;
  return words.join(' ');
}

const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : '');

/**
 * Reads Photon's answer (OpenStreetMap, GeoJSON) without trusting any of it.
 * Kept: a place in Texas with a house number, a street and a city -- what the
 * form needs to be whole -- once each, five at most.
 *
 * With `houseNumber`, only places at that number (2026-12-18: "9086 N Point
 * DR" was answered with a credit union and a school that had "Point" in their
 * names, in other cities). Somebody who typed a house number is after that
 * house, and a place at another number is not a suggestion of it.
 */
export function addressSuggestions(body: unknown, houseNumber?: string | null): AddressSuggestion[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const seen = new Set<string>();
  const kept: AddressSuggestion[] = [];
  for (const feature of features) {
    const place = (feature as { properties?: Record<string, unknown> } | null)?.properties;
    if (!place || typeof place !== 'object') continue;
    const [number, street, city] = [text(place.housenumber), text(place.street), text(place.city)];
    if (!number || !street || !city || text(place.countrycode).toUpperCase() !== 'US' || text(place.state) !== 'Texas') continue;
    if (houseNumber && number.toLowerCase() !== houseNumber.toLowerCase()) continue;
    const zip = text(place.postcode);
    const street1 = `${number} ${shortStreet(street)}`;
    const postalCode = /^\d{5}$/.test(zip) ? zip : '';
    const ours = isOwnOffice({ street1, postalCode });
    const name = text(place.name) || (ours ? OWN_OFFICE_NAME : null);
    const suggestion: AddressSuggestion = {
      name,
      street1,
      city,
      state: 'TX',
      postalCode,
      kind: ours ? 'OFFICE' : (placeKindFromTag(place.osm_key, place.osm_value) ?? placeKindFromName(name)),
    };
    const key = `${suggestion.name ?? ''}|${suggestion.street1}|${suggestion.city}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(suggestion);
    if (kept.length === 5) break;
  }
  return kept;
}

/** Another address for a client already here. */
export const newClientAddressSchema = z.object({ requestKey: z.string().uuid(), address: clientAddressSchema });
export type NewClientAddressInput = z.input<typeof newClientAddressSchema>;

/** How a client is named in a list and on its addresses: the company, else the person. */
export function clientDisplayName(client: { firstName?: string | null; lastName?: string | null; companyName?: string | null }): string {
  const person = [client.firstName, client.lastName].map((part) => part?.trim()).filter(Boolean).join(' ');
  return client.companyName?.trim() || person || 'Client';
}

export interface AppClientContact {
  name: string | null;
  phone: string | null;
  email: string | null;
}

/** A row of "Select or create a client". */
export interface AppClientSummary {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** Its addresses, the newest first; a list row shows the one, or how many. */
  properties: { id: string; address: string }[];
}

/** A client as its address's page shows it. */
export interface AppClient extends AppClientSummary {
  title: string | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  leadSource: string | null;
  contacts: AppClientContact[];
  /** Null where it is the same as the property's address. */
  billingAddress: string | null;
}

/** What making a client, or an address for one, gives back: the place to book the job at. */
export interface CreatedClientProperty {
  /** Null for an address saved by itself. */
  client: { id: string; name: string } | null;
  property: {
    id: string;
    externalId: string;
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    sourceSystem: string;
    /** The client it is one of; null while it has none. */
    appClientId: string | null;
    /** A store, an office or something else. */
    placeKind: PlaceKind;
    isActive: boolean;
    lastSyncedAt: string;
    portfolio: null;
  };
  /** Whether the address was found and is on the map now. False: it is looked up again every hour. */
  onMap: boolean;
}
