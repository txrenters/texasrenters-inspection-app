import { Logger } from '@nestjs/common';
import { UserRole } from '@texasrenters/shared';

import { authenticateApplicationUser, type AuthenticatedUser } from '../src/common/auth';
import { currentTenant } from '../src/database/tenant-context';
import { PresenceService } from '../src/realtime/presence.service';
import { TechnicianEventsGateway } from '../src/realtime/technician-events.gateway';
import { TechnicianLocationService } from '../src/technician/technician-location.service';
import { TrackingStatusStore } from '../src/technician/tracking-status.store';

/**
 * When a technician's app was last open, kept across a restart of the API
 * (2026-12-09).
 *
 * Seen on production the day the phone's report was first kept: one
 * technician's row on the map read "App last open 9:47 AM", and after the next
 * release, twenty-four minutes later, "No position reported". Her phone had
 * connected and had not sent a status report, so the only record of it was the
 * connection the API held in memory, and the release took that with it.
 *
 * Whether an app is connected is still never stored. When it last was is.
 * Every person, id and time here is invented.
 */

jest.mock('../src/common/auth', () => ({ authenticateApplicationUser: jest.fn() }));

const organizationId = '00000000-0000-4000-8000-000000000002';
const person = (id: string, over: Partial<AuthenticatedUser> = {}) =>
  ({
    id,
    organizationId,
    displayName: 'Somebody Example',
    roles: [UserRole.INSPECTION_TECHNICIAN],
    permissions: [],
    mustChangePassword: false,
    ...over,
  }) as AuthenticatedUser;
const amy = person('00000000-0000-4000-8000-00000000000a');
const kevin = person('00000000-0000-4000-8000-00000000000b');
/** Watches the map from the console; walks nothing. */
const office = person('00000000-0000-4000-8000-0000000000ff', {
  roles: [],
  permissions: ['inspections:read', 'technicians:locate'] as never,
});

const OPENED = new Date('2026-12-08T15:47:30.000Z');
const CLOSED = new Date('2026-12-08T15:47:55.000Z');
const STOPPED = new Date('2026-12-08T16:11:40.000Z');

interface KeptRow {
  organizationId: string;
  technicianId: string;
  appSeenAt?: Date;
}

/** The table that outlives the API, and the tenant each write was made under. */
function database() {
  const rows = new Map<string, KeptRow>();
  const tenants: (string | undefined)[] = [];
  const prisma = {
    technicianPhoneStatus: {
      upsert: jest.fn(async ({ where, create, update }) => {
        tenants.push(currentTenant());
        const key = where.organizationId_technicianId.technicianId as string;
        rows.set(key, rows.has(key) ? { ...rows.get(key)!, ...update } : create);
        return rows.get(key);
      }),
      findMany: jest.fn(async ({ where }) =>
        [...rows.values()].filter((row) => row.organizationId === where.organizationId),
      ),
    },
    userProfile: {
      findMany: jest.fn().mockResolvedValue([
        { id: amy.id, displayName: 'Amy Example' },
        { id: kevin.id, displayName: 'Kevin Example' },
      ]),
    },
  };
  return { prisma, rows, tenants };
}

/** A fresh process over the same database: what a release does. */
function start(prisma: ReturnType<typeof database>['prisma']) {
  const presence = new PresenceService();
  const gateway = new TechnicianEventsGateway(prisma as never, presence);
  return { gateway, presence };
}

const socket = () => ({
  handshake: { auth: { accessToken: 'a-token' } },
  data: {} as { user?: AuthenticatedUser },
  disconnected: false,
  join: jest.fn().mockResolvedValue(undefined),
  emit: jest.fn(),
  disconnect: jest.fn(),
});

/** Opens a socket as somebody, the way the gateway is handed one. */
async function open(gateway: TechnicianEventsGateway, user: AuthenticatedUser) {
  (authenticateApplicationUser as jest.Mock).mockResolvedValueOnce(user);
  const client = socket();
  await gateway.handleConnection(client as never);
  return client;
}

