import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';
import { AdminService } from '../src/admin/admin.service';
import { TechnicianService } from '../src/technician/technician.service';
import { ZERO_EVIDENCE } from './support/prisma-evidence';

const admin: AuthenticatedUser = {
  id: '10000000-0000-4000-8000-000000000002',
  authUserId: 'auth-admin',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'System Admin',
  roles: [UserRole.SYSTEM_ADMIN],
  permissions: [],
  mustChangePassword: false,
  // Added with `principalType`; these fixtures are people, not integrations.
  principalType: 'USER',
};

function mediaProcessingDouble() {
  return { queue: jest.fn(), advanceInspection: jest.fn().mockResolvedValue(undefined) } as never;
}

const building = {
  id: 'building-1',
  externalId: 'ext-building',
  name: '4-Plex on Oak',
  addressLine1: '100 Oak St',
  addressLine2: null,
  city: 'Austin',
  state: 'TX',
  postalCode: '78701',
  portfolio: { name: 'Core' },
};

const unitB = {
  id: 'unit-b',
  externalId: 'ext-unit-b',
  name: 'B',
  addressLine1: null,
  addressLine2: null,
  city: null,
  state: null,
  postalCode: null,
};

function buildTx(overrides: Record<string, unknown> = {}) {
  return {
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue(building) },
    propertywareUnit: {
      findFirst: jest.fn().mockResolvedValue(unitB),
      count: jest.fn().mockResolvedValue(0),
    },
    propertywareLease: { findFirst: jest.fn().mockResolvedValue(null) },
    propertyArea: {
      findMany: jest.fn().mockResolvedValue([]),
      // An HVAC visit resolves its one system-managed area here.
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
    },
    areaChecklistItem: {
      createMany: jest.fn().mockResolvedValue({ count: 18 }),
      // Items the office's report no longer asks are archived, and rows out of
      // step with it are brought back in line.
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    // PropertyArea.propertyId carries a building id but its foreign key points
    // at Property, a separate table populated lazily.
    property: { upsert: jest.fn().mockResolvedValue({ id: 'building-1' }) },
    inspection: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'inspection-1' }),
    },
    inspectionAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    ...overrides,
  };
}

function buildService(tx: ReturnType<typeof buildTx>) {
  const prisma = {
    ...ZERO_EVIDENCE,
    inspection: {
      findFirst: jest.fn().mockResolvedValue({ id: 'inspection-1', assignments: [] }),
    },
    $transaction: jest.fn(async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx)),
  };
  return new AdminService(prisma as never, new PresenceService());
}

