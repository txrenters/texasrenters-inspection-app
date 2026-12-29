import { JobberLinkStatus, JobberRecordKind, Prisma } from '@prisma/client';
import {
  CLIENT_ADDRESSES_PER_DAY,
  CLIENT_PROPERTY_SOURCE_SYSTEM,
  addClientSchema,
  clientAddressSchema,
  clientDisplayName,
  detectPlaceKind,
  editPlaceSchema,
  geocodableAddress,
  jobberAddressSchema,
  namesClient,
  newClientAddressSchema,
  newClientSchema,
  placeKindOf,
  type AppClient,
  type AppClientContact,
  type AppClientSummary,
  type CreatedClientProperty,
  type JobberAddressOption,
  type PlaceKind,
} from '@texasrenters/shared';
import type { z } from 'zod';

import { ApplicationError } from '../common/errors';
import type { PrismaService } from '../common/prisma.service';
import { searchTerms } from '../common/search-terms';
import type { GeocodeAnswer } from './property-geocoding.service';
import { BUILDING_POSITION_SELECT, propertyPosition } from './property-position';

/**
 * Clients made in this app, and the addresses work is done at for them (the
 * office, 2026-12-17, with Jobber's "Create client or address" windows: "can
 * we add a feature to add new client and their address the same how as jobber
 * works?"; and, with a store's receipt: "this is the type of address mostly
 * our user setup").
 *
 * ── WHERE AN ADDRESS LIVES ───────────────────────────────────────────────────
 *
 * An address is a row of `propertyware_buildings` with `sourceSystem`
 * "client". Every job, inspection, Schedule card and map pin in this app keys
 * on that table, so a row there is bookable, searchable and on the map with
 * nothing else changed. The Propertyware sync scopes every one of its queries
 * to its own `sourceSystem` (see `demo-property.ts`, the first row of this
 * kind), so it never compares, overwrites or deactivates one of these. Nothing
 * here is sent to Propertyware or to Jobber.
 *
 * ── WHAT IS BILLED ───────────────────────────────────────────────────────────
 *
 * One address lookup when an address is saved, so its pin is on the map at
 * once: Google where a key is set (billed per lookup), else the free Census
 * geocoder. It is asked once per address a person types in, never on a read,
 * a poll or a refetch, and `CLIENT_ADDRESSES_PER_DAY` caps a day's worth for
 * an organization. A second Save of the same form is answered from the row the
 * first one wrote, before any lookup. An address that could not be placed is
 * saved all the same and left to the hourly pass, which already skips a miss
 * for a week.
 */

type Geocode = (address: string) => Promise<GeocodeAnswer | null>;
type Address = z.output<typeof newClientAddressSchema>['address'];
interface Who {
  id: string;
  organizationId: string;
  displayName: string;
}

const externalIdOf = (requestKey: string) => `client-address-${requestKey}`;

const PROPERTY_SELECT = {
  id: true,
  externalId: true,
  name: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  postalCode: true,
  sourceSystem: true,
  appClientId: true,
  placeKind: true,
  isActive: true,
  lastSyncedAt: true,
  ...BUILDING_POSITION_SELECT,
  appClient: { select: { id: true, name: true } },
} satisfies Prisma.PropertywareBuildingSelect;
type PropertyRow = Prisma.PropertywareBuildingGetPayload<{ select: typeof PROPERTY_SELECT }>;

function created(row: PropertyRow, client: { id: string; name: string } | null): CreatedClientProperty {
  return {
    client,
    property: {
      id: row.id,
      externalId: row.externalId,
      name: row.name,
      addressLine1: row.addressLine1,
      addressLine2: row.addressLine2,
      city: row.city,
      state: row.state,
      postalCode: row.postalCode,
      sourceSystem: row.sourceSystem,
      appClientId: row.appClientId,
      placeKind: placeKindOf(row.placeKind),
      isActive: row.isActive,
      lastSyncedAt: row.lastSyncedAt.toISOString(),
      portfolio: null,
    },
    onMap: propertyPosition(row) !== null,
  };
}

