import { Reflector } from '@nestjs/core';
import { UserRole, orderStops, routeMeters } from '@texasrenters/shared';

import { RouteOrderController } from '../src/admin/route-order.controller';
import { RouteOrderService } from '../src/admin/route-order.service';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';

/**
 * "Optimize route" (the office, 2026-12-22: "lets use free ... if user request
 * the same like repeat request we can cache right? or save in database"): a
 * technician's Anytime visits of a day in the shortest order, by straight
 * line, saved, and read back when the same stops are asked again. Places and
 * ids invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';
const ME = '30000000-0000-4000-8000-000000000030';
const TECH = '30000000-0000-4000-8000-000000000050';
const DAY = '2026-12-22';

const user: AuthenticatedUser = {
  id: ME,
  authUserId: 'auth-me',
  organizationId: ORG,
  displayName: 'Ada Lane',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:assign'] as AuthenticatedUser['permissions'],
  mustChangePassword: false,
  principalType: 'USER',
};

// Four homes along one road running east, about 1 km apart, named out of order.
const road = [
  { id: 'c', latitude: 29.76, longitude: -95.34 },
  { id: 'a', latitude: 29.76, longitude: -95.36 },
  { id: 'd', latitude: 29.76, longitude: -95.33 },
  { id: 'b', latitude: 29.76, longitude: -95.35 },
];

describe('the shortest way round', () => {
  it('drives a road end to end, not back and forth along it', () => {
    const way = orderStops(road).map((stop) => stop.id);
    expect([['a', 'b', 'c', 'd'].join(), ['d', 'c', 'b', 'a'].join()]).toContain(way.join());
    expect(routeMeters(orderStops(road))).toBeLessThan(routeMeters(road));
  });

  it('gives the same answer whatever order the stops come in', () => {
    expect(orderStops([...road].reverse())).toEqual(orderStops(road));
  });

  it('is no longer than any order of five scattered stops', () => {
    const stops = [
      { id: '1', latitude: 29.7, longitude: -95.4 },
      { id: '2', latitude: 29.9, longitude: -95.2 },
      { id: '3', latitude: 29.72, longitude: -95.38 },
      { id: '4', latitude: 29.88, longitude: -95.22 },
      { id: '5', latitude: 29.8, longitude: -95.3 },
    ];
    const found = routeMeters(orderStops(stops));
    const every = (list: typeof stops): (typeof stops)[] =>
      list.length <= 1 ? [list] : list.flatMap((first, index) => every([...list.slice(0, index), ...list.slice(index + 1)]).map((rest) => [first, ...rest]));
    const shortest = Math.min(...every(stops).map(routeMeters));
    expect(found).toBe(shortest);
  });

  it('leaves one or two stops as they are, and none as none', () => {
    expect(orderStops([])).toEqual([]);
    expect(orderStops(road.slice(0, 2)).map((stop) => stop.id)).toEqual(['a', 'c']);
  });
});

type Pin = { latitude: number | null; longitude: number | null };
const visit = (id: string, place: (Pin & { geofence?: Pin | null }) | null) => ({ id, propertywareBuilding: place });

function harness({ visits = road.map((stop) => visit(stop.id, stop)), saved = null as null | { stopsKey: string; inspectionIds: string[]; placed: number; meters: number }, technician = { id: TECH } as { id: string } | null } = {}) {
  let held = saved;
  const visitRouteOrder = {
    findUnique: jest.fn(async () => held),
    upsert: jest.fn(async ({ update }: { update: NonNullable<typeof saved> }) => {
      held = update;
      return held;
    }),
    deleteMany: jest.fn(async () => {
      const count = held ? 1 : 0;
      held = null;
      return { count };
    }),
  };
  const inspection = { findMany: jest.fn(async () => visits) };
  const userProfile = { findFirst: jest.fn(async () => technician) };
  const auditLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { visitRouteOrder, auditLog };
  const prisma = { visitRouteOrder, inspection, userProfile, auditLog, $transaction: jest.fn(async (work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  return { service: new RouteOrderService(prisma as never), visitRouteOrder, inspection, userProfile, auditLog };
}

describe('Optimize route for a technician’s day', () => {
  it('reads only that technician’s Anytime visits of the day, the organization’s own, and none cancelled', async () => {
    const { service, inspection, userProfile } = harness();
    await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(userProfile.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: TECH, memberships: { some: { organizationId: ORG } } } }));
    expect(inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: ORG,
          scheduledAt: new Date('2026-12-22T00:00:00.000Z'),
          scheduledStartAt: null,
          jobberCompanionOfId: null,
          status: { not: 'CANCELLED' },
          assignments: { some: { isCurrent: true, technicianId: TECH } },
        },
      }),
    );
  });

  it('saves the shortest order, with one that has no place on the map last, and writes who asked', async () => {
    const { service, visitRouteOrder, auditLog } = harness({ visits: [...road.map((stop) => visit(stop.id, stop)), visit('z-no-place', null)] });
    const result = await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(result).toMatchObject({ technicianId: TECH, date: DAY, placed: 4, unplaced: 1, reused: false });
    expect(result.inspectionIds.slice(0, 4).join()).toMatch(/^(a,b,c,d|d,c,b,a)$/);
    expect(result.inspectionIds[4]).toBe('z-no-place');
    expect(result.meters).toBeGreaterThan(2500);
    expect(visitRouteOrder.upsert).toHaveBeenCalledTimes(1);
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organizationId: ORG, actorUserId: ME, action: 'ROUTE_ORDER_OPTIMIZED', entityId: TECH }),
    });
  });

  it('reads what was saved when the same stops are asked again: nothing worked out, written or audited', async () => {
    const { service, visitRouteOrder, auditLog } = harness();
    const first = await service.optimize(user, { technicianId: TECH, date: DAY });
    const again = await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(again).toEqual({ ...first, reused: true });
    expect(visitRouteOrder.upsert).toHaveBeenCalledTimes(1);
    expect(auditLog.create).toHaveBeenCalledTimes(1);
  });

  // The office gives a new address its place by hand, on the property's page, when no lookup knows it (2026-12-28).
  it('places a visit whose only position is the one the office gave', async () => {
    const [first, ...rest] = road;
    const { service, inspection } = harness({
      visits: [visit(first!.id, { latitude: null, longitude: null, geofence: first! }), ...rest.map((stop) => visit(stop.id, { ...stop, geofence: null }))],
    });
    const result = await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(result).toMatchObject({ placed: 4, unplaced: 0 });
    expect(result.inspectionIds.join()).toMatch(/^(a,b,c,d|d,c,b,a)$/);
    expect(inspection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { id: true, propertywareBuilding: { select: { latitude: true, longitude: true, geofence: { select: { latitude: true, longitude: true } } } } },
      }),
    );
  });

  it('drives to the office’s position, not the looked-up one, where a property has both', async () => {
    // Every home looked up at the same wrong spot; only the office's positions put them along the road.
    const { service } = harness({ visits: road.map((stop) => visit(stop.id, { latitude: 29.9, longitude: -95.1, geofence: stop })) });
    const result = await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(result.inspectionIds.join()).toMatch(/^(a,b,c,d|d,c,b,a)$/);
    expect(result.meters).toBeGreaterThan(2500);
  });

  it('works the order out again once when the office moves a property, and then reads it', async () => {
    const visits = road.map((stop) => visit(stop.id, { ...stop, geofence: null as Pin | null }));
    const { service, visitRouteOrder } = harness({ visits });
    await service.optimize(user, { technicianId: TECH, date: DAY });
    visits[0]!.propertywareBuilding!.geofence = { latitude: 29.76, longitude: -95.31 };
    await expect(service.optimize(user, { technicianId: TECH, date: DAY })).resolves.toMatchObject({ reused: false });
    await expect(service.optimize(user, { technicianId: TECH, date: DAY })).resolves.toMatchObject({ reused: true });
    expect(visitRouteOrder.upsert).toHaveBeenCalledTimes(2);
  });

  it('works it out again once the day’s stops are others', async () => {
    const saved = { stopsKey: 'of-other-stops', inspectionIds: ['x'], placed: 1, meters: 0 };
    const { service, visitRouteOrder } = harness({ saved });
    const result = await service.optimize(user, { technicianId: TECH, date: DAY });
    expect(result.reused).toBe(false);
    expect(visitRouteOrder.upsert).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for a technician of another organization, and reads no visits', async () => {
    const { service, inspection } = harness({ technician: null });
    await expect(service.optimize(user, { technicianId: TECH, date: DAY })).rejects.toMatchObject({ status: 404, code: 'TECHNICIAN_NOT_FOUND' });
    expect(inspection.findMany).not.toHaveBeenCalled();
  });

  it('takes the saved order off, and writes nothing when there was none', async () => {
    const { service, visitRouteOrder, auditLog } = harness();
    await expect(service.clear(user, { technicianId: TECH, date: DAY })).resolves.toEqual({ cleared: false });
    expect(auditLog.create).not.toHaveBeenCalled();
    await service.optimize(user, { technicianId: TECH, date: DAY });
    await expect(service.clear(user, { technicianId: TECH, date: DAY })).resolves.toEqual({ cleared: true });
    expect(visitRouteOrder.deleteMany).toHaveBeenLastCalledWith({ where: { organizationId: ORG, technicianId: TECH, date: new Date('2026-12-22T00:00:00.000Z') } });
    expect(auditLog.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ action: 'ROUTE_ORDER_CLEARED' }) });
  });
});

describe('who may put a day in order', () => {
  const allowed = (handler: 'optimize' | 'clear', permissions: string[]) => {
    const method = RouteOrderController.prototype[handler];
    const guards = Reflect.getMetadata('__guards__', RouteOrderController) as (new (reflector: Reflector) => { canActivate(context: never): boolean })[];
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user, permissions } }) }),
      getHandler: () => method,
      getClass: () => RouteOrderController,
    } as never;
    return guards.filter((guard) => guard.name !== 'ApiAuthGuard').every((guard) => new guard(new Reflector()).canActivate(context));
  };

  it('is guarded by the guard that reads the permission', () => {
    const guards = Reflect.getMetadata('__guards__', RouteOrderController) as { name: string }[];
    expect(guards.map((guard) => guard.name)).toEqual(['ApiAuthGuard', PermissionsGuard.name]);
  });

  it('is for whoever may give work to a person, and nobody who only reads', () => {
    for (const handler of ['optimize', 'clear'] as const) {
      expect(allowed(handler, ['inspections:assign'])).toBe(true);
      expect(() => allowed(handler, ['inspections:read'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
    }
  });
});
