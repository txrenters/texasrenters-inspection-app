import { Prisma } from '@prisma/client';
import {
  CLIENT_ADDRESSES_PER_DAY,
  CLIENT_PROPERTY_SOURCE_SYSTEM,
  clientDisplayName,
  geocodableAddress,
  newClientAddressSchema,
  newClientSchema,
  type AppClient,
  type AppClientContact,
  type AppClientSummary,
  type CreatedClientProperty,
} from '@texasrenters/shared';
import type { z } from 'zod';

import { ApplicationError } from '../common/errors';
import type { PrismaService } from '../common/prisma.service';
import type { GeocodeAnswer } from './property-geocoding.service';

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
  isActive: true,
  lastSyncedAt: true,
  latitude: true,
  appClient: { select: { id: true, name: true } },
} satisfies Prisma.PropertywareBuildingSelect;
type PropertyRow = Prisma.PropertywareBuildingGetPayload<{ select: typeof PROPERTY_SELECT }>;

function created(row: PropertyRow, client: { id: string; name: string }): CreatedClientProperty {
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
      isActive: row.isActive,
      lastSyncedAt: row.lastSyncedAt.toISOString(),
      portfolio: null,
    },
    onMap: row.latitude !== null,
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
  return row?.appClient ? created(row, row.appClient) : null;
}

/**
 * Refuses an address this organization already has a place for, and a day's
 * worth past the cap, before anything is looked up or written.
 *
 * The same street and ZIP as an active place is the same place: a second row
 * for it would be two cards for one door in every search, and a second lookup.
 * The message names the one that is there, so it can be chosen instead.
 */
async function refuseDuplicateOrTooMany(prisma: PrismaService, organizationId: string, address: Address) {
  const zip = address.postalCode.split('-')[0]!;
  const same = await prisma.propertywareBuilding.findFirst({
    where: {
      organizationId,
      isActive: true,
      addressLine1: { equals: address.street1, mode: 'insensitive' },
      postalCode: { startsWith: zip },
      ...(address.street2 ? { addressLine2: { equals: address.street2, mode: 'insensitive' } } : {}),
    },
    select: { name: true },
  });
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
async function addressRow(organizationId: string, clientName: string, requestKey: string, address: Address, geocode: Geocode) {
  const parts = { addressLine1: address.street1, city: address.city, state: address.state, postalCode: address.postalCode };
  const asked = geocodableAddress(parts);
  // A geocoder that fails is no reason to lose what was typed: the place is saved without a pin.
  const answer = await geocode(asked).catch(() => null);
  return {
    organizationId,
    sourceSystem: CLIENT_PROPERTY_SOURCE_SYSTEM,
    externalId: externalIdOf(requestKey),
    name: clientName,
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

const twice = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** "New client": the client and the first address, written together or not at all. */
export async function createClientWithAddress(prisma: PrismaService, user: Who, body: unknown, geocode: Geocode): Promise<CreatedClientProperty> {
  const parsed = newClientSchema.safeParse(body ?? {});
  if (!parsed.success) invalid('CLIENT_INVALID', parsed.error);
  const input = parsed.data;
  const before = await alreadySaved(prisma, user.organizationId, input.requestKey);
  if (before) return before;
  await refuseDuplicateOrTooMany(prisma, user.organizationId, input.address);

  const name = clientDisplayName(input);
  const row = await addressRow(user.organizationId, name, input.requestKey, input.address, geocode);
  try {
    return await prisma.$transaction(async (tx) => {
      const client = await tx.appClient.create({
        data: {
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
        },
        select: { id: true, name: true },
      });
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
