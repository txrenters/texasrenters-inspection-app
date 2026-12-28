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

// Jobber's "Keep first appointment(s) as start of route(s)" and "Keep last appointment(s) as end of route(s)"
// (the office, 2026-12-28, with Jobber's window: "then it auto optimize for the route").
describe('the shortest way round, with an end held', () => {
  const scattered = [
    { id: '1', latitude: 29.7, longitude: -95.4 },
    { id: '2', latitude: 29.9, longitude: -95.2 },
    { id: '3', latitude: 29.72, longitude: -95.38 },
    { id: '4', latitude: 29.88, longitude: -95.22 },
    { id: '5', latitude: 29.8, longitude: -95.3 },
    { id: '6', latitude: 29.75, longitude: -95.25 },
  ];
  const every = (list: typeof scattered): (typeof scattered)[] =>
    list.length <= 1 ? [list] : list.flatMap((first, index) => every([...list.slice(0, index), ...list.slice(index + 1)]).map((rest) => [first, ...rest]));
  const ids = (way: { id: string }[]) => way.map((stop) => stop.id);

  it('starts on the stop held first, a stop in the middle of the road, and still drives every stop once', () => {
    const way = ids(orderStops(road, { first: 'c' }));
    expect(way[0]).toBe('c');
    expect([...way].sort()).toEqual(['a', 'b', 'c', 'd']);
    // From c the short way is the one home east of it, then back west along the road.
    expect(way).toEqual(['c', 'd', 'b', 'a']);
  });

  it('ends on the stop held last', () => {
    const way = ids(orderStops(road, { last: 'b' }));
    expect(way[way.length - 1]).toBe('b');
    expect([...way].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('holds both ends and is the shortest of every order between them', () => {
    const found = orderStops(scattered, { first: '5', last: '1' });
    expect(found[0]!.id).toBe('5');
    expect(found[found.length - 1]!.id).toBe('1');
    const between = scattered.filter((stop) => stop.id !== '5' && stop.id !== '1');
    const shortest = Math.min(...every(between).map((middle) => routeMeters([scattered[4]!, ...middle, scattered[0]!])));
    expect(routeMeters(found)).toBe(shortest);
  });

  it('is the shortest of every order that starts on the first, and of every order that ends on the last', () => {
    const others = (id: string) => scattered.filter((stop) => stop.id !== id);
    const three = scattered[2]!;
    expect(routeMeters(orderStops(scattered, { first: '3' }))).toBe(Math.min(...every(others('3')).map((rest) => routeMeters([three, ...rest]))));
    expect(routeMeters(orderStops(scattered, { last: '3' }))).toBe(Math.min(...every(others('3')).map((rest) => routeMeters([...rest, three]))));
  });

  it('holds nothing for an id that is none of the stops, and takes one stop named as both as the first', () => {
    expect(orderStops(road, { first: 'nobody', last: 'nobody-else' })).toEqual(orderStops(road));
    expect(ids(orderStops(road, { first: 'b', last: 'b' }))[0]).toBe('b');
  });

  it('puts two stops in the order the held end says', () => {
    expect(ids(orderStops(road.slice(0, 2), { first: 'c' }))).toEqual(['c', 'a']);
    expect(ids(orderStops(road.slice(0, 2), { last: 'a' }))).toEqual(['c', 'a']);
    expect(ids(orderStops(road.slice(0, 2), { last: 'c' }))).toEqual(['a', 'c']);
  });

  it('is the shortest of every order for twenty days of seven homes each, with no end held, one, or both', () => {
    // Places made by a fixed rule, so the same twenty days every run.
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let day = 0; day < 20; day += 1) {
      const homes = Array.from({ length: 7 }, (_, index) => ({ id: String(index), latitude: 29.6 + next() * 0.4, longitude: -95.6 + next() * 0.5 }));
      const rest = (...out: string[]) => homes.filter((home) => !out.includes(home.id));
      expect(routeMeters(orderStops(homes))).toBe(Math.min(...every(homes).map(routeMeters)));
      expect(routeMeters(orderStops(homes, { first: '3' }))).toBe(Math.min(...every(rest('3')).map((way) => routeMeters([homes[3]!, ...way]))));
      expect(routeMeters(orderStops(homes, { last: '5' }))).toBe(Math.min(...every(rest('5')).map((way) => routeMeters([...way, homes[5]!]))));
      expect(routeMeters(orderStops(homes, { first: '0', last: '6' }))).toBe(
        Math.min(...every(rest('0', '6')).map((way) => routeMeters([homes[0]!, ...way, homes[6]!]))),
      );
    }
  });

  it('keeps the ends of a day too long to prove, drives every stop once, and is no longer than the order it was given', () => {
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const homes = Array.from({ length: 22 }, (_, index) => ({ id: String(index).padStart(2, '0'), latitude: 29.6 + next() * 0.4, longitude: -95.6 + next() * 0.5 }));
    for (const ends of [{}, { first: '07' }, { last: '19' }, { first: '07', last: '19' }]) {
      const way = orderStops(homes, ends);
      expect(ids(way).sort()).toEqual(ids(homes));
      if ('first' in ends) expect(way[0]!.id).toBe('07');
      if ('last' in ends) expect(way[way.length - 1]!.id).toBe('19');
      const asGiven = [
        ...homes.filter((home) => home.id === ends.first),
        ...homes.filter((home) => home.id !== ends.first && home.id !== ends.last),
        ...homes.filter((home) => home.id === ends.last),
      ];
      expect(routeMeters(way)).toBeLessThan(routeMeters(asGiven));
      expect(orderStops([...homes].reverse(), ends)).toEqual(way);
    }
  });

  it('gives the same answer whatever order the stops come in', () => {
    expect(orderStops([...scattered].reverse(), { first: '2', last: '6' })).toEqual(orderStops(scattered, { first: '2', last: '6' }));
  });
});

describe('Optimize with the day’s first or last visit held', () => {
  it('keeps the visit named first at the start and the one named last at the end, and says so in the audit', async () => {
    const { service, auditLog } = harness();
    const result = await service.optimize(user, { technicianId: TECH, date: DAY, keepFirstId: 'c', keepLastId: 'b' });
    expect(result.inspectionIds[0]).toBe('c');
    expect(result.inspectionIds[3]).toBe('b');
    expect([...result.inspectionIds].sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: expect.objectContaining({ keptFirst: true, keptLast: true }) }),
    });
  });

  it('keeps a held last visit after the one with no place on the map, and a held visit with no place at its end', async () => {
    const visits = [...road.map((stop) => visit(stop.id, stop)), visit('z-no-place', null)];
    const last = await harness({ visits }).service.optimize(user, { technicianId: TECH, date: DAY, keepLastId: 'a' });
    expect(last.inspectionIds.slice(-2)).toEqual(['z-no-place', 'a']);
    const first = await harness({ visits }).service.optimize(user, { technicianId: TECH, date: DAY, keepFirstId: 'z-no-place' });
    expect(first.inspectionIds[0]).toBe('z-no-place');
    expect([...first.inspectionIds].sort()).toEqual(['a', 'b', 'c', 'd', 'z-no-place']);
  });

  it('holds nothing for a visit that is not one of that person’s Anytime visits of the day', async () => {
    const plain = await harness().service.optimize(user, { technicianId: TECH, date: DAY });
    const held = await harness().service.optimize(user, { technicianId: TECH, date: DAY, keepFirstId: 'somebody-elses', keepLastId: 'another-days' });
    expect(held).toEqual(plain);
  });

  it('works the order out again when an end is held after a plain order was saved, and reads it when asked the same again', async () => {
    const { service, visitRouteOrder } = harness();
    await service.optimize(user, { technicianId: TECH, date: DAY });
    const held = await service.optimize(user, { technicianId: TECH, date: DAY, keepFirstId: 'c' });
    expect(held).toMatchObject({ reused: false });
    expect(held.inspectionIds[0]).toBe('c');
    const again = await service.optimize(user, { technicianId: TECH, date: DAY, keepFirstId: 'c' });
    expect(again).toEqual({ ...held, reused: true });
    expect(visitRouteOrder.upsert).toHaveBeenCalledTimes(2);
  });

  it('writes nothing for a person with no Anytime visit that day and no saved order', async () => {
    const { service, visitRouteOrder, auditLog } = harness({ visits: [] });
    expect(await service.optimize(user, { technicianId: TECH, date: DAY })).toMatchObject({ inspectionIds: [], placed: 0, unplaced: 0, reused: false });
    expect(visitRouteOrder.upsert).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });
});

