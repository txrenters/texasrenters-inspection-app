import { TbpStopStatus } from '@prisma/client';

import { PlanningController } from '../src/planning/planning.controller';

/**
 * The group of each visit with no day, in the template the plan was laid out
 * from (the office, 2026-12-28: "I want to know what group are those
 * unschedule"). Ids and names invented.
 */

const GROUP = { id: 'group-7', position: 7, name: 'Sample North', color: '#336699' };

const aStop = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  scheduledOn: null,
  assignedTechnicianId: null,
  assignedTechnician: null,
  previousTechnicianId: null,
  propertywareBuildingId: `building-${id}`,
  propertywareBuilding: { latitude: null, longitude: null, geofence: null, units: [] },
  inspection: null,
  status: TbpStopStatus.UNSCHEDULED,
  ...overrides,
});

function build(stops: unknown[], members: unknown[] = []) {
  const findMembers = jest.fn().mockResolvedValue(members);
  const controller = new PlanningController(
    {
      tbpQuarterPlanStop: { findMany: jest.fn().mockResolvedValue(stops) },
      tbpGroupTemplateMember: { findMany: findMembers },
    } as never,
    {} as never,
    { dayGroups: jest.fn().mockResolvedValue(null) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const list = () =>
    controller.stops({ user: { organizationId: 'org-1' } } as never, 'plan-1', { page: 1, pageSize: 1000 } as never);
  return { list, findMembers };
}

describe('the group of a visit with no day', () => {
  it('names the group its property is in, and null for a property in none', async () => {
    const { list, findMembers } = build(
      [aStop('s1'), aStop('s2')],
      [{ buildingId: 'building-s1', group: GROUP }],
    );

    const stops = await list();

    expect(stops.map((stop) => stop.templateGroup)).toEqual([GROUP, null]);
    // This organization's, and the plan's own template.
    expect(findMembers.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      buildingId: { in: ['building-s1', 'building-s2'] },
      template: { plans: { some: { id: 'plan-1' } } },
    });
    // The property's id is not part of what the console is sent.
    expect(stops[0]).not.toHaveProperty('propertywareBuildingId');
  });

  it('asks only about visits with no day: one on a day is in that day’s group', async () => {
    const onADay = aStop('s1', { scheduledOn: new Date('2026-10-05T00:00:00.000Z'), status: TbpStopStatus.PUBLISHED });
    const { list, findMembers } = build([onADay], [{ buildingId: 'building-s1', group: GROUP }]);

    expect((await list())[0]!.templateGroup).toBeNull();
    expect(findMembers).not.toHaveBeenCalled();
  });
});
