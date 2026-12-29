import type { InspectionType } from '@prisma/client';
import { INSPECTION_JOB_TITLE_WORDS, inspectionJobTitle, type ScheduleJobInspectionKind } from '@texasrenters/shared';

import { jobTitleParts } from '../src/admin/job-title-parts';
import { titleReadAs } from '../src/integrations/jobber/jobber.visit-type';

/**
 * The New Job window writes an inspection's title itself (the office,
 * 2026-12-29): "12 Sample St - Zone 2 - Move in inspection".
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const BUILDING = '60000000-0000-4000-8000-000000000001';

function setup(tenancies: Array<{ zone: string | null; isActive: boolean }>, building: Record<string, unknown> | null = { name: 'Sample Home', addressLine1: ' 12 Sample St ' }) {
  const prisma = {
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue(building) },
    propertywareTenant: { findMany: jest.fn().mockResolvedValue(tenancies) },
  };
  return { prisma, read: () => jobTitleParts(prisma as never, ORG, BUILDING) };
}

describe("what an inspection job's title is written from", () => {
  it("is the home's street and the zone most of its current tenancies are filed under", async () => {
    const { prisma, read } = setup([
      { zone: 'Zone 2', isActive: true },
      { zone: '2', isActive: true },
      { zone: '4', isActive: true },
      { zone: '3', isActive: false },
    ]);
    expect(await read()).toEqual({ address: '12 Sample St', zone: '2' });
    // Its own organization's, and no other's.
    expect(prisma.propertywareBuilding.findFirst.mock.calls[0][0].where).toEqual({ id: BUILDING, organizationId: ORG });
    expect(prisma.propertywareTenant.findMany.mock.calls[0][0].where).toMatchObject({ organizationId: ORG, propertywareBuildingId: BUILDING });
  });

  it('is the zone of the tenancy that ended last for a vacant home, and none where no tenancy named one', async () => {
    expect(
      await setup([
        { zone: '3', isActive: false },
        { zone: '1', isActive: false },
      ]).read(),
    ).toMatchObject({ zone: '3' });
    expect(await setup([{ zone: 'Not Set', isActive: true }]).read()).toMatchObject({ zone: null });
    expect(await setup([]).read()).toEqual({ address: '12 Sample St', zone: null });
  });

  it("is the property's name where it has no street line, and refused for a property that is not this organization's", async () => {
    expect(await setup([], { name: 'Sample Supply Co', addressLine1: null }).read()).toMatchObject({ address: 'Sample Supply Co' });
    const other = setup([], null);
    await expect(other.read()).rejects.toMatchObject({ code: 'PROPERTY_NOT_FOUND' });
    expect(other.prisma.propertywareTenant.findMany).not.toHaveBeenCalled();
  });
});

describe('the title written', () => {
  it.each(Object.keys(INSPECTION_JOB_TITLE_WORDS) as ScheduleJobInspectionKind[])(
    'is read by the Jobber sync as the %s it was chosen as, and sent as written',
    (kind) => {
      for (const zone of ['2', null]) {
        const title = inspectionJobTitle({ address: '12 Sample St', zone, kind });
        expect(titleReadAs(kind as InspectionType, title, '')).toBe(title);
      }
    },
  );
});