describe('Optimize anytime appointments: several days of several people in one press', () => {
  const OTHER = '30000000-0000-4000-8000-000000000051';

  it('puts each person’s day in order once, in the order asked, and a day named twice only once', async () => {
    const { service, inspection } = harness();
    const { routes } = await service.optimizeMany(user, [
      { technicianId: TECH, date: DAY },
      { technicianId: OTHER, date: '2026-12-23', keepFirstId: 'd' },
      { technicianId: TECH, date: DAY },
    ]);
    expect(routes.map((route) => [route.technicianId, route.date])).toEqual([
      [TECH, DAY],
      [OTHER, '2026-12-23'],
    ]);
    expect(routes[1]!.inspectionIds[0]).toBe('d');
    expect(inspection.findMany).toHaveBeenCalledTimes(2);
    expect(inspection.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: ORG, scheduledAt: new Date('2026-12-23T00:00:00.000Z'), assignments: { some: { isCurrent: true, technicianId: OTHER } } }),
      }),
    );
  });

  it('stops at somebody who is not of this organization', async () => {
    const { service, inspection } = harness({ technician: null });
    await expect(service.optimizeMany(user, [{ technicianId: TECH, date: DAY }])).rejects.toMatchObject({ code: 'TECHNICIAN_NOT_FOUND' });
    expect(inspection.findMany).not.toHaveBeenCalled();
  });
});