/** The write is not waited for by the socket: let it land. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  // The clock is set by hand; `setImmediate` stays real so `settle` works.
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'], now: OPENED });
  (authenticateApplicationUser as jest.Mock).mockReset();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('when a technician’s app opens and closes its connection', () => {
  it('writes when it opened, to that technician’s one row, under their own organization', async () => {
    const { prisma, rows, tenants } = database();
    const { gateway } = start(prisma);

    const client = await open(gateway, amy);
    await settle();

    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledWith({
      where: { organizationId_technicianId: { organizationId, technicianId: amy.id } },
      create: { organizationId, technicianId: amy.id, appSeenAt: OPENED },
      // Nothing of the phone's report is touched: that is the report's own write.
      update: { appSeenAt: OPENED },
    });
    expect(rows.get(amy.id)).toEqual({ organizationId, technicianId: amy.id, appSeenAt: OPENED });
    // A socket carries no tenant, and the table's policy refuses a write without one.
    expect(tenants).toEqual([organizationId]);
    expect(client.emit).toHaveBeenCalledWith('technician:ready', expect.anything());
  });

  it('writes again when it closed, so the time is when they stopped rather than when they started', async () => {
    const { prisma, rows, tenants } = database();
    const { gateway } = start(prisma);
    const client = await open(gateway, amy);
    await settle();

    jest.setSystemTime(CLOSED);
    gateway.handleDisconnect(client as never);
    await settle();

    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledTimes(2);
    expect(rows.get(amy.id)!.appSeenAt).toEqual(CLOSED);
    expect(rows.size).toBe(1);
    expect(tenants).toEqual([organizationId, organizationId]);
  });

  it('writes nothing for a second socket, nor when one of two closes', async () => {
    const { prisma } = database();
    const { gateway } = start(prisma);

    const first = await open(gateway, amy);
    // A phone reconnecting before the old socket has timed out.
    const second = await open(gateway, amy);
    gateway.handleDisconnect(first as never);
    await settle();
    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledTimes(1);

    gateway.handleDisconnect(second as never);
    await settle();
    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledTimes(2);
  });

  it('writes nothing for somebody in the office, whose console is not a phone', async () => {
    const { prisma, rows } = database();
    const { gateway, presence } = start(prisma);

    const client = await open(gateway, office);
    gateway.handleDisconnect(client as never);
    await settle();

    expect(prisma.technicianPhoneStatus.upsert).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
    // They were counted as present all the same.
    expect(presence.presenceFor(office.id).lastSeenAt).not.toBeNull();
  });

  it('writes nothing for a socket that never authenticated', async () => {
    const { prisma } = database();
    const { gateway } = start(prisma);
    (authenticateApplicationUser as jest.Mock).mockRejectedValueOnce(new Error('Not signed in.'));
    const client = socket();

    await gateway.handleConnection(client as never);
    gateway.handleDisconnect(client as never);
    await settle();

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(prisma.technicianPhoneStatus.upsert).not.toHaveBeenCalled();
  });

  it('connects and disconnects all the same when the row cannot be written, and says so in the log', async () => {
    const { prisma } = database();
    prisma.technicianPhoneStatus.upsert.mockRejectedValue(new Error('database is away'));
    const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { gateway, presence } = start(prisma);

    const client = await open(gateway, amy);
    await settle();
    expect(client.emit).toHaveBeenCalledWith('technician:ready', expect.anything());
    expect(client.disconnect).not.toHaveBeenCalled();
    expect(presence.presenceFor(amy.id).isOnline).toBe(true);

    gateway.handleDisconnect(client as never);
    await settle();
    expect(presence.presenceFor(amy.id).isOnline).toBe(false);
    expect(warned).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'app_seen_not_kept', technicianId: amy.id, message: 'database is away' }),
    );
  });
});

describe('when the API is stopped for a release', () => {
  it('writes everybody still connected as last seen then, and nobody who had already left', async () => {
    const { prisma, rows } = database();
    const { gateway } = start(prisma);
    await open(gateway, amy);
    const kevins = await open(gateway, kevin);
    jest.setSystemTime(CLOSED);
    gateway.handleDisconnect(kevins as never);
    await settle();
    prisma.technicianPhoneStatus.upsert.mockClear();

    jest.setSystemTime(STOPPED);
    await gateway.beforeApplicationShutdown();

    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledTimes(1);
    // Connected since 15:47 and still there: an hour early would be wrong.
    expect(rows.get(amy.id)!.appSeenAt).toEqual(STOPPED);
    expect(rows.get(kevin.id)!.appSeenAt).toEqual(CLOSED);
  });

  it('writes nothing when nobody is connected', async () => {
    const { prisma } = database();
    const { gateway } = start(prisma);
    const client = await open(gateway, amy);
    gateway.handleDisconnect(client as never);
    await settle();
    prisma.technicianPhoneStatus.upsert.mockClear();

    await gateway.beforeApplicationShutdown();

    expect(prisma.technicianPhoneStatus.upsert).not.toHaveBeenCalled();
  });

  it('does not hold the release up for a database that never answers', async () => {
    const { prisma } = database();
    const { gateway } = start(prisma);
    await open(gateway, amy);
    await settle();
    prisma.technicianPhoneStatus.upsert.mockImplementation(() => new Promise(() => undefined));

    let stopped = false;
    const stopping = gateway.beforeApplicationShutdown().then(() => {
      stopped = true;
    });
    await jest.advanceTimersByTimeAsync(2_900);
    expect(stopped).toBe(false);
    await jest.advanceTimersByTimeAsync(200);
    await stopping;

    expect(stopped).toBe(true);
  });
});

describe('the map after a release', () => {
  const office2 = { id: office.id, organizationId } as AuthenticatedUser;
  const mapOver = (prisma: ReturnType<typeof database>['prisma'], presence: PresenceService) =>
    new TechnicianLocationService(prisma as never, undefined, presence, new TrackingStatusStore());

  it('still says when the app was last open, for a phone that connected and never reported', async () => {
    const { prisma } = database();
    const before = start(prisma);
    const client = await open(before.gateway, amy);
    jest.setSystemTime(CLOSED);
    before.gateway.handleDisconnect(client as never);
    await settle();

    // A release: memory gone, nobody connected, the row still there.
    const after = start(prisma);
    const phones = await mapOver(prisma, after.presence).phones(office2);

    expect(phones.find((phone) => phone.technicianId === amy.id)).toEqual({
      technicianId: amy.id,
      displayName: 'Amy Example',
      // Not connected: that is never read from the row.
      app: { connected: false, lastSeenAt: CLOSED.toISOString() },
      tracking: null,
    });
    // And somebody who has never opened the app still has nothing known.
    expect(phones.find((phone) => phone.technicianId === kevin.id)!.app).toEqual({
      connected: false,
      lastSeenAt: null,
    });
  });

  it('says the time of the release for a phone that was connected through it and has not come back', async () => {
    const { prisma } = database();
    const before = start(prisma);
    await open(before.gateway, amy);
    jest.setSystemTime(STOPPED);
    await before.gateway.beforeApplicationShutdown();

    const after = start(prisma);
    const phones = await mapOver(prisma, after.presence).phones(office2);

    expect(phones.find((phone) => phone.technicianId === amy.id)!.app).toEqual({
      connected: false,
      lastSeenAt: STOPPED.toISOString(),
    });
  });

  it('reads as open again once the phone reconnects to the new process', async () => {
    const { prisma } = database();
    const before = start(prisma);
    await open(before.gateway, amy);
    await before.gateway.beforeApplicationShutdown();

    const after = start(prisma);
    jest.setSystemTime(STOPPED);
    await open(after.gateway, amy);
    await settle();
    const phones = await mapOver(prisma, after.presence).phones(office2);

    expect(phones.find((phone) => phone.technicianId === amy.id)!.app).toEqual({
      connected: true,
      lastSeenAt: STOPPED.toISOString(),
    });
  });
});