function invalid(code: string, error: z.ZodError): never {
  throw new ApplicationError(
    400,
    code,
    error.issues[0]?.message ?? 'That is not valid.',
    error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}

const oneLine = (address: { addressLine1: string | null; addressLine2?: string | null; city: string | null; state: string | null; postalCode: string | null }) =>
  [[address.addressLine1, address.addressLine2].filter(Boolean).join(' '), address.city, [address.state, address.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');

/** The form already saved once: its place, answered again without a lookup or a second row. */
async function alreadySaved(prisma: PrismaService, organizationId: string, requestKey: string) {
  const row = await prisma.propertywareBuilding.findFirst({
    where: { organizationId, sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM, externalId: externalIdOf(requestKey) },
    select: PROPERTY_SELECT,
  });
  return row ? created(row, row.appClient) : null;
}

/**
 * Refuses an address this organization already has a place for, and a day's
 * worth past the cap, before anything is looked up or written.
 *
 * The same street and ZIP as an active place is the same place: a second row
 * for it would be two cards for one door in every search, and a second lookup.
 * The message names the one that is there, so it can be chosen instead.
 */
/** The active place this organization already has at a street and ZIP, if any. */
function sameAddress<S extends Prisma.PropertywareBuildingSelect>(prisma: PrismaService, organizationId: string, address: Address, select: S) {
  const zip = address.postalCode.split('-')[0]!;
  return prisma.propertywareBuilding.findFirst({
    where: {
      organizationId,
      isActive: true,
      addressLine1: { equals: address.street1, mode: 'insensitive' },
      postalCode: { startsWith: zip },
      ...(address.street2 ? { addressLine2: { equals: address.street2, mode: 'insensitive' } } : {}),
    },
    select,
  });
}

async function refuseDuplicateOrTooMany(prisma: PrismaService, organizationId: string, address: Address) {
  const same = await sameAddress(prisma, organizationId, address, { name: true });
  if (same)
    throw new ApplicationError(
      409,
      'CLIENT_ADDRESS_EXISTS',
      `That address is already here as “${same.name}”. Search for it and choose it.`,
    );
  const today = await prisma.propertywareBuilding.count({
    where: {
      organizationId,
      sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM,
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
    },
  });
  if (today >= CLIENT_ADDRESSES_PER_DAY)
    throw new ApplicationError(
      429,
      'CLIENT_ADDRESS_LIMIT_REACHED',
      `${CLIENT_ADDRESSES_PER_DAY} addresses have been added in the last day, which is the most allowed. Try again tomorrow.`,
    );
}

/** The row for an address, placed where the geocoder put it, or unplaced for the hourly pass. */
async function addressRow(
  organizationId: string,
  /** What the place is called, else the client it is one of; null for neither. */
  named: string | null,
  requestKey: string,
  address: Address,
  geocode: Geocode,
  /** What somebody said it is; null to tell it from its name and address. */
  placeKind: PlaceKind | null = null,
) {
  const parts = { addressLine1: address.street1, city: address.city, state: address.state, postalCode: address.postalCode };
  const asked = geocodableAddress(parts);
  // A geocoder that fails is no reason to lose what was typed: the place is saved without a pin.
  const answer = await geocode(asked).catch(() => null);
  // An address with no name of its own is named by its street, as a home from Propertyware is.
  const name = named ?? address.street1;
  return {
    organizationId,
    sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM,
    externalId: externalIdOf(requestKey),
    name,
    placeKind: placeKind ?? detectPlaceKind({ name, street1: address.street1, postalCode: address.postalCode }),
    ...parts,
    addressLine2: address.street2 || null,
    country: address.country || null,
    isActive: true,
    ...(answer
      ? {
          latitude: answer.latitude,
          longitude: answer.longitude,
          geocodedFor: asked,
          geocodedAt: new Date(),
          geocodeSource: answer.source,
          geocodePrecision: answer.precision,
        }
      : {}),
  } satisfies Prisma.PropertywareBuildingUncheckedCreateInput;
}

type ClientFields = Omit<z.output<typeof addClientSchema>, 'requestKey'> & { requestKey: string };

/** A client's row, from the fields "New client" and "+ Add client" share. */
function clientRow(user: Who, input: ClientFields, name: string) {
  return {
    organizationId: user.organizationId,
    requestKey: input.requestKey,
    title: input.title,
    firstName: input.firstName || null,
    lastName: input.lastName || null,
    companyName: input.companyName || null,
    name,
    phone: input.phone || null,
    email: input.email || null,
    leadSource: input.leadSource || null,
    contacts: input.contacts.map((contact) => ({
      name: contact.name || null,
      phone: contact.phone || null,
      email: contact.email || null,
    })),
    billingAddress: input.billingAddress ?? Prisma.DbNull,
    createdById: user.id,
    createdByName: user.displayName,
  } satisfies Prisma.AppClientUncheckedCreateInput;
}

const twice = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** "New client": the client and the first address, written together or not at all. */
export async function createClientWithAddress(prisma: PrismaService, user: Who, body: unknown, geocode: Geocode): Promise<CreatedClientProperty> {
  const parsed = newClientSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('CLIENT_INVALID', parsed.error);
  const input = parsed.data;
  const before = await alreadySaved(prisma, user.organizationId, input.requestKey);
  if (before) return before;
  await refuseDuplicateOrTooMany(prisma, user.organizationId, input.address);

  // "It is like finding a address first ... then we can add client": with no name, the address alone.
  const name = namesClient(input) ? clientDisplayName(input) : null;
  const row = await addressRow(user.organizationId, input.placeName || name, input.requestKey, input.address, geocode, input.placeKind);
  try {
    if (!name) return created(await prisma.propertywareBuilding.create({ data: row, select: PROPERTY_SELECT }), null);
    return await prisma.$transaction(async (tx) => {
      const client = await tx.appClient.create({ data: clientRow(user, input, name), select: { id: true, name: true } });
      const building = await tx.propertywareBuilding.create({ data: { ...row, appClientId: client.id }, select: PROPERTY_SELECT });
      return created(building, client);
    });
  } catch (error) {
    // Two Saves of one form at once: the second is answered with what the first made.
    const first = twice(error) ? await alreadySaved(prisma, user.organizationId, input.requestKey) : null;
    if (first) return first;
    throw error;
  }
}

/** Another address for a client already here, found within the caller's organization. */
export async function addClientAddress(
  prisma: PrismaService,
  user: Who,
  clientId: string,
  body: unknown,
  geocode: Geocode,
): Promise<CreatedClientProperty> {
  const parsed = newClientAddressSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('CLIENT_ADDRESS_INVALID', parsed.error);
  const input = parsed.data;
  const client = await prisma.appClient.findFirst({
    where: { id: clientId, organizationId: user.organizationId },
    select: { id: true, name: true },
  });
  if (!client) throw new ApplicationError(404, 'CLIENT_NOT_FOUND', 'That client was not found.');
  const before = await alreadySaved(prisma, user.organizationId, input.requestKey);
  if (before) return before;
  await refuseDuplicateOrTooMany(prisma, user.organizationId, input.address);

  const row = await addressRow(user.organizationId, client.name, input.requestKey, input.address, geocode);
  try {
    const building = await prisma.propertywareBuilding.create({ data: { ...row, appClientId: client.id }, select: PROPERTY_SELECT });
    return created(building, client);
  } catch (error) {
    const first = twice(error) ? await alreadySaved(prisma, user.organizationId, input.requestKey) : null;
    if (first) return first;
    throw error;
  }
}

const SUMMARY_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
  buildings: {
    where: { isActive: true },
    orderBy: { createdAt: 'desc' },
    select: { id: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true },
  },
} satisfies Prisma.AppClientSelect;

const summary = (row: Prisma.AppClientGetPayload<{ select: typeof SUMMARY_SELECT }>): AppClientSummary => ({
  id: row.id,
  name: row.name,
  phone: row.phone,
  email: row.email,
  properties: row.buildings.map((building) => ({ id: building.id, address: oneLine(building) })),
});

/** "Select or create a client": this organization's clients, by name, phone, email or address. Twenty at most. */
export async function listClients(prisma: PrismaService, organizationId: string, search: string | undefined): Promise<AppClientSummary[]> {
  const term = search?.trim().slice(0, 100);
  const contains = (value: string) => ({ contains: value, mode: 'insensitive' as const });
  const rows = await prisma.appClient.findMany({
    where: {
      organizationId,
      ...(term
        ? {
            OR: [
              { name: contains(term) },
              { phone: contains(term) },
              { email: contains(term) },
              { buildings: { some: { isActive: true, OR: [{ addressLine1: contains(term) }, { city: contains(term) }] } } },
            ],
          }
        : {}),
    },
    orderBy: { name: 'asc' },
    take: 20,
    select: SUMMARY_SELECT,
  });
  return rows.map(summary);
}

function contactsOf(value: Prisma.JsonValue): AppClientContact[] {
  if (!Array.isArray(value)) return [];
  const text = (field: unknown) => (typeof field === 'string' && field.trim() ? field.trim() : null);
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const contact = { name: text(entry.name), phone: text(entry.phone), email: text(entry.email) };
    return contact.name || contact.phone || contact.email ? [contact] : [];
  });
}