describe('multi-unit inspection creation', () => {
  it('rejects unit-less inspections for buildings that have active units', async () => {
    const tx = buildTx({
      propertywareUnit: {
        findFirst: jest.fn(),
        count: jest.fn().mockResolvedValue(3),
      },
    });
    const service = buildService(tx);

    await expect(
      service.createInspection(admin, {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'MOVE_IN',
        priority: 'STANDARD',
      } as never),
    ).rejects.toMatchObject({ status: 422, code: 'UNIT_REQUIRED' });
    expect(tx.propertyArea.findMany).not.toHaveBeenCalled();
  });

  it('still allows entire-property inspections for buildings without units', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }, { id: 'area-2' }]),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'MOVE_IN',
      priority: 'STANDARD',
    } as never);

    expect(tx.propertywareUnit.count).toHaveBeenCalled();
    // Unit-less inspections seed from the building-level (unitId null) areas.
    expect(tx.propertyArea.findMany).toHaveBeenCalledTimes(1);
    expect(tx.propertyArea.findMany.mock.calls[0][0].where).toMatchObject({
      propertyId: 'building-1',
      unitId: null,
    });
  });

  it("seeds a unit inspection from the unit's own approved areas when they exist", async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([{ id: 'unit-b-area-1' }, { id: 'unit-b-area-2' }]);
    const tx = buildTx({ propertyArea: { findMany } });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      unitId: 'unit-b',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'MOVE_IN',
      priority: 'STANDARD',
    } as never);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      propertyId: 'building-1',
      unitId: 'unit-b',
    });
    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([
      { propertyAreaId: 'unit-b-area-1' },
      { propertyAreaId: 'unit-b-area-2' },
    ]);
  });

  it('falls back to building-level areas when the unit has no plan of its own', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([]) // unit-scoped query: nothing approved for unit B
      .mockResolvedValueOnce([{ id: 'shared-area-1' }]); // building-level fallback
    const tx = buildTx({ propertyArea: { findMany } });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      unitId: 'unit-b',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'MOVE_IN',
      priority: 'STANDARD',
    } as never);

    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[1][0].where).toMatchObject({
      propertyId: 'building-1',
      unitId: null,
    });
    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([{ propertyAreaId: 'shared-area-1' }]);
    expect(createData.propertywareUnitId).toBe('unit-b');
  });

  /**
   * HVAC inspects the property's system, not a set of rooms.
   *
   * It used to cover every approved area flagged `hasAirConditioning`, which
   * needed an approved floor plan AND somebody ticking the right rooms on every
   * property. The flag was set on one area in the entire database, so every HVAC
   * inspection ever created covered nothing and reached the technician empty.
   */
  it('attaches the report’s sections but the filters as system-managed areas, whatever the layout holds', async () => {
    // Since 2026-09-16 an HVAC inspection is walked in the office's report's
    // sections, each an area named as the report names it: the name decides
    // which items the area asks. Not the Filters section since 2026-10-01: the
    // job's AC filter change scores the filters (Moses).
    const tx = buildTx({
      propertyArea: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'hall' }, { id: 'bathroom' }, { id: 'bedroom' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }: { data: { name: string } }) => Promise.resolve({ id: `area-${data.name}` })),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([
      { propertyAreaId: 'area-Attic' },
      { propertyAreaId: 'area-A/C unit' },
      { propertyAreaId: 'area-Thermostat' },
    ]);
    const areas = tx.propertyArea.create.mock.calls.map(
      (call: [{ data: Record<string, unknown> }]) => call[0].data,
    );
    // The report's order, so a Filters area made before keeps its place.
    expect(areas.map((area: Record<string, unknown>) => area.inspectionOrder)).toEqual([0, 2, 3]);
    for (const area of areas) {
      // Not part of the floor plan: no floor, and never shown in a room walk.
      expect(area.floorId).toBeNull();
      expect(area.source).toBe('SYSTEM');
      expect(area.status).toBe('APPROVED');
      // Every section is answered before the inspection is submitted.
      expect(area.isRequired).toBe(true);
    }
  });

  /** A delivery inspects nothing, and keeps the one area it has always hung off. */
  it('gives a filter delivery its single system area, not the report’s sections', async () => {
    const tx = buildTx();
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'AC_FILTER_DELIVERY',
      priority: 'STANDARD',
    } as never);

    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([{ propertyAreaId: 'hvac-system-area' }]);
    expect(tx.propertyArea.create.mock.calls[0][0].data.name).toBe('HVAC System');
  });

  it("creates the Property row the area foreign key points at", async () => {
    // PropertyArea.propertyId carries a *building* id, but its foreign key
    // references Property — a separate table populated lazily. Most buildings
    // have never had a row, so creating the area first violates
    // PropertyArea_propertyId_fkey and takes the whole Jobber sync down.
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    expect(tx.property.upsert).toHaveBeenCalled();
    const call = tx.property.upsert.mock.calls[0][0] as {
      where: { id: string };
      create: Record<string, unknown>;
    };
    expect(call.where.id).toBe('building-1');
    // Same id as the building, which is what makes the area's column valid.
    expect(call.create.id).toBe('building-1');
    // Required columns a Propertyware building may not have.
    expect(call.create.addressLine1).toBeTruthy();
    expect(call.create.state).toBeTruthy();
  });

  it('creates the Property row before the area, not after', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);
    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);
    expect(tx.property.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      tx.propertyArea.create.mock.invocationCallOrder[0],
    );
  });

  it("reuses the property's section areas on the next HVAC visit", async () => {
    // Successive visits have to hang off one subject, or each one starts a new
    // history and the checklist answers of the last visit become unreachable.
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(({ where }: { where: { name: string } }) =>
          Promise.resolve({ id: `existing-${where.name}` }),
        ),
        create: jest.fn(),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    expect(tx.propertyArea.create).not.toHaveBeenCalled();
    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([
      { propertyAreaId: 'existing-Attic' },
      { propertyAreaId: 'existing-A/C unit' },
      { propertyAreaId: 'existing-Thermostat' },
    ]);
  });

  it('books an HVAC visit on a property with no floor plan at all', async () => {
    // The floor-plan gate is what made HVAC unschedulable across the portfolio.
    // An HVAC visit inspects equipment; there is nothing on a plan it needs.
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    expect(tx.inspection.create).toHaveBeenCalled();
  });

  it('seeds the checklist against the organization, not the area', async () => {
    // One list for the whole portfolio. Copying it onto every property would
    // mean keeping ~570 copies in step every time a line is reworded.
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    const seeded = tx.areaChecklistItem.createMany.mock.calls[0][0];
    expect(seeded.data.length).toBeGreaterThan(0);
    expect(seeded.data.every((item: { propertyAreaId: null }) => item.propertyAreaId === null)).toBe(
      true,
    );
    expect(
      seeded.data.every((item: { kind: string }) => item.kind === 'AIR_CONDITIONING'),
    ).toBe(true);
    // Re-running must be free: two inspections created at once cannot produce
    // two sets, and answers already recorded against an item survive.
    expect(seeded.skipDuplicates).toBe(true);
  });

  /**
   * The office's report replaced the sixty-item form on 2026-09-16. Rows once
   * inserted were never touched again, so the old items would have gone on
   * being asked beside the new ones.
   */
  it('archives the items the report no longer asks, and brings the rest in step', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'area' }),
      },
    });
    // "Temperature split" was on the old form too, in another section.
    tx.areaChecklistItem.findMany.mockResolvedValue([
      {
        id: 'old-split',
        label: 'Temperature split',
        section: 'System performance',
        responseType: 'READING',
        unit: '°F',
        choices: [],
        keywords: [],
        sortOrder: 11,
        archivedAt: null,
      },
    ]);
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    const archived = tx.areaChecklistItem.updateMany.mock.calls[0][0];
    expect(archived.where.archivedAt).toBeNull();
    expect(archived.where.label.notIn).toContain('Float switch');
    expect(archived.data.archivedAt).toBeInstanceOf(Date);
    expect(tx.areaChecklistItem.update).toHaveBeenCalledWith({
      where: { id: 'old-split' },
      data: expect.objectContaining({ section: 'Thermostat', sortOrder: 17, archivedAt: null }),
    });
  });

  /**
   * Roof is scoped the same way, against the area's category rather than a
   * boolean. Same reasoning: the property records where its roof is, so
   * scheduling the visit is not somebody remembering to tick something.
   */
  it('attaches only the areas categorised as a roof', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'hall', hasAirConditioning: true, category: 'INDOOR_ROOM' },
          { id: 'roof', hasAirConditioning: false, category: 'ROOF' },
        ]),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'ROOF',
      priority: 'STANDARD',
    } as never);

    const createData = tx.inspection.create.mock.calls[0][0].data;
    expect(createData.areas.create).toEqual([{ propertyAreaId: 'roof' }]);
  });

  /**
   * This used to be refused with NO_ROOF_AREAS, and the message named a fix
   * nobody ever applied: categorise the roof area. No layout in this portfolio
   * has a roof in it -- a report import names rooms and so does the standard
   * template -- so *every* roof inspection at a laid-out property was refused,
   * and one sat in the held queue from 2026-07-15 until it was noticed.
   *
   * Every house has a roof. One is created on demand, exactly as an HVAC visit
   * creates its equipment area.
   */
  it('creates the roof when the property records none, rather than refusing', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'hall', hasAirConditioning: false, category: 'INDOOR_ROOM' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'made-roof' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'ROOF',
      priority: 'STANDARD',
    } as never);

    // Marked as the app's own, so it stays out of the room counts and an
    // occupied visit at this property is still seeded its layout.
    expect(tx.propertyArea.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'Roof', category: 'ROOF', source: 'SYSTEM' }),
      }),
    );
    expect(tx.inspection.create.mock.calls[0][0].data.areas.create).toEqual([
      { propertyAreaId: 'made-roof' },
    ]);
  });

  /** A property that *does* record a roof is walked on that one, not a new one. */
  it('walks the roof the property already records', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'roof', hasAirConditioning: false, category: 'ROOF' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'ROOF',
      priority: 'STANDARD',
    } as never);

    expect(tx.propertyArea.create).not.toHaveBeenCalled();
    expect(tx.inspection.create.mock.calls[0][0].data.areas.create).toEqual([
      { propertyAreaId: 'roof' },
    ]);
  });

  /**
   * The trap every off-cycle type falls into. The scheduler refuses a visit
   * that reads against a move-in when the property has never had one — so a
   * type not exempted is refused on most of the portfolio, with an error
   * blaming the missing move-in rather than the missing exemption.
   *
   * `inspection.findFirst` is not stubbed to return a baseline here, so this
   * passing means the lookup was never reached.
   */
  it('schedules off-cycle work on a property that has never had a move-in', async () => {
    for (const inspectionType of [
      'ROOF',
      'AC_FILTER_DELIVERY',
      'SUPRA_LOCKBOX_PLACEMENT',
      'SUPRA_LOCKBOX_REMOVAL',
    ]) {
      const tx = buildTx({
        propertyArea: {
          findMany: jest.fn().mockResolvedValue([{ id: 'roof', category: 'ROOF' }]),
          // HVAC is in this list and resolves its own system-managed area.
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
        },
      });
      const service = buildService(tx);

      await expect(
        service.createInspection(admin, {
          propertyId: 'building-1',
          scheduledAt: '2026-08-01T15:00:00.000Z',
          inspectionType,
          priority: 'STANDARD',
        } as never),
      ).resolves.toBeDefined();
    }
  });

  it('refuses a hand-picked area list on an HVAC visit', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([{ id: 'hall', hasAirConditioning: true }]),
      },
    });
    const service = buildService(tx);

    await expect(
      service.createInspection(admin, {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'HVAC',
        priority: 'STANDARD',
        areaIds: ['hall'],
      } as never),
    ).rejects.toMatchObject({ status: 422, code: 'AREA_SELECTION_NOT_ALLOWED' });
  });

  // The CHOSEN path (occupied, back-to-market) is unchanged code and is covered
  // by the taxonomy tests in shared/. Asserting it here would mean standing up a
  // completed move-in baseline first, since those types refuse to be scheduled
  // without one — scaffolding for behaviour this change never touched.

  /**
   * The clash rule, which had two faults that only showed together.
   *
   * An office tried to book an HVAC visit on a unit whose move-in had already
   * been completed that morning and was told an inspection already existed. The
   * check keyed on property, unit and time but not on the *type*, and it counted
   * finished work as a live booking, so one completed inspection made a unit
   * unbookable for anything else for the rest of the day.
   */
  it('books an HVAC visit on a day a completed move-in already used', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType: 'HVAC',
      priority: 'STANDARD',
    } as never);

    const { where } = tx.inspection.findFirst.mock.calls[0][0];
    // The type is what makes two bookings the same job...
    expect(where.inspectionType).toBe('HVAC');
    // ...and finished work is a record, not a booking.
    expect(where.status).toEqual({ notIn: ['COMPLETED', 'CANCELLED'] });
    // Nothing is left out of an ordinary booking.
    expect(where.id).toBeUndefined();
    expect(tx.inspection.create).toHaveBeenCalled();
  });

  /**
   * A visit the technician could not get into is submitted, which still counts
   * as a live booking here, so a reschedule request could not book it again for
   * the same day (2026-10-22). Only that one visit is left out of the check.
   */
  it('books a visit again on the day of the visit it books again', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(
      admin,
      {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'HVAC',
        priority: 'STANDARD',
      } as never,
      { rebookOf: 'could-not-get-in' },
    );

    const { where } = tx.inspection.findFirst.mock.calls[0][0];
    expect(where).toMatchObject({ id: { not: 'could-not-get-in' }, inspectionType: 'HVAC' });
    expect(where.status).toEqual({ notIn: ['COMPLETED', 'CANCELLED'] });
    expect(tx.inspection.create).toHaveBeenCalled();
  });

  it('still refuses a second live inspection of the same type at the same time', async () => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'hvac-system-area' }),
      },
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'already-booked',
          assignments: [{ technician: { displayName: 'Amy Wilson' } }],
        }),
        create: jest.fn(),
      },
    });
    const service = buildService(tx);

    await expect(
      service.createInspection(admin, {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'HVAC',
        priority: 'STANDARD',
      } as never),
    ).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_INSPECTION' });
    expect(tx.inspection.create).not.toHaveBeenCalled();
  });

  // The office, 2026-12-22, refused a second job at one address from the Schedule's New work window:
  // "doesnt matter if the same, user can still assigned". Two repairs at one property on one day are two jobs.
  it.each(['MAINTENANCE', 'PEST_CONTROL'])('books a second %s job at a property that has one that day, without looking for a clash', async (inspectionType) => {
    const tx = buildTx({
      propertyArea: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'area-1' }),
      },
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'already-booked',
          assignments: [{ technician: { displayName: 'Amy Wilson' } }],
        }),
        create: jest.fn().mockResolvedValue({ id: 'second-repair' }),
      },
    });
    const service = buildService(tx);

    await service.createInspection(admin, {
      propertyId: 'building-1',
      scheduledAt: '2026-08-01T15:00:00.000Z',
      inspectionType,
      priority: 'STANDARD',
      allowTechnicianAreaCapture: true,
    } as never);
    expect(tx.inspection.findFirst).not.toHaveBeenCalled();
    expect(tx.inspection.create).toHaveBeenCalled();
  });

  /**
   * The refusal points at the booking it clashed with. "Already scheduled"
   * alone sent the office looking on the wrong technician's list: the Jobber
   * sync had moved the visit to somebody else, and nothing said so.
   */
  it('names who has the booking it clashed with, and which inspection it is', async () => {
    const booked = (assignments: unknown[]) =>
      buildService(
        buildTx({
          propertyArea: { findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }]) },
          inspection: {
            findFirst: jest.fn().mockResolvedValue({ id: 'already-booked', assignments }),
            create: jest.fn(),
          },
        }),
      ).createInspection(admin, {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'OCCUPIED',
        priority: 'STANDARD',
      } as never);

    await expect(booked([{ technician: { displayName: 'Amy Wilson' } }])).rejects.toMatchObject({
      message: 'An inspection of this type is already booked for that day, assigned to Amy Wilson.',
      details: [{ inspectionId: 'already-booked', technician: 'Amy Wilson' }],
    });
    await expect(booked([])).rejects.toMatchObject({
      message: 'An inspection of this type is already booked for that day, with no technician assigned yet.',
      details: [{ inspectionId: 'already-booked', technician: null }],
    });
  });

  // Not "when the unique index catches a race", as this was named: there is no
  // unique index on Inspection beyond the primary key. What is covered is that a
  // P2002 from anywhere in the create (the nested area rows can raise one) still
  // surfaces as a 409 rather than a 500.
  it('reports a friendly conflict when the create raises a unique violation', async () => {
    const { Prisma } = jest.requireActual('@prisma/client');
    const raceError = new Prisma.PrismaClientKnownRequestError('duplicate', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const tx = buildTx({
      propertyArea: { findMany: jest.fn().mockResolvedValue([{ id: 'area-1' }]) },
      inspection: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(raceError),
      },
    });
    const service = buildService(tx);

    await expect(
      service.createInspection(admin, {
        propertyId: 'building-1',
        scheduledAt: '2026-08-01T15:00:00.000Z',
        inspectionType: 'MOVE_IN',
        priority: 'STANDARD',
      } as never),
    ).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_INSPECTION' });
  });
});

