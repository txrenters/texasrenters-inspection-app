import { ValidationPipe } from '@nestjs/common';
import { SEGMENT_DEFAULTS } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../common/auth';
import type { PrismaService } from '../common/prisma.service';
import { SetPropertyGeofenceDto } from './admin.dto';
import { PropertyGeocodingService, parseCensusResponse } from './property-geocoding.service';

/**
 * A real Census reply, trimmed to the fields that are read.
 *
 * `x` is longitude and `y` is latitude — the single most important thing about
 * this format, and the reason these tests exist at all.
 */
const HOUSTON_REPLY = {
  result: {
    addressMatches: [
      {
        matchedAddress: '10181 INVENTED HOLLOW LN, HOUSTON, TX, 77044',
        coordinates: { x: -95.18234, y: 29.87451 },
      },
    ],
  },
};

describe('parseCensusResponse', () => {
  it('reads x as longitude and y as latitude', () => {
    // Swapping these puts every Texas property in the Indian Ocean, and the
    // mistake is invisible until somebody opens the map.
    expect(parseCensusResponse(HOUSTON_REPLY)).toEqual({
      latitude: 29.87451,
      longitude: -95.18234,
      precision: 'INTERPOLATED',
      matchedAddress: '10181 INVENTED HOLLOW LN, HOUSTON, TX, 77044',
      // Which geocoder answered is now stored, because it is what tells a row
      // that has already been offered a rooftop lookup from one that has not.
      source: 'CENSUS',
    });
  });

  it('never claims rooftop precision', () => {
    // Census interpolates along a street segment. Recording that as ROOFTOP
    // would have the console draw a guess as though it were a survey.
    expect(parseCensusResponse(HOUSTON_REPLY)?.precision).toBe('INTERPOLATED');
  });

  it('returns null when the address matched nothing', () => {
    expect(parseCensusResponse({ result: { addressMatches: [] } })).toBeNull();
  });

  it('rejects the null island', () => {
    // 0,0 is in the Atlantic and is what a geocoder returns when it has
    // nothing. No US address is within a thousand miles of it.
    expect(
      parseCensusResponse({ result: { addressMatches: [{ coordinates: { x: 0, y: 0 } }] } }),
    ).toBeNull();
  });

  it('rejects coordinates outside the possible range', () => {
    expect(
      parseCensusResponse({ result: { addressMatches: [{ coordinates: { x: -95.1, y: 214 } }] } }),
    ).toBeNull();
  });

  it('survives a response shaped like nothing in particular', () => {
    // The service must not throw on a maintenance page or an HTML error body
    // served with a JSON content type.
    for (const body of [null, undefined, {}, { result: {} }, 'not json', { result: { addressMatches: 'x' } }])
      expect(parseCensusResponse(body)).toBeNull();
  });

  it('tolerates a match with no coordinates at all', () => {
    expect(parseCensusResponse({ result: { addressMatches: [{ matchedAddress: 'x' }] } })).toBeNull();
  });
});

/**
 * The circle the console draws, and the number behind it.
 *
 * `positions` stopped being only a list of pins the moment the hours started
 * being computed from a distance. What it says about a property is now the
 * rule a technician is paid by, so the two ways it can be quietly wrong -- a
 * radius that is not the one in force, and a centre that is not where the time
 * is measured -- are worth pinning.
 */