function billingOf(value: Prisma.JsonValue | null): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const text = (field: unknown) => (typeof field === 'string' && field.trim() ? field.trim() : null);
  return (
    oneLine({
      addressLine1: text(value.street1),
      addressLine2: text(value.street2),
      city: text(value.city),
      state: text(value.state),
      postalCode: text(value.postalCode),
    }) || null
  );
}

/** The client an address is one of, for the address's page. Null for a home from Propertyware. */
export async function clientOfProperty(prisma: PrismaService, organizationId: string, buildingId: string): Promise<AppClient | null> {
  const row = await prisma.appClient.findFirst({
    where: { organizationId, buildings: { some: { id: buildingId, organizationId } } },
    select: { ...SUMMARY_SELECT, title: true, firstName: true, lastName: true, companyName: true, leadSource: true, contacts: true, billingAddress: true },
  });
  if (!row) return null;
  return {
    ...summary(row),
    title: row.title,
    firstName: row.firstName,
    lastName: row.lastName,
    companyName: row.companyName,
    leadSource: row.leadSource,
    contacts: contactsOf(row.contacts),
    billingAddress: billingOf(row.billingAddress),
  };
}

/**
 * "+ Add client": a client for an address made here that has none yet.
 *
 * Only an address of this app's own source, found within the caller's
 * organization: a home from Propertyware has its owner and its tenants from
 * Propertyware, and is not given a client here. The address takes the
 * client's name, as one made with its client has it -- unless it has a name of
 * its own, "The Home Depot", which it keeps. Nothing is looked up: the address
 * and its pin do not change.
 */