describe('who may put a day in order', () => {
  const allowed = (handler: 'optimize' | 'optimizeMany' | 'clear', permissions: string[]) => {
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
    for (const handler of ['optimize', 'optimizeMany', 'clear'] as const) {
      expect(allowed(handler, ['inspections:assign'])).toBe(true);
      expect(() => allowed(handler, ['inspections:read'])).toThrow(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
    }
  });
});

describe('what the Schedule’s window may send', () => {
  const check = async (body: unknown) => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { RouteOrderManyDto } = await import('../src/admin/route-order.controller');
    return validate(plainToInstance(RouteOrderManyDto, body), { whitelist: true, forbidNonWhitelisted: true });
  };
  const VISIT = '30000000-0000-4000-8000-000000000070';

  it('takes days of people, with or without a visit kept at each end', async () => {
    expect(await check({ routes: [{ technicianId: TECH, date: DAY }, { technicianId: TECH, date: '2026-12-23', keepFirstId: VISIT, keepLastId: VISIT }] })).toEqual([]);
  });

  it('refuses none, more than the most, a day that is not a day, and an id that is not one', async () => {
    expect(await check({ routes: [] })).not.toEqual([]);
    expect(await check({ routes: Array.from({ length: 401 }, () => ({ technicianId: TECH, date: DAY })) })).not.toEqual([]);
    expect(await check({ routes: [{ technicianId: TECH, date: 'tomorrow' }] })).not.toEqual([]);
    expect(await check({ routes: [{ technicianId: TECH, date: DAY, keepFirstId: 'the-first-one' }] })).not.toEqual([]);
    expect(await check({ routes: [{ technicianId: 'ada', date: DAY }] })).not.toEqual([]);
  });
});
