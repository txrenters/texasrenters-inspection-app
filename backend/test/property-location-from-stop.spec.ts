import { Prisma } from '@prisma/client';

import { PropertyGeocodingService } from '../src/admin/property-geocoding.service';

/**
 * "Use this stop as the property's location" (the canvas the office approved
 * on 2026-12-10): a visit marked done while the technician stood still at a
 * place the day could not name, at a property with no location on file.
 */
describe('a property placed where a technician stood', () => {
  const user = { id: 'user-1', organizationId: 'org-1', email: 'office@example.test', role: 'ADMIN' } as never;

  function build({ stop = true, geofence = null as null | { enterRadiusMeters: number; exitRadiusMeters: number } } = {}) {
    const upsert = jest.fn().mockResolvedValue({ buildingId: 'b-1' });
    const audit = jest.fn().mockResolvedValue({});
    const recompute = jest.fn().mockResolvedValue(null);
    const prisma = {
      timeSegment: {
        findFirst: jest.fn().mockResolvedValue(
          stop
            ? {
                id: 'seg-1',
                technicianId: 'tech-1',
                startedAt: new Date('2026-12-01T20:48:00.000Z'),
                placeLatitude: new Prisma.Decimal('29.761234'),
                placeLongitude: new Prisma.Decimal('-95.361234'),
              }
            : null,
        ),
      },
      propertywareBuilding: { findFirst: jest.fn().mockResolvedValue({ id: 'b-1', geofence }) },
      propertyGeofence: { upsert },
      auditLog: { create: audit },
    };
    const service = new PropertyGeocodingService(prisma as never, { recomputeDayAutomatically: recompute } as never);
    return { service, prisma, upsert, audit, recompute };
  }

  it('takes the stop’s own position, keeps the default circle, audits it and reads the day again', async () => {
    const { service, prisma, upsert, audit, recompute } = build();

    await expect(service.locateFromStop(user, 'b-1', 'seg-1')).resolves.toEqual({
      located: true,
      technicianId: 'tech-1',
      day: '2026-12-01',
    });
    // Only a stop of this organisation's.
    expect(prisma.timeSegment.findFirst.mock.calls[0][0].where).toEqual({
      id: 'seg-1',
      organizationId: 'org-1',
      category: 'STOP',
    });
    const written = upsert.mock.calls[0][0].create;
    expect(written).toMatchObject({ buildingId: 'b-1', enterRadiusMeters: 20, exitRadiusMeters: 30 });
    expect(String(written.latitude)).toBe('29.761234');
    expect(audit.mock.calls[0][0].data).toMatchObject({
      action: 'PROPERTY_LOCATION_FROM_STOP',
      entityId: 'b-1',
      metadata: { segmentId: 'seg-1', technicianId: 'tech-1' },
    });
    expect(recompute).toHaveBeenCalledWith('org-1', 'tech-1', '2026-12-01');
  });

  it('keeps a circle somebody already set', async () => {
    const { service, upsert } = build({ geofence: { enterRadiusMeters: 40, exitRadiusMeters: 60 } });

    await service.locateFromStop(user, 'b-1', 'seg-1');

    expect(upsert.mock.calls[0][0].update).toMatchObject({ enterRadiusMeters: 40, exitRadiusMeters: 60 });
  });

  it('writes nothing for a stop it cannot find', async () => {
    const { service, upsert, audit } = build({ stop: false });

    await expect(service.locateFromStop(user, 'b-1', 'seg-x')).rejects.toMatchObject({ status: 404 });
    expect(upsert).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});