export async function addClientToAddress(prisma: PrismaService, user: Who, buildingId: string, body: unknown): Promise<CreatedClientProperty> {
  const parsed = addClientSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('CLIENT_INVALID', parsed.error);
  const input = parsed.data;
  const place = await prisma.propertywareBuilding.findFirst({
    where: { id: buildingId, organizationId: user.organizationId, sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM },
    select: PROPERTY_SELECT,
  });
  if (!place) throw new ApplicationError(404, 'CLIENT_ADDRESS_NOT_FOUND', 'That address was not found among the ones made here.');
  if (place.appClient) {
    // The same form saved twice is answered with what the first made; another form is refused.
    const mine = await prisma.appClient.findFirst({
      where: { id: place.appClient.id, organizationId: user.organizationId, requestKey: input.requestKey },
      select: { id: true },
    });
    if (mine) return created(place, place.appClient);
    throw new ApplicationError(409, 'CLIENT_ADDRESS_HAS_CLIENT', `That address already has a client: ${place.appClient.name}.`);
  }
  const clientName = clientDisplayName(input);
  const name = place.name === place.addressLine1 ? clientName : place.name;
  return prisma.$transaction(async (tx) => {
    const client = await tx.appClient.create({ data: clientRow(user, input, clientName), select: { id: true, name: true } });
    // Only while it still has none: two people adding one at once make one client, and the other is told.
    const taken = await tx.propertywareBuilding.updateMany({
      where: { id: place.id, organizationId: user.organizationId, appClientId: null },
      data: { appClientId: client.id, name },
    });
    if (!taken.count) throw new ApplicationError(409, 'CLIENT_ADDRESS_HAS_CLIENT', 'That address was just given a client by somebody else.');
    return created({ ...place, name, appClientId: client.id, appClient: client }, client);
  });
}

/**
 * "Edit" in the list of stores, offices and others: what the address is called
 * and what it is. Only one made in this app, within the caller's organization:
 * a home's name is Propertyware's. The street, the pin and the client stay as
 * they are, and nothing is looked up.
 */
