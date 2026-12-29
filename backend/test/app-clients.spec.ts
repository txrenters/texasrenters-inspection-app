import { Prisma } from '@prisma/client';

import {
  addClientAddress,
  addClientToAddress,
  clientOfProperty,
  createClientWithAddress,
  createFromJobberAddress,
  editPlace,
  listClients,
  listJobberAddresses,
} from '../src/admin/app-clients';
import type { PrismaService } from '../src/common/prisma.service';

/**
 * A client and the address work is done at, made in this app (the office,
 * 2026-12-17: "can we add a feature to add new client and their address the
 * same how as jobber works?"). The address is a place of its own source that
 * the Propertyware sync never touches, looked up once for the map. Every
 * name, number and address is invented.
 */

const ORG = '00000000-0000-4000-8000-000000000002';
const USER = { id: '00000000-0000-4000-8000-0000000000aa', organizationId: ORG, displayName: 'Office Person' };
const KEY = '11111111-1111-4111-8111-111111111111';
const CLIENT = '22222222-2222-4222-8222-222222222222';

const ADDRESS = { street1: '100  Sample Store Rd', street2: '', city: 'Katy', state: 'TX', postalCode: '77449' };
const FOUND = { latitude: 29.8, longitude: -95.7, precision: 'ROOFTOP' as const, matchedAddress: null, source: 'GOOGLE' };

