import type { AuthenticatedUser } from '../src/common/auth';
import { PresenceService } from '../src/realtime/presence.service';
import { TechnicianLocationService } from '../src/technician/technician-location.service';
import { TrackingStatusStore } from '../src/technician/tracking-status.store';

/**
 * Every technician's phone, whether or not it has ever sent a position
 * (2026-12-08).
 *
 * The office opened the map on a Tuesday morning to five people "Offline" and
 * nothing saying why. Three things were behind it:
 *
 * - whether an app is open, and what the phone says about recording, reached
 *   the console only on a technician's last position, so somebody whose phone
 *   had never sent one was offline with the app open in their hand;
 * - both were held in memory, and the API had restarted seven times the day
 *   before;
 * - nothing recorded when an app was last open, so a day nobody opened it read
 *   the same as a day everybody's phone was broken.
 */

const organizationId = '00000000-0000-4000-8000-000000000002';
const amy = { id: '00000000-0000-4000-8000-00000000000a', organizationId } as AuthenticatedUser;
const office = { id: '00000000-0000-4000-8000-0000000000ff', organizationId } as AuthenticatedUser;
const kevin = '00000000-0000-4000-8000-00000000000b';

const report = (over: Record<string, unknown> = {}) => ({
  recording: 'OFF',
  stoppedBecause: 'FOREGROUND_DENIED',
  foregroundPermission: 'DENIED',
  backgroundPermission: 'DENIED',
  servicesEnabled: true,
  platform: 'ios',
  appVersion: '1.4.1',
  updateId: null,
  appState: 'active',
  lastFixAt: null,
  queuedFixes: 0,
  ...over,
});

interface KeptRow {
  organizationId: string;
  technicianId: string;
  /** Absent in a row made by a connection alone (2026-12-09). */
  status?: Record<string, unknown>;
  reportedAt?: Date;
  /** When the technician's app last opened or closed its connection. */
  appSeenAt?: Date;
}

/** The API as it runs: a table that outlives it, and memory that does not. */
function database() {
  const rows = new Map<string, KeptRow>();
  const prisma = {
    technicianPhoneStatus: {
      upsert: jest.fn(async ({ where, create, update }) => {
        const key = `${where.organizationId_technicianId.organizationId}/${where.organizationId_technicianId.technicianId}`;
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
        { id: kevin, displayName: 'Kevin Example' },
      ]),
    },
    technicianLocationPing: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  return { prisma, rows };
}

/** A fresh process over the same database: what a release does. */
function start(prisma: ReturnType<typeof database>['prisma']) {
  const presence = new PresenceService();
  const store = new TrackingStatusStore();
  const service = new TechnicianLocationService(prisma as never, undefined, presence, store);
  return { service, presence, store };
}

describe('a phone’s report, kept', () => {
  it('is written to that technician’s one row, in their organization', async () => {
    const { prisma, rows } = database();
    const { service } = start(prisma);

    const { reportedAt } = await service.recordTrackingStatus(amy, report() as never);

    expect(prisma.technicianPhoneStatus.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId_technicianId: { organizationId, technicianId: amy.id } },
      }),
    );
    const [kept] = [...rows.values()];
    expect(kept).toMatchObject({ organizationId, technicianId: amy.id });
    expect(kept!.status).toMatchObject({ recording: 'OFF', stoppedBecause: 'FOREGROUND_DENIED' });
    expect(kept!.reportedAt!.toISOString()).toBe(reportedAt);
    // The time is the row's own column, not a second copy inside the report.
    expect(kept!.status).not.toHaveProperty('reportedAt');
  });

  it('replaces the row rather than adding one', async () => {
    const { prisma, rows } = database();
    const { service } = start(prisma);

    await service.recordTrackingStatus(amy, report() as never);
    await service.recordTrackingStatus(amy, report({ recording: 'BACKGROUND', stoppedBecause: null }) as never);

    expect(rows.size).toBe(1);
    expect([...rows.values()][0]!.status).toMatchObject({ recording: 'BACKGROUND' });
  });

  it('still answers the phone when the row cannot be written', async () => {
    const { prisma } = database();
    prisma.technicianPhoneStatus.upsert.mockRejectedValueOnce(new Error('database is away'));
    const { service, store } = start(prisma);

    await expect(service.recordTrackingStatus(amy, report() as never)).resolves.toEqual({
      reportedAt: expect.any(String),
    });
    // And the map still has it for as long as this process lives.
    expect(store.get(amy.id)).toMatchObject({ recording: 'OFF' });
  });
});