export async function editPlace(prisma: PrismaService, user: Who, buildingId: string, body: unknown): Promise<CreatedClientProperty> {
  const parsed = editPlaceSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('PLACE_INVALID', parsed.error);
  const { count } = await prisma.propertywareBuilding.updateMany({
    where: { id: buildingId, organizationId: user.organizationId, sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM },
    data: parsed.data,
  });
  const row = count
    ? await prisma.propertywareBuilding.findFirst({ where: { id: buildingId, organizationId: user.organizationId }, select: PROPERTY_SELECT })
    : null;
  if (!row) throw new ApplicationError(404, 'CLIENT_ADDRESS_NOT_FOUND', 'That address was not found among the ones made here.');
  return created(row, row.appClient);
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const part = (value: Prisma.JsonValue | undefined, key: string): Prisma.JsonValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined;

/**
 * Addresses the office saved in Jobber that are not a place here yet, for the
 * Schedule's search (2026-12-17: "jobber has a list of address").
 *
 * Read from this app's stored copy of Jobber's properties (`JobberRecord`),
 * so the search asks Jobber nothing. One already tied to a place here
 * (`JobberPropertyLink`, LINKED) is left out: the place itself is in the
 * search. Eight at most, and nothing for less than three characters.
 */
export async function listJobberAddresses(prisma: PrismaService, organizationId: string, search: string | undefined): Promise<JobberAddressOption[]> {
  const term = search?.trim().slice(0, 100) ?? '';
  if (term.length < 3) return [];
  const rows = await prisma.jobberRecord.findMany({
    where: {
      organizationId,
      kind: JobberRecordKind.PROPERTY,
      deletedInJobberAt: null,
      // Word by word, a street word in either spelling, as Jobber's own search reads it: "6850 n fry" finds "6850 North Fry Road".
      AND: searchTerms(term).map((spellings) => ({ OR: spellings.map((word) => ({ address: { contains: word, mode: 'insensitive' as const } })) })),
    },
    orderBy: { address: 'asc' },
    take: 24,
    select: { jobberId: true, address: true, payload: true },
  });
  if (!rows.length) return [];
  const linked = await prisma.jobberPropertyLink.findMany({
    where: { organizationId, status: JobberLinkStatus.LINKED, jobberPropertyId: { in: rows.map((row) => row.jobberId) } },
    select: { jobberPropertyId: true },
  });
  const here = new Set(linked.map((link) => link.jobberPropertyId));
  return rows
    .filter((row) => !here.has(row.jobberId) && row.address)
    .slice(0, 8)
    .map((row) => ({ jobberPropertyId: row.jobberId, clientName: text(part(part(row.payload, 'client'), 'name')), address: row.address! }));
}

/**
 * An address saved in Jobber, chosen in the search: made a place here, with
 * its Jobber client's name as its client.
 *
 * Read from the stored copy; Jobber is asked nothing and told nothing. Where
 * this organization already has a place at that street and ZIP, that place is
 * the answer and nothing is written or looked up. A client of the same name
 * made here before is the client: one Jobber client's several addresses are
 * one client here too.
 */
export async function createFromJobberAddress(prisma: PrismaService, user: Who, body: unknown, geocode: Geocode): Promise<CreatedClientProperty> {
  const parsed = jobberAddressSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('JOBBER_ADDRESS_INVALID', parsed.error);
  const input = parsed.data;
  const record = await prisma.jobberRecord.findFirst({
    where: { organizationId: user.organizationId, kind: JobberRecordKind.PROPERTY, jobberId: input.jobberPropertyId },
    select: { payload: true },
  });
  if (!record) throw new ApplicationError(404, 'JOBBER_ADDRESS_NOT_FOUND', 'That Jobber address was not found in this app’s copy.');
  const theirs = part(record.payload, 'address');
  const read = clientAddressSchema.safeParse({
    street1: text(part(theirs, 'street1')) ?? '',
    street2: text(part(theirs, 'street2')) ?? '',
    city: text(part(theirs, 'city')) ?? '',
    state: text(part(theirs, 'province')) ?? '',
    postalCode: text(part(theirs, 'postalCode')) ?? '',
  });
  if (!read.success)
    throw new ApplicationError(
      422,
      'JOBBER_ADDRESS_INCOMPLETE',
      'Jobber holds that address without a street, city, state or ZIP. Use “Create client or address” and type it.',
    );
  const address = read.data;
  const before = await alreadySaved(prisma, user.organizationId, input.requestKey);
  if (before) return before;
  const here = await sameAddress(prisma, user.organizationId, address, PROPERTY_SELECT);
  if (here) return created(here, here.appClient);
  await refuseDuplicateOrTooMany(prisma, user.organizationId, address);

  const name = text(part(part(record.payload, 'client'), 'name'));
  const row = await addressRow(user.organizationId, name, input.requestKey, address, geocode);
  try {
    if (!name) return created(await prisma.propertywareBuilding.create({ data: row, select: PROPERTY_SELECT }), null);
    return await prisma.$transaction(async (tx) => {
      const client =
        (await tx.appClient.findFirst({
          where: { organizationId: user.organizationId, name: { equals: name, mode: 'insensitive' } },
          orderBy: { createdAt: 'asc' },
          select: { id: true, name: true },
        })) ??
        (await tx.appClient.create({
          data: {
            organizationId: user.organizationId,
            requestKey: input.requestKey,
            companyName: name,
            name,
            leadSource: 'Jobber',
            createdById: user.id,
            createdByName: user.displayName,
          },
          select: { id: true, name: true },
        }));
      const building = await tx.propertywareBuilding.create({ data: { ...row, appClientId: client.id }, select: PROPERTY_SELECT });
      return created(building, client);
    });
  } catch (error) {
    const first = twice(error) ? await alreadySaved(prisma, user.organizationId, input.requestKey) : null;
    if (first) return first;
    throw error;
  }
}
