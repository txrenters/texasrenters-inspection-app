import { ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@texasrenters/shared';

import { AdminController } from '../src/admin/admin.controller';
import { PropertyListQueryDto } from '../src/admin/admin.dto';
import { AdminService } from '../src/admin/admin.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * "Properties & addresses" (the office, 2026-12-30): the homes in one list, the
 * stores, offices and other addresses in the other. Everything that searches
 * for a place to book at still finds both.
 */

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
} as AuthenticatedUser;

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const asQuery = (query: Record<string, string>): Promise<PropertyListQueryDto> => pipe.transform(query, { type: 'query', metatype: PropertyListQueryDto });

/** What a request from the console becomes in the database, through the pipe `main.ts` sets up. */
async function whereOf(query: Record<string, string>) {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const service = new AdminService({ propertywareBuilding: { findMany, count } } as never, {} as never);
  await service.properties(user, await asQuery(query));
  const { where, select } = findMany.mock.calls[0][0];
  // The count over the tab is of the rows under it.
  expect(count.mock.calls[0][0].where).toEqual(where);
  return { where, select };
}

describe('the two lists', () => {
  it('keeps the stores and offices out of the homes, and the demo homes in', async () => {
    const { where } = await whereOf({ directory: 'HOMES', active: 'true' });
    expect(where.sourceSystem).toEqual({ not: 'client' });
    expect(where.organizationId).toBe(user.organizationId);
  });

  it('lists only the addresses made in this app, of one type where a tab is open, with the search kept', async () => {
    const all = await whereOf({ directory: 'PLACES' });
    expect(all.where.sourceSystem).toBe('client');
    expect(all.where).not.toHaveProperty('placeKind');
    expect(all.select.placeKind).toBe(true);

    const stores = await whereOf({ directory: 'PLACES', placeKind: 'STORE', search: 'depot' });
    expect(stores.where).toMatchObject({ sourceSystem: 'client', placeKind: 'STORE', organizationId: user.organizationId });
    expect(JSON.stringify(stores.where)).toContain('depot');
  });

  it('searches both where neither is named, as the Schedule’s box and the pickers do', async () => {
    const { where } = await whereOf({ search: 'depot' });
    expect(where).not.toHaveProperty('sourceSystem');
    expect(where).not.toHaveProperty('placeKind');
  });

  it('refuses a list or a type there is not', async () => {
    await expect(asQuery({ directory: 'EVERYTHING' })).rejects.toThrow();
    await expect(asQuery({ placeKind: 'WAREHOUSE' })).rejects.toThrow();
  });
});

describe('who may rename an address or change its type', () => {
  const allowed = (permissions: AuthenticatedUser['permissions']) => {
    const person = { ...user, displayName: 'Invented Person', roles: [UserRole.INSPECTION_TECHNICIAN], permissions, principalType: 'USER' } as AuthenticatedUser;
    return new PermissionsGuard(new Reflector()).canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user: person }) }),
      getHandler: () => AdminController.prototype.editPlace,
      getClass: () => AdminController,
    } as never);
  };

  it('is whoever may make one, not everybody who may read the list', () => {
    expect(allowed(['inspections:manage'])).toBe(true);
    expect(() => allowed(['properties:read'])).toThrow();
  });
});

describe('an edit', () => {
  it('is written to the audit log, with the name and type it was given', async () => {
    const row = {
      id: 'building-1',
      externalId: 'client-address-x',
      name: 'Sample Depot',
      addressLine1: '1 Sample Rd',
      sourceSystem: 'client',
      placeKind: 'STORE',
      appClientId: null,
      appClient: null,
      isActive: true,
      lastSyncedAt: new Date('2026-12-30T00:00:00Z'),
      latitude: null,
      longitude: null,
      geofence: null,
    };
    const create = jest.fn().mockResolvedValue({});
    const prisma = {
      propertywareBuilding: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn().mockResolvedValue(row) },
      auditLog: { create },
    };
    const service = new AdminService(prisma as never, {} as never);
    await service.editPlace(user, 'building-1', { name: 'Sample Depot', placeKind: 'STORE' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data).toMatchObject({
      organizationId: user.organizationId,
      action: 'client.address_edited',
      entityId: 'building-1',
      metadata: expect.objectContaining({ name: 'Sample Depot', placeKind: 'STORE' }),
    });
  });
});