describe('every technician’s phone', () => {
  it('lists somebody with the app open who has never sent a position', async () => {
    const { prisma } = database();
    const { service, presence } = start(prisma);
    presence.connected(amy.id);
    await service.recordTrackingStatus(amy, report() as never);

    const phones = await service.phones(office);

    expect(phones.find((phone) => phone.technicianId === amy.id)).toMatchObject({
      displayName: 'Amy Example',
      app: { connected: true, lastSeenAt: expect.any(String) },
      tracking: { recording: 'OFF', stoppedBecause: 'FOREGROUND_DENIED', foregroundPermission: 'DENIED' },
    });
  });

  it('lists somebody who has never opened the app, with nothing known', async () => {
    const { prisma } = database();
    const { service } = start(prisma);

    const phones = await service.phones(office);

    expect(phones.find((phone) => phone.technicianId === kevin)).toEqual({
      technicianId: kevin,
      displayName: 'Kevin Example',
      app: { connected: false, lastSeenAt: null },
      tracking: null,
    });
  });

  it('still says when the app was last open after the API restarts', async () => {
    const { prisma } = database();
    const before = start(prisma);
    const { reportedAt } = await before.service.recordTrackingStatus(amy, report() as never);

    // A release: memory gone, nobody connected, the row still there.
    const after = start(prisma);
    const phones = await after.service.phones(office);

    expect(phones.find((phone) => phone.technicianId === amy.id)).toMatchObject({
      app: { connected: false, lastSeenAt: reportedAt },
      tracking: { recording: 'OFF', reportedAt },
    });
  });

  it('says when the app last held a connection, for a phone that has never reported', async () => {
    const { prisma, rows } = database();
    rows.set(`${organizationId}/${amy.id}`, {
      organizationId,
      technicianId: amy.id,
      appSeenAt: new Date('2026-12-08T15:47:55.000Z'),
    });
    const { service } = start(prisma);

    const phones = await service.phones(office);

    expect(phones.find((phone) => phone.technicianId === amy.id)).toEqual({
      technicianId: amy.id,
      displayName: 'Amy Example',
      app: { connected: false, lastSeenAt: '2026-12-08T15:47:55.000Z' },
      // A connection is not a report: nothing is said about how the phone records.
      tracking: null,
    });
  });

  it('says the later of the phone’s report and its connection, whichever that is', async () => {
    const { prisma, rows } = database();
    const { service } = start(prisma);
    const row = (reportedAt: string, appSeenAt: string) =>
      rows.set(`${organizationId}/${amy.id}`, {
        organizationId,
        technicianId: amy.id,
        status: report(),
        reportedAt: new Date(reportedAt),
        appSeenAt: new Date(appSeenAt),
      });

    // Reported at 9:40, closed the app at 9:47.
    row('2026-12-08T15:40:00.000Z', '2026-12-08T15:47:55.000Z');
    expect((await service.phones(office))[0]!.app.lastSeenAt).toBe('2026-12-08T15:47:55.000Z');

    // Connected at 9:30 and still reporting at 9:44.
    row('2026-12-08T15:44:00.000Z', '2026-12-08T15:30:00.000Z');
    const [phone] = await service.phones(office);
    expect(phone!.app.lastSeenAt).toBe('2026-12-08T15:44:00.000Z');
    expect(phone!.tracking).toMatchObject({ recording: 'OFF', reportedAt: '2026-12-08T15:44:00.000Z' });
  });

  it('says the connection this process has seen when that is the latest', async () => {
    const { prisma, rows } = database();
    rows.set(`${organizationId}/${amy.id}`, {
      organizationId,
      technicianId: amy.id,
      appSeenAt: new Date('2026-12-04T23:04:00.000Z'),
    });
    const { service, presence } = start(prisma);
    presence.connected(amy.id);

    const [phone] = await service.phones(office);

    expect(phone!.app.connected).toBe(true);
    expect(phone!.app.lastSeenAt).toBe(presence.presenceFor(amy.id).lastSeenAt);
  });

  it('does not take a connection alone for a phone that has reported', async () => {
    const { prisma, rows } = database();
    rows.set(`${organizationId}/${amy.id}`, {
      organizationId,
      technicianId: amy.id,
      appSeenAt: new Date('2026-12-08T15:47:55.000Z'),
    });
    const { service } = start(prisma);

    await service.phones(office);

    // Only a report puts somebody who is not a technician by role on the list.
    const where = prisma.userProfile.findMany.mock.calls[0]![0].where;
    expect(where.OR).toEqual([{ memberships: { some: { organizationId, role: 'INSPECTION_TECHNICIAN' } } }]);
  });

  it('reads both from the one row, in one read', async () => {
    const { prisma } = database();
    const { service } = start(prisma);

    await service.phones(office);

    expect(prisma.technicianPhoneStatus.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.technicianPhoneStatus.findMany).toHaveBeenCalledWith({
      where: { organizationId },
      select: { technicianId: true, status: true, reportedAt: true, appSeenAt: true },
    });
  });

  it('prefers what the phone has said since the restart to what the row holds', async () => {
    const { prisma, rows } = database();
    const { service, store } = start(prisma);
    rows.set(`${organizationId}/${amy.id}`, {
      organizationId,
      technicianId: amy.id,
      status: report(),
      reportedAt: new Date('2026-12-04T23:04:00.000Z'),
    });
    store.record(amy.id, report({ recording: 'BACKGROUND', stoppedBecause: null }) as never, new Date('2026-12-08T14:10:00.000Z'));

    const [phone] = await service.phones(office);

    expect(phone!.tracking).toMatchObject({ recording: 'BACKGROUND', reportedAt: '2026-12-08T14:10:00.000Z' });
  });

  it('reads only the asking organization’s technicians and rows', async () => {
    const { prisma, rows } = database();
    rows.set('other/stranger', {
      organizationId: '00000000-0000-4000-8000-0000000000aa',
      technicianId: 'stranger',
      status: report(),
      reportedAt: new Date('2026-12-08T14:00:00.000Z'),
    });
    const { service } = start(prisma);

    const phones = await service.phones(office);

    expect(prisma.technicianPhoneStatus.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId } }),
    );
    const where = prisma.userProfile.findMany.mock.calls[0]![0].where;
    expect(where.memberships).toEqual({ some: { organizationId } });
    expect(phones.map((phone) => phone.technicianId)).not.toContain('stranger');
  });

  it('includes somebody whose phone has reported though they are not a technician by role', async () => {
    const { prisma } = database();
    const { service } = start(prisma);
    await service.recordTrackingStatus(amy, report() as never);

    await service.phones(office);

    const where = prisma.userProfile.findMany.mock.calls[0]![0].where;
    expect(where.OR).toEqual([
      { memberships: { some: { organizationId, role: 'INSPECTION_TECHNICIAN' } } },
      { id: { in: [amy.id] } },
    ]);
  });

  it('answers with nothing known when the rows cannot be read, rather than failing the map', async () => {
    const { prisma } = database();
    prisma.technicianPhoneStatus.findMany.mockRejectedValueOnce(new Error('database is away'));
    const { service } = start(prisma);

    const phones = await service.phones(office);

    expect(phones).toHaveLength(2);
    expect(phones.every((phone) => phone.tracking === null)).toBe(true);
  });
});

