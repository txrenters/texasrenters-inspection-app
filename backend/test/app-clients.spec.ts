import { Prisma } from '@prisma/client';

import { addClientAddress, clientOfProperty, createClientWithAddress, listClients } from '../src/admin/app-clients';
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
} = {}) {
  const buildingCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'building-1',
    lastSyncedAt: new Date('2026-12-17T00:00:00Z'),
    addressLine2: null,
    ...data,
    latitude: data.latitude ?? null,
    appClient: client,
  }));
  const clientCreate = jest.fn(async ({ data }: { data: { name: string } }) => ({ id: CLIENT, name: data.name }));
  const prisma = {
    propertywareBuilding: {
      // The first read asks whether this form was saved before; the second, whether the address is here already.
      findFirst: jest.fn(async ({ where }: { where: { externalId?: string } }) => (where.externalId ? saved : same)),
      count: jest.fn().mockResolvedValue(today),
      create: buildingCreate,
    },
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

  it('refuses a client with no name, an address with no street, and an email that is not one', async () => {
    const { db, prisma } = build();
    const geocode = jest.fn();
    await expect(createClientWithAddress(db, USER, { requestKey: KEY, address: ADDRESS }, geocode)).rejects.toMatchObject({
      code: 'CLIENT_INVALID',
      message: 'Enter a first name, a last name or a company name.',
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