function build({
  saved = null as Record<string, unknown> | null,
  same = null as { name: string } | null,
  today = 0,
  client = { id: CLIENT, name: 'Sample Supply Co' } as { id: string; name: string } | null,
  place = null as Record<string, unknown> | null,
  jobber = [] as Array<{ jobberId: string; address: string | null; payload: unknown }>,
  linked = [] as string[],
} = {}) {
  const buildingCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'building-1',
    lastSyncedAt: new Date('2026-12-17T00:00:00Z'),
    addressLine2: null,
    ...data,
    latitude: data.latitude ?? null,
    longitude: data.longitude ?? null,
    geofence: null,
    appClientId: data.appClientId ?? null,
    appClient: data.appClientId ? client : null,
  }));
  const clientCreate = jest.fn(async ({ data }: { data: { name: string } }) => ({ id: CLIENT, name: data.name }));
  const prisma = {
    propertywareBuilding: {
      // The first read asks whether this form was saved before; the second, whether the address is here already.
      findFirst: jest.fn(async ({ where }: { where: { externalId?: string; id?: string } }) => (where.externalId ? saved : where.id ? place : same)),
      count: jest.fn().mockResolvedValue(today),
      create: buildingCreate,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    jobberRecord: {
      findMany: jest.fn().mockResolvedValue(jobber),
      findFirst: jest.fn(async ({ where }: { where: { jobberId: string } }) => jobber.find((row) => row.jobberId === where.jobberId) ?? null),
    },
    jobberPropertyLink: { findMany: jest.fn().mockResolvedValue(linked.map((jobberPropertyId) => ({ jobberPropertyId }))) },
    appClient: {
      create: clientCreate,
      findFirst: jest.fn().mockResolvedValue(client),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run(prisma));
  return { prisma, db: prisma as unknown as PrismaService, buildingCreate, clientCreate };
}

describe('a client made in this app', () => {
  it('is saved with its address as a place of its own source, looked up once and put on the map', async () => {
    const { db, prisma, buildingCreate, clientCreate } = build();
    const geocode = jest.fn().mockResolvedValue(FOUND);

    const made = await createClientWithAddress(
      db,
      USER,
      { requestKey: KEY, companyName: ' Sample Supply Co ', phone: '555-010-0100', address: ADDRESS },
      geocode,
    );

    expect(geocode).toHaveBeenCalledTimes(1);
    // The double space typed in the street is not part of what is looked up or kept.
    expect(geocode).toHaveBeenCalledWith('100 Sample Store Rd, Katy, TX 77449');
    expect(clientCreate.mock.calls[0]![0].data).toMatchObject({
      organizationId: ORG,
      requestKey: KEY,
      name: 'Sample Supply Co',
      companyName: 'Sample Supply Co',
      phone: '555-010-0100',
      createdById: USER.id,
    });
    expect(buildingCreate.mock.calls[0]![0].data).toMatchObject({
      organizationId: ORG,
      // Not "propertyware": the sync reads and deactivates only its own.
      sourceSystem: 'client',
      externalId: `client-address-${KEY}`,
      name: 'Sample Supply Co',
      addressLine1: '100 Sample Store Rd',
      city: 'Katy',
      postalCode: '77449',
      appClientId: CLIENT,
      latitude: 29.8,
      longitude: -95.7,
      geocodedFor: '100 Sample Store Rd, Katy, TX 77449',
      geocodeSource: 'GOOGLE',
    });
    expect(made).toMatchObject({ client: { id: CLIENT, name: 'Sample Supply Co' }, property: { id: 'building-1', sourceSystem: 'client' }, onMap: true });
    // Both rows in one transaction: a client is never left with no address.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('is saved without a pin where the address cannot be found or the geocoder fails, and says so', async () => {
    for (const geocode of [jest.fn().mockResolvedValue(null), jest.fn().mockRejectedValue(new Error('down'))]) {
      const { db, buildingCreate } = build();
      const made = await createClientWithAddress(db, USER, { requestKey: KEY, firstName: 'Sample', lastName: 'Person', address: ADDRESS }, geocode);
      expect(made.onMap).toBe(false);
      const row = buildingCreate.mock.calls[0]![0].data;
      expect(row.name).toBe('Sample Person');
      // No coordinate and no `geocodedFor`: the hourly pass takes it from there.
      expect(row.latitude).toBeUndefined();
      expect(row.geocodedFor).toBeUndefined();
    }
  });

  it('answers a second Save of the same form with what the first made: no lookup, no second row', async () => {
    const { db, buildingCreate, clientCreate } = build({
      saved: {
        id: 'building-1',
        externalId: `client-address-${KEY}`,
        name: 'Sample Supply Co',
        addressLine1: '100 Sample Store Rd',
        addressLine2: null,
        city: 'Katy',
        state: 'TX',
        postalCode: '77449',
        sourceSystem: 'client',
        isActive: true,
        lastSyncedAt: new Date('2026-12-17T00:00:00Z'),
        latitude: new Prisma.Decimal(29.8),
        longitude: new Prisma.Decimal(-95.7),
        geofence: null,
        appClient: { id: CLIENT, name: 'Sample Supply Co' },
      },
    });
    const geocode = jest.fn();
    const made = await createClientWithAddress(db, USER, { requestKey: KEY, companyName: 'Sample Supply Co', address: ADDRESS }, geocode);
    expect(made).toMatchObject({ property: { id: 'building-1' }, onMap: true });
    expect(geocode).not.toHaveBeenCalled();
    expect(clientCreate).not.toHaveBeenCalled();
    expect(buildingCreate).not.toHaveBeenCalled();
  });

  it('refuses an address already here, naming the place, before any lookup', async () => {
    const { db, prisma, clientCreate } = build({ same: { name: '100 Sample Store Rd' } });
    const geocode = jest.fn();
    await expect(
      createClientWithAddress(db, USER, { requestKey: KEY, companyName: 'Sample Supply Co', address: ADDRESS }, geocode),
    ).rejects.toMatchObject({ code: 'CLIENT_ADDRESS_EXISTS', message: expect.stringContaining('100 Sample Store Rd') });
    expect(prisma.propertywareBuilding.findFirst.mock.calls[1]![0].where).toMatchObject({ organizationId: ORG, isActive: true });
    expect(geocode).not.toHaveBeenCalled();
    expect(clientCreate).not.toHaveBeenCalled();
  });

  it('stops at a day’s worth of new addresses, before any lookup', async () => {
    const { db } = build({ today: 100 });
    const geocode = jest.fn();
    await expect(
      createClientWithAddress(db, USER, { requestKey: KEY, companyName: 'Sample Supply Co', address: ADDRESS }, geocode),
    ).rejects.toMatchObject({ code: 'CLIENT_ADDRESS_LIMIT_REACHED' });
    expect(geocode).not.toHaveBeenCalled();
  });

  // The office, 2026-12-17: "finding a address first, then there is address and without client, then we can add client".
  it('saves an address by itself where no client is named: no client row, and named by its street', async () => {
    const { db, prisma, buildingCreate, clientCreate } = build();
    const made = await createClientWithAddress(db, USER, { requestKey: KEY, address: ADDRESS }, jest.fn().mockResolvedValue(FOUND));
    expect(clientCreate).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const row = buildingCreate.mock.calls[0]![0].data;
    expect(row).toMatchObject({ sourceSystem: 'client', name: '100 Sample Store Rd', latitude: 29.8 });
    expect(row.appClientId).toBeUndefined();
    expect(made).toMatchObject({ client: null, property: { appClientId: null }, onMap: true });
  });

  it('refuses a phone with nobody to belong to, an address with no street, and an email that is not one', async () => {
    const { db, prisma } = build();
    const geocode = jest.fn();
    await expect(createClientWithAddress(db, USER, { requestKey: KEY, phone: '555-010-0100', address: ADDRESS }, geocode)).rejects.toMatchObject({
      code: 'CLIENT_INVALID',
      message: expect.stringContaining('Enter a first name, a last name or a company name'),
    });
    await expect(
      createClientWithAddress(db, USER, { requestKey: KEY, companyName: 'Sample', address: { ...ADDRESS, street1: ' ' } }, geocode),
    ).rejects.toMatchObject({ code: 'CLIENT_INVALID', message: 'Enter the street.' });
    await expect(
      createClientWithAddress(db, USER, { requestKey: KEY, companyName: 'Sample', email: 'nope', address: ADDRESS }, geocode),
    ).rejects.toMatchObject({ code: 'CLIENT_INVALID' });
    expect(prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
    expect(geocode).not.toHaveBeenCalled();
  });
});

// The office, 2026-12-30: "add other addresses like our office address, our store address like home depot with auto detect".
describe('a store, an office or another address', () => {
  const save = async (over: Record<string, unknown>) => {
    const { db, buildingCreate, clientCreate } = build();
    const geocode = jest.fn().mockResolvedValue(FOUND);
    const made = await createClientWithAddress(db, USER, { requestKey: KEY, address: ADDRESS, ...over }, geocode);
    return { made, row: buildingCreate.mock.calls[0]![0].data, clientCreate, geocode };
  };

  it('is saved under its own name with no client, and told to be a store from that name', async () => {
    const { made, row, clientCreate, geocode } = await save({ placeName: '  The  Home Depot ' });
    expect(row).toMatchObject({ name: 'The Home Depot', placeKind: 'STORE', sourceSystem: 'client', organizationId: ORG });
    expect(clientCreate).not.toHaveBeenCalled();
    expect(made).toMatchObject({ client: null, property: { name: 'The Home Depot', placeKind: 'STORE' }, onMap: true });
    // The one lookup every new address has; the type costs none.
    expect(geocode).toHaveBeenCalledTimes(1);
  });

  it('is what somebody said it is, over what its name says', async () => {
    expect((await save({ placeName: 'The Home Depot', placeKind: 'OFFICE' })).row.placeKind).toBe('OFFICE');
    await expect(save({ placeName: 'The Home Depot', placeKind: 'WAREHOUSE' })).rejects.toMatchObject({ code: 'CLIENT_INVALID' });
  });

  it('has a type however it was made: from the Schedule’s window, a client’s is told from the client’s name', async () => {
    expect((await save({ companyName: 'Sample Supply Co' })).row).toMatchObject({ name: 'Sample Supply Co', placeKind: 'STORE' });
    expect((await save({ firstName: 'Sample', lastName: 'Person' })).row.placeKind).toBe('OTHER');
    // Named by its street, "Sample Store Rd" is no store.
    expect((await save({})).row).toMatchObject({ name: '100 Sample Store Rd', placeKind: 'OTHER' });
  });

  it('keeps its own name when a client is added to it', async () => {
    const { db, prisma } = build({ place: { ...PLACE, name: 'The Home Depot', placeKind: 'STORE' } });
    await addClientToAddress(db, USER, 'building-1', { requestKey: KEY, firstName: 'Sample', lastName: 'Person' });
    expect(prisma.propertywareBuilding.updateMany.mock.calls[0]![0].data).toEqual({ appClientId: CLIENT, name: 'The Home Depot' });
  });

  it('can be renamed and given another type, and nothing else of it changes or is looked up', async () => {
    const { db, prisma } = build({ place: { ...PLACE, name: 'Sample Depot', placeKind: 'OFFICE' } });
    const made = await editPlace(db, USER, 'building-1', { name: ' Sample  Depot ', placeKind: 'OFFICE', organizationId: 'another', addressLine1: '1 Else St' });
    expect(prisma.propertywareBuilding.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.propertywareBuilding.updateMany).toHaveBeenCalledWith({
      // Only one made here, of the caller's organization: a home's name is Propertyware's.
      where: { id: 'building-1', organizationId: ORG, sourceSystem: 'client' },
      data: { name: 'Sample Depot', placeKind: 'OFFICE' },
    });
    expect(made.property).toMatchObject({ id: 'building-1', name: 'Sample Depot', placeKind: 'OFFICE' });
  });

  it('is not renamed when it is a home from Propertyware or another organization’s, or to nothing', async () => {
    const other = build({ place: PLACE });
    other.prisma.propertywareBuilding.updateMany.mockResolvedValue({ count: 0 });
    await expect(editPlace(other.db, USER, 'building-9', { name: 'Mine', placeKind: 'STORE' })).rejects.toMatchObject({ code: 'CLIENT_ADDRESS_NOT_FOUND' });
    expect(other.prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();

    for (const body of [{ name: '  ', placeKind: 'STORE' }, { name: 'Mine', placeKind: 'HOME' }, { name: 'Mine' }, null]) {
      const { db, prisma } = build({ place: PLACE });
      await expect(editPlace(db, USER, 'building-1', body)).rejects.toMatchObject({ code: 'PLACE_INVALID' });
      expect(prisma.propertywareBuilding.updateMany).not.toHaveBeenCalled();
    }
  });
});

describe('another address for a client', () => {
  it('is added to a client of the caller’s organization, named as the client', async () => {
    const { db, prisma, buildingCreate } = build();
    const made = await addClientAddress(db, USER, CLIENT, { requestKey: KEY, address: ADDRESS }, jest.fn().mockResolvedValue(FOUND));
    expect(prisma.appClient.findFirst.mock.calls[0]![0].where).toEqual({ id: CLIENT, organizationId: ORG });
    expect(buildingCreate.mock.calls[0]![0].data).toMatchObject({ appClientId: CLIENT, name: 'Sample Supply Co', sourceSystem: 'client' });
    expect(made.onMap).toBe(true);
  });

  it('refuses a client that is not the caller’s organization’s, before any lookup or write', async () => {
    const { db, buildingCreate } = build({ client: null });
    const geocode = jest.fn();
    await expect(addClientAddress(db, USER, CLIENT, { requestKey: KEY, address: ADDRESS }, geocode)).rejects.toMatchObject({ code: 'CLIENT_NOT_FOUND' });
    expect(geocode).not.toHaveBeenCalled();
    expect(buildingCreate).not.toHaveBeenCalled();
  });
});

describe('reading clients', () => {
  it('lists the caller’s organization’s, twenty at most, searched by name, phone, email or address', async () => {
    const { db, prisma } = build();
    prisma.appClient.findMany.mockResolvedValue([
      {
        id: CLIENT,
        name: 'Sample Supply Co',
        phone: null,
        email: null,
        buildings: [{ id: 'building-1', addressLine1: '100 Sample Store Rd', addressLine2: null, city: 'Katy', state: 'TX', postalCode: '77449' }],
      },
    ]);
    await expect(listClients(db, ORG, ' sample ')).resolves.toEqual([
      { id: CLIENT, name: 'Sample Supply Co', phone: null, email: null, properties: [{ id: 'building-1', address: '100 Sample Store Rd, Katy, TX 77449' }] },
    ]);
    const asked = prisma.appClient.findMany.mock.calls[0]![0];
    expect(asked.where.organizationId).toBe(ORG);
    expect(asked.where.OR[0]).toEqual({ name: { contains: 'sample', mode: 'insensitive' } });
    expect(asked.take).toBe(20);
  });

  it('gives an address’s client with its other contacts and billing address, within the organization', async () => {
    const { db, prisma } = build();
    prisma.appClient.findFirst.mockResolvedValue({
      id: CLIENT,
      name: 'Sample Supply Co',
      phone: '555-010-0100',
      email: null,
      buildings: [],
      title: null,
      firstName: null,
      lastName: null,
      companyName: 'Sample Supply Co',
      leadSource: 'Referral',
      contacts: [{ name: 'Desk', phone: '555-010-0101', email: null }, { name: null, phone: null, email: null }, 'junk'],
      billingAddress: { street1: '1 Billing Way', street2: '', city: 'Houston', state: 'TX', postalCode: '77001' },
    });
    await expect(clientOfProperty(db, ORG, 'building-1')).resolves.toMatchObject({
      name: 'Sample Supply Co',
      leadSource: 'Referral',
      contacts: [{ name: 'Desk', phone: '555-010-0101', email: null }],
      billingAddress: '1 Billing Way, Houston, TX 77001',
    });
    expect(prisma.appClient.findFirst.mock.calls[0]![0].where).toEqual({
      organizationId: ORG,
      buildings: { some: { id: 'building-1', organizationId: ORG } },
    });
  });
});

const PLACE = {
  id: 'building-1',
  externalId: `client-address-${KEY}`,
  name: '100 Sample Store Rd',
  addressLine1: '100 Sample Store Rd',
  addressLine2: null,
  city: 'Katy',
  state: 'TX',
  postalCode: '77449',
  sourceSystem: 'client',
  appClientId: null,
  isActive: true,
  lastSyncedAt: new Date('2026-12-17T00:00:00Z'),
  latitude: new Prisma.Decimal(29.8),
  longitude: new Prisma.Decimal(-95.7),
  geofence: null,
  appClient: null,
};

describe('a client added to an address that has none', () => {
  it('is made and tied to the address, which takes its name, with nothing looked up', async () => {
    const { db, prisma, clientCreate } = build({ place: PLACE });
    const made = await addClientToAddress(db, USER, 'building-1', { requestKey: KEY, firstName: 'Sample', lastName: 'Person', phone: '555-010-0100' });
    // Only an address made here, of the caller's organization.
    expect(prisma.propertywareBuilding.findFirst.mock.calls[0]![0].where).toEqual({ id: 'building-1', organizationId: ORG, sourceSystem: 'client' });
    expect(clientCreate.mock.calls[0]![0].data).toMatchObject({ name: 'Sample Person', phone: '555-010-0100', organizationId: ORG });
    // Only while it still has none.
    expect(prisma.propertywareBuilding.updateMany.mock.calls[0]![0]).toEqual({
      where: { id: 'building-1', organizationId: ORG, appClientId: null },
      data: { appClientId: CLIENT, name: 'Sample Person' },
    });
    expect(made).toMatchObject({ client: { id: CLIENT }, property: { id: 'building-1', name: 'Sample Person', appClientId: CLIENT }, onMap: true });
  });

  it('refuses a home from Propertyware or another organization’s address, an address that has a client, and a client with no name', async () => {
    const none = build({ place: null });
    await expect(addClientToAddress(none.db, USER, 'building-1', { requestKey: KEY, companyName: 'Sample' })).rejects.toMatchObject({ code: 'CLIENT_ADDRESS_NOT_FOUND' });
    expect(none.clientCreate).not.toHaveBeenCalled();

    const has = build({ place: { ...PLACE, appClientId: CLIENT, appClient: { id: CLIENT, name: 'Sample Supply Co' } } });
    has.prisma.appClient.findFirst.mockResolvedValue(null);
    await expect(addClientToAddress(has.db, USER, 'building-1', { requestKey: KEY, companyName: 'Other' })).rejects.toMatchObject({
      code: 'CLIENT_ADDRESS_HAS_CLIENT',
      message: expect.stringContaining('Sample Supply Co'),
    });
    expect(has.clientCreate).not.toHaveBeenCalled();

    const blank = build({ place: PLACE });
    await expect(addClientToAddress(blank.db, USER, 'building-1', { requestKey: KEY })).rejects.toMatchObject({ code: 'CLIENT_INVALID' });
    expect(blank.prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
  });
});

const JOBBER_PLACE = {
  jobberId: 'jobber-property-1',
  address: '200 Sample Depot Ln, Katy, TX 77449',
  payload: {
    id: 'jobber-property-1',
    address: { street1: '200 Sample Depot Ln', street2: null, city: 'Katy', province: 'TX', postalCode: '77449' },
    client: { id: 'jobber-client-1', name: 'Sample Depot' },
  },
};

describe('addresses saved in Jobber', () => {
  it('are searched in this app’s copy, without the ones already a place here, and not for less than three characters', async () => {
    const { db, prisma } = build({ jobber: [JOBBER_PLACE, { ...JOBBER_PLACE, jobberId: 'jobber-property-2', address: '201 Sample Depot Ln, Katy, TX 77449' }], linked: ['jobber-property-2'] });
    await expect(listJobberAddresses(db, ORG, 'sample depot')).resolves.toEqual([
      { jobberPropertyId: 'jobber-property-1', clientName: 'Sample Depot', address: '200 Sample Depot Ln, Katy, TX 77449' },
    ]);
    expect(prisma.jobberRecord.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: ORG, kind: 'PROPERTY', deletedInJobberAt: null });
    expect(prisma.jobberPropertyLink.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: ORG, status: 'LINKED' });

    await expect(listJobberAddresses(db, ORG, 'sa')).resolves.toEqual([]);
    expect(prisma.jobberRecord.findMany).toHaveBeenCalledTimes(1);
  });

  it('are looked for word by word, as Jobber reads a search: "6850 n fry" asks for 6850, n and fry, not the three as one run', async () => {
    const { db, prisma } = build({ jobber: [{ ...JOBBER_PLACE, address: '6850 North Sample Road, Houston, TX 77084' }] });
    await listJobberAddresses(db, ORG, '  6850 N  sample, ');
    expect(prisma.jobberRecord.findMany.mock.calls[0]![0].where.AND).toEqual([
      { OR: [{ address: { contains: '6850', mode: 'insensitive' } }] },
      { OR: [{ address: { contains: 'north', mode: 'insensitive' } }, { address: { contains: 'n', mode: 'insensitive' } }] },
      { OR: [{ address: { contains: 'sample', mode: 'insensitive' } }] },
    ]);
    expect(prisma.jobberRecord.findMany.mock.calls[0]![0].where.address).toBeUndefined();
  });

  it('become a place here with the Jobber client’s name as the client, looked up once', async () => {
    const { db, prisma, buildingCreate, clientCreate } = build({ jobber: [JOBBER_PLACE] });
    prisma.appClient.findFirst.mockResolvedValue(null);
    const geocode = jest.fn().mockResolvedValue(FOUND);
    const made = await createFromJobberAddress(db, USER, { requestKey: KEY, jobberPropertyId: 'jobber-property-1' }, geocode);
    expect(prisma.jobberRecord.findFirst.mock.calls[0]![0].where).toEqual({ organizationId: ORG, kind: 'PROPERTY', jobberId: 'jobber-property-1' });
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(clientCreate.mock.calls[0]![0].data).toMatchObject({ name: 'Sample Depot', companyName: 'Sample Depot', leadSource: 'Jobber' });
    expect(buildingCreate.mock.calls[0]![0].data).toMatchObject({ sourceSystem: 'client', name: 'Sample Depot', addressLine1: '200 Sample Depot Ln', state: 'TX', appClientId: CLIENT });
    expect(made.onMap).toBe(true);
  });

  it('give the place already here at that address, with nothing written or looked up', async () => {
    const { db, buildingCreate, clientCreate } = build({ jobber: [JOBBER_PLACE], same: { ...PLACE, id: 'building-9' } as never });
    const geocode = jest.fn();
    const made = await createFromJobberAddress(db, USER, { requestKey: KEY, jobberPropertyId: 'jobber-property-1' }, geocode);
    expect(made.property.id).toBe('building-9');
    expect(geocode).not.toHaveBeenCalled();
    expect(buildingCreate).not.toHaveBeenCalled();
    expect(clientCreate).not.toHaveBeenCalled();
  });

  // The office gives a new address its place by hand, when no lookup knows it (2026-12-28).
  it('say the place already here is on the map where only the office placed it, and not where nobody did', async () => {
    const none = { latitude: null, longitude: null };
    const byHand = { latitude: new Prisma.Decimal(29.81), longitude: new Prisma.Decimal(-95.71) };
    for (const [geofence, onMap] of [[byHand, true], [none, false], [null, false]] as const) {
      const { db } = build({ jobber: [JOBBER_PLACE], same: { ...PLACE, ...none, geofence } as never });
      const made = await createFromJobberAddress(db, USER, { requestKey: KEY, jobberPropertyId: 'jobber-property-1' }, jest.fn());
      expect(made.onMap).toBe(onMap);
    }
  });

  it('are refused where the copy has no such address, or holds it without a street or city', async () => {
    const { db } = build({ jobber: [{ ...JOBBER_PLACE, payload: { address: { street1: '200 Sample Depot Ln' } } }] });
    const geocode = jest.fn();
    await expect(createFromJobberAddress(db, USER, { requestKey: KEY, jobberPropertyId: 'nope' }, geocode)).rejects.toMatchObject({ code: 'JOBBER_ADDRESS_NOT_FOUND' });
    await expect(createFromJobberAddress(db, USER, { requestKey: KEY, jobberPropertyId: 'jobber-property-1' }, geocode)).rejects.toMatchObject({ code: 'JOBBER_ADDRESS_INCOMPLETE' });
    expect(geocode).not.toHaveBeenCalled();
  });
});