describe('a position after a restart', () => {
  it('comes back with what its phone last said, from the row', async () => {
    const { prisma } = database();
    const before = start(prisma);
    const { reportedAt } = await before.service.recordTrackingStatus(
      amy,
      report({ recording: 'BACKGROUND', stoppedBecause: null, foregroundPermission: 'GRANTED' }) as never,
    );
    prisma.technicianLocationPing.groupBy.mockResolvedValue([
      { technicianId: amy.id, _max: { recordedAt: new Date('2026-12-08T14:00:00.000Z') } },
    ]);
    prisma.technicianLocationPing.findMany.mockResolvedValue([
      {
        id: 'ping-1',
        technicianId: amy.id,
        latitude: { toNumber: () => 29.7 },
        longitude: { toNumber: () => -95.4 },
        accuracyMeters: 6,
        batteryPercent: null,
        headingDegrees: null,
        speedMetersPerSecond: null,
        recordedAt: new Date('2026-12-08T14:00:00.000Z'),
        technician: { id: amy.id, displayName: 'Amy Example' },
      },
    ]);

    const after = start(prisma);
    const [position] = await after.service.latestPositions(office);

    expect(position!.tracking).toMatchObject({ recording: 'BACKGROUND', reportedAt });
    expect(position!.app).toEqual({ connected: false, lastSeenAt: reportedAt });
  });

  it('says when its app last held a connection, when that is later than its report', async () => {
    const { prisma, rows } = database();
    rows.set(`${organizationId}/${amy.id}`, {
      organizationId,
      technicianId: amy.id,
      appSeenAt: new Date('2026-12-08T15:47:55.000Z'),
    });
    prisma.technicianLocationPing.groupBy.mockResolvedValue([
      { technicianId: amy.id, _max: { recordedAt: new Date('2026-12-08T14:00:00.000Z') } },
    ]);
    prisma.technicianLocationPing.findMany.mockResolvedValue([
      {
        id: 'ping-1',
        technicianId: amy.id,
        latitude: { toNumber: () => 29.7 },
        longitude: { toNumber: () => -95.4 },
        accuracyMeters: 6,
        batteryPercent: null,
        headingDegrees: null,
        speedMetersPerSecond: null,
        recordedAt: new Date('2026-12-08T14:00:00.000Z'),
        technician: { id: amy.id, displayName: 'Amy Example' },
      },
    ]);

    const { service } = start(prisma);
    const [position] = await service.latestPositions(office);

    expect(position!.app).toEqual({ connected: false, lastSeenAt: '2026-12-08T15:47:55.000Z' });
    expect(position!.tracking).toBeNull();
  });
});