describe('technician payloads for unit inspections', () => {
  const technician: AuthenticatedUser = {
    id: '10000000-0000-4000-8000-000000000004',
    authUserId: 'auth-technician',
    organizationId: admin.organizationId,
    displayName: 'Field Technician',
    roles: [UserRole.INSPECTION_TECHNICIAN],
    permissions: [],
    mustChangePassword: false,
    // Added with `principalType`; these fixtures are people, not integrations.
    principalType: 'USER',
  };

  it("uses the inspection's own unit for identity and bed/bath counts", async () => {
    const prisma = {
    ...ZERO_EVIDENCE,
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'inspection-1',
          inspectionType: 'MOVE_IN',
          baselineInspectionId: null,
          baselineInspection: null,
          scheduledAt: new Date('2026-08-01T15:00:00.000Z'),
          status: 'SCHEDULED',
          priority: 'STANDARD',
          internalNotes: null,
          propertywareUnit: { id: 'unit-b', name: 'B', bedrooms: 1, bathrooms: 1 },
          propertywareBuilding: {
            id: 'building-1',
            externalId: 'ext-building',
            externalPortfolioId: 'ext-portfolio',
            name: '4-Plex on Oak',
            addressLine1: '100 Oak St',
            city: 'Austin',
            state: 'TX',
            postalCode: '78701',
          },
          areas: [],
          _count: { findings: 0 },
        }),
      },
    };
    const service = new TechnicianService(
      prisma as never,
      {} as never,
      {} as never,
      mediaProcessingDouble(),
    );

    const context = await service.inspectionContext(technician, 'inspection-1');

    expect(context.inspection).toMatchObject({ unitId: 'unit-b', unitName: 'B' });
    expect(context.inspection.property.address).toBe('100 Oak St · Unit B');
    // Bed/bath counts come from the inspected unit, never "first unit wins".
    expect(context.property).toMatchObject({
      bedrooms: 1,
      bathrooms: 1,
      unitName: 'B',
      address: '100 Oak St · Unit B',
    });
  });
});