describe('positions', () => {
  const BUILDING = {
    id: 'b-1',
    name: 'Invented Hollow',
    addressLine1: '10181 Invented Hollow Ln',
    city: 'Houston',
    state: 'TX',
    postalCode: '77044',
    latitude: decimal(29.87451),
    longitude: decimal(-95.18234),
    geocodePrecision: 'ROOFTOP',
    geofence: null,
  };

  /** Prisma hands back `Decimal`; the contract is numbers. */
  function decimal(value: number) {
    return { toNumber: () => value };
  }

  // No `planning:read`: these are about the pin and its radius, not the
  // benefit-package facts a reader with that grant is also told.
  const USER = { organizationId: 'org-1', permissions: [] } as unknown as AuthenticatedUser;

  function serviceFor(rows: unknown[]) {
    const prisma = {
      propertywareBuilding: { findMany: jest.fn().mockResolvedValue(rows) },
      // Each property's zone comes from its tenancies (2026-10-01); none here.
      propertywareTenant: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;
    return new PropertyGeocodingService(prisma);
  }

  it('falls back to the default radius where the office has set none', async () => {
    const [position] = await serviceFor([BUILDING]).positions(USER);

    // Not null, and not zero. Every property has an answer, because a missing
    // radius drawn as nothing would read as "nowhere counts as on site".
    expect(position?.enterRadiusMeters).toBe(SEGMENT_DEFAULTS.enterRadiusMeters);
    expect(position?.exitRadiusMeters).toBe(SEGMENT_DEFAULTS.exitRadiusMeters);
    expect(position?.geofenceMoved).toBe(false);
  });

  it('uses the radius the office set instead of the default', async () => {
    const [position] = await serviceFor([
      {
        ...BUILDING,
        geofence: {
          latitude: null,
          longitude: null,
          enterRadiusMeters: 90,
          exitRadiusMeters: 120,
        },
      },
    ]).positions(USER);

    expect(position?.enterRadiusMeters).toBe(90);
    expect(position?.exitRadiusMeters).toBe(120);
  });

  /**
   * The correction winning over the lookup.
   *
   * Somebody stood at the property and moved the centre. Drawing the circle on
   * the geocoder's pin instead would show a boundary the hours are not
   * measured from — right where a technician disputes them.
   */
  it('draws on the centre the office moved it to, and says it was moved', async () => {
    const [position] = await serviceFor([
      {
        ...BUILDING,
        geofence: {
          latitude: decimal(29.875),
          longitude: decimal(-95.183),
          enterRadiusMeters: 40,
          exitRadiusMeters: 60,
        },
      },
    ]).positions(USER);

    expect(position?.latitude).toBe(29.875);
    expect(position?.longitude).toBe(-95.183);
    expect(position?.geofenceMoved).toBe(true);
  });

  /** Its address was never found, so before 2026-12-28 this property was on no map at all. */
  it('draws a property only the office has placed', async () => {
    const [position] = await serviceFor([
      {
        ...BUILDING,
        latitude: null,
        longitude: null,
        geocodePrecision: null,
        geofence: { latitude: decimal(29.875), longitude: decimal(-95.183), enterRadiusMeters: 40, exitRadiusMeters: 60 },
      },
    ]).positions(USER);

    expect(position).toMatchObject({ latitude: 29.875, longitude: -95.183, geofenceMoved: true });
  });

  /**
   * A half-written geofence is not a moved one.
   *
   * The radii can be set without ever touching the centre, which is the
   * ordinary case. Treating that row as moved would read a null coordinate as
   * a position and drop the property into the Atlantic at 0,0.
   */
  it('keeps the geocoded pin when only the radius was set', async () => {
    const [position] = await serviceFor([
      {
        ...BUILDING,
        geofence: {
          latitude: null,
          longitude: null,
          enterRadiusMeters: 90,
          exitRadiusMeters: 120,
        },
      },
    ]).positions(USER);

    expect(position?.latitude).toBe(29.87451);
    expect(position?.geofenceMoved).toBe(false);
  });
});

/**
 * Setting how close counts as being there.
 *
 * The table had no writer until now, so every property in the portfolio ran on
 * 40 m in / 60 m out whether that suited a suburban house or a forty-unit
 * complex. The number decides what a technician is paid, so what this refuses
 * matters as much as what it stores.
 */
describe('setting a property geofence', () => {
  const USER = { id: 'admin-1', organizationId: 'org-1', principalType: 'USER' } as AuthenticatedUser;

  function harness(building: unknown = { id: 'b-1' }) {
    const upsert = jest.fn().mockImplementation(({ create, update }) => {
      const data = update ?? create;
      return Promise.resolve({
        enterRadiusMeters: data.enterRadiusMeters,
        exitRadiusMeters: data.exitRadiusMeters,
        latitude: data.latitude == null ? null : { toNumber: () => data.latitude },
        longitude: data.longitude == null ? null : { toNumber: () => data.longitude },
      });
    });
    const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
    const auditCreate = jest.fn().mockResolvedValue({});
    const findFirst = jest.fn().mockResolvedValue(building);
    const bump = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      propertywareBuilding: { findFirst },
      // No row here holds a position, so there is none to keep.
      propertyGeofence: { upsert, updateMany: jest.fn().mockResolvedValue({ count: 0 }), deleteMany },
      auditLog: { create: auditCreate },
    } as unknown as PrismaService;
    const service = new PropertyGeocodingService(prisma, undefined, { bump } as never);
    return { service, upsert, deleteMany, auditCreate, findFirst, bump };
  }

  it('stores the distances the office chose', async () => {
    const { service, upsert } = harness();

    const result = await service.setGeofence(USER, 'b-1', {
      enterRadiusMeters: 120,
      exitRadiusMeters: 160,
    });

    expect(upsert.mock.calls[0]![0].create).toMatchObject({
      enterRadiusMeters: 120,
      exitRadiusMeters: 160,
      updatedById: 'admin-1',
    });
    expect(result).toMatchObject({ enterRadiusMeters: 120, geofenceMoved: false });
  });

  /**
   * The gap between the two is the hysteresis. Without it a technician near
   * the edge is clocked in and out on noise, and an hour on site becomes a
   * column of one-minute rows.
   */
  it('refuses a departure distance that is not larger than the arrival one', async () => {
    const { service, upsert } = harness();

    await expect(
      service.setGeofence(USER, 'b-1', { enterRadiusMeters: 60, exitRadiusMeters: 60 }),
    ).rejects.toThrow(/larger than the arrival distance/);
    expect(upsert).not.toHaveBeenCalled();
  });

  /** The office asked for 6 m; the handsets cannot measure it. */
  it('refuses a radius tighter than the handsets can measure', async () => {
    const { service } = harness();

    await expect(
      service.setGeofence(USER, 'b-1', { enterRadiusMeters: 6, exitRadiusMeters: 30 }),
    ).rejects.toThrow(/between 10 and 500/);
  });

  /**
   * Half a centre is not a position. Written through, a null longitude beside
   * a real latitude would read as "moved" and put the property at sea.
   */
  it('refuses half a centre', async () => {
    const { service } = harness();

    await expect(
      service.setGeofence(USER, 'b-1', {
        enterRadiusMeters: 40,
        exitRadiusMeters: 60,
        latitude: 29.76,
      }),
    ).rejects.toThrow(/both a latitude and a longitude/);
  });

  it('records a moved centre and says the centre moved', async () => {
    const { service, upsert } = harness();

    const result = await service.setGeofence(USER, 'b-1', {
      enterRadiusMeters: 40,
      exitRadiusMeters: 60,
      latitude: 29.76,
      longitude: -95.37,
    });

    expect(upsert.mock.calls[0]![0].create).toMatchObject({ latitude: 29.76, longitude: -95.37 });
    expect(result.geofenceMoved).toBe(true);
  });

  it('refuses a property in another organization', async () => {
    const { service, findFirst, upsert } = harness(null);

    await expect(
      service.setGeofence(USER, 'b-1', { enterRadiusMeters: 40, exitRadiusMeters: 60, latitude: 29.76, longitude: -95.37 }),
    ).rejects.toThrow(/was not found/);
    expect(findFirst.mock.calls[0]![0].where).toEqual({ id: 'b-1', organizationId: 'org-1' });
    expect(upsert).not.toHaveBeenCalled();
  });

  /** It decides what somebody is paid, so somebody's name is on it. */
  it('audits the distances and who set them', async () => {
    const { service, auditCreate } = harness();

    await service.setGeofence(USER, 'b-1', { enterRadiusMeters: 90, exitRadiusMeters: 120 });

    expect(auditCreate.mock.calls[0]![0].data).toMatchObject({
      action: 'PROPERTY_GEOFENCE_SET',
      actorUserId: 'admin-1',
      metadata: { enterRadiusMeters: 90, exitRadiusMeters: 120, centreMoved: false },
    });
  });

  /** The property's page is read from a cache kept for five minutes, and says where the property is. */
  it('has the property’s page read afresh', async () => {
    const { service, bump } = harness();

    await service.setGeofence(USER, 'b-1', { enterRadiusMeters: 40, exitRadiusMeters: 60, latitude: 29.76, longitude: -95.37 });

    expect(bump).toHaveBeenCalledWith('propertyDetails', 'org-1');
  });

  /**
   * Clearing deletes the row rather than writing the defaults into it, so
   * "nobody decided" and "somebody chose the default" stay different — a later
   * change to the default should move the first and leave the second.
   */
  it('clears back to the defaults by removing the row', async () => {
    const { service, deleteMany } = harness();

    const result = await service.clearGeofence(USER, 'b-1');

    expect(deleteMany).toHaveBeenCalled();
    expect(result).toEqual({
      enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
      exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
      geofenceMoved: false,
    });
  });
});

/**
 * The office's own word on where a property is (2026-12-28).
 *
 * Two new homes had no day in a whole quarter because no geocoder knew their
 * street. The centre is what every map, the Group maker and the planner read
 * first, so giving it is all it takes -- and losing it takes the property off
 * all of them again.
 */
describe('giving a property a position by hand', () => {
  const USER = { id: 'admin-1', organizationId: 'org-1', principalType: 'USER' } as AuthenticatedUser;
  const degrees = (value: number) => ({ toNumber: () => value });
  const FROM_ADDRESS = { latitude: degrees(29.8), longitude: degrees(-95.2) };
  const BY_OFFICE = { latitude: degrees(29.875), longitude: degrees(-95.183) };
  const DISTANCES = { enterRadiusMeters: 40, exitRadiusMeters: 60 };

  function harness(
    building: {
      sourceSystem?: string;
      latitude?: { toNumber: () => number } | null;
      longitude?: { toNumber: () => number } | null;
      geofence?: typeof BY_OFFICE | null;
    } = {},
  ) {
    const row = { id: 'b-1', sourceSystem: 'propertyware', latitude: null, longitude: null, geofence: null, ...building };
    const written = (value: number | null | undefined, held: unknown) =>
      value === undefined ? held : value === null ? null : degrees(value);
    const upsert = jest.fn().mockImplementation(({ update }) =>
      Promise.resolve({
        enterRadiusMeters: update.enterRadiusMeters,
        exitRadiusMeters: update.exitRadiusMeters,
        latitude: written(update.latitude, row.geofence?.latitude ?? null),
        longitude: written(update.longitude, row.geofence?.longitude ?? null),
      }),
    );
    const updateMany = jest.fn().mockResolvedValue({ count: row.geofence ? 1 : 0 });
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const audit = jest.fn().mockResolvedValue({});
    const prisma = {
      propertywareBuilding: { findFirst: jest.fn().mockResolvedValue(row) },
      propertyGeofence: { upsert, updateMany, deleteMany },
      auditLog: { create: audit },
    } as unknown as PrismaService;
    return { service: new PropertyGeocodingService(prisma), upsert, updateMany, deleteMany, audit };
  }

  it('audits who put it where, and where it was before', async () => {
    const { service, audit } = harness({ ...FROM_ADDRESS });

    await service.setGeofence(USER, 'b-1', { ...DISTANCES, latitude: 29.76, longitude: -95.37 });

    expect(audit.mock.calls[0]![0].data).toMatchObject({
      actorUserId: 'admin-1',
      organizationId: 'org-1',
      entityId: 'b-1',
      metadata: {
        centreMoved: true,
        positionFrom: { latitude: 29.8, longitude: -95.2 },
        positionTo: { latitude: 29.76, longitude: -95.37 },
      },
    });
  });

  it('refuses one outside Texas, saying what is wrong with it, and writes nothing', async () => {
    const { service, upsert, audit } = harness();

    await expect(
      service.setGeofence(USER, 'b-1', { ...DISTANCES, latitude: 29.76, longitude: 95.37 }),
    ).rejects.toThrow(/minus sign/);
    await expect(
      service.setGeofence(USER, 'b-1', { ...DISTANCES, latitude: 40.71, longitude: -74.01 }),
    ).rejects.toThrow(/outside Texas/);
    expect(upsert).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  /** "can i use my current location?" (2026-12-15), asked from outside Texas. */
  it('lets a demo property be wherever whoever is testing is', async () => {
    const { service } = harness({ sourceSystem: 'demo' });

    await expect(
      service.setGeofence(USER, 'b-1', { ...DISTANCES, latitude: 14.5995, longitude: 120.9842 }),
    ).resolves.toMatchObject({ geofenceMoved: true });
  });

  /**
   * The trap this replaced: the distances were saved without the centre, and
   * what was not sent was written as null. One change of an arrival distance
   * would have taken the property off the map again, with nothing said.
   */
  it('leaves it alone when only the distances are saved', async () => {
    const { service, upsert, audit } = harness({ geofence: BY_OFFICE });

    const result = await service.setGeofence(USER, 'b-1', { enterRadiusMeters: 90, exitRadiusMeters: 120 });

    for (const side of ['create', 'update'])
      for (const coordinate of ['latitude', 'longitude'])
        expect(upsert.mock.calls[0]![0][side]).not.toHaveProperty(coordinate);
    expect(result).toMatchObject({ enterRadiusMeters: 90, geofenceMoved: true });
    // And claims no change of position it did not make.
    expect(audit.mock.calls[0]![0].data.metadata).not.toHaveProperty('positionTo');
  });

  it('goes back to where its address was found when it is taken away', async () => {
    const { service, upsert, audit } = harness({ ...FROM_ADDRESS, geofence: BY_OFFICE });

    const result = await service.setGeofence(USER, 'b-1', { ...DISTANCES, latitude: null, longitude: null });

    expect(upsert.mock.calls[0]![0].update).toMatchObject({ latitude: null, longitude: null });
    expect(result.geofenceMoved).toBe(false);
    expect(audit.mock.calls[0]![0].data.metadata).toMatchObject({
      positionFrom: { latitude: 29.875, longitude: -95.183 },
      positionTo: { latitude: 29.8, longitude: -95.2 },
    });
  });

  it('stays when the distances go back to the standard ones', async () => {
    const { service, updateMany, deleteMany } = harness({ geofence: BY_OFFICE });

    const result = await service.clearGeofence(USER, 'b-1');

    const { where, data } = updateMany.mock.calls[0]![0];
    expect(where).toMatchObject({ buildingId: 'b-1', organizationId: 'org-1' });
    expect(data).not.toHaveProperty('latitude');
    expect(data).toMatchObject({
      enterRadiusMeters: SEGMENT_DEFAULTS.enterRadiusMeters,
      exitRadiusMeters: SEGMENT_DEFAULTS.exitRadiusMeters,
    });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(result.geofenceMoved).toBe(true);
  });

  /** The pipe `main.ts` builds: it refuses the whole request over one field the DTO does not take. */
  it('is accepted by the route with a position, with none, and with one taken away', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const read = (body: unknown) => pipe.transform(body, { type: 'body', metatype: SetPropertyGeofenceDto });

    await expect(read({ ...DISTANCES, latitude: 29.76, longitude: -95.37 })).resolves.toMatchObject({ latitude: 29.76 });
    // Left out and null are different answers, so both have to arrive as they were sent.
    expect((await read(DISTANCES)).latitude).toBeUndefined();
    await expect(read({ ...DISTANCES, latitude: null, longitude: null })).resolves.toMatchObject({ latitude: null, longitude: null });
    await expect(read({ ...DISTANCES, latitude: '29.76', longitude: -95.37 })).rejects.toThrow();
    await expect(read({ ...DISTANCES, latitude: 129.76, longitude: -95.37 })).rejects.toThrow();
  });
});
