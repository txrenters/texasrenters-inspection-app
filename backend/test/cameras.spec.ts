import { ValidationPipe, type Type } from '@nestjs/common';
import type { PermissionKey } from '@texasrenters/shared';
import { UserRole } from '@texasrenters/shared';

import { PERMISSIONS_METADATA_KEY, type AuthenticatedUser } from '../src/common/auth';
import { CameraLiveService } from '../src/integrations/plix/camera-live.service';
import { CameraRecordingsService, LIST_CALLS_AN_HOUR } from '../src/integrations/plix/camera-recordings.service';
import {
  CameraCommandDto,
  CameraHoursDto,
  CameraKeepDto,
  CameraMatchDto,
  CameraPlayDto,
  CameraStopDto,
  CamerasController,
  CamerasDayDto,
} from '../src/integrations/plix/cameras.controller';
import { CamerasService } from '../src/integrations/plix/cameras.service';
import { PlixError, type PlixClient, type PlixRecording } from '../src/integrations/plix/plix.client';
import { plixStore, type Row } from './support/plix-store';

/**
 * The cameras in the console (2026-12-30): what the page is told, who may
 * watch, and that live view and the calls to Plix stay inside their limits
 * whatever a page does. People, cameras and times invented.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const OTHER_ORG = '10000000-0000-4000-8000-000000000002';
const TODAY = '2026-12-29';
const DANA = '30000000-0000-4000-8000-00000000000d';
const ALEX = '30000000-0000-4000-8000-00000000000a';

/** A Texas winter time on the invented day. */
const at = (time: string, seconds = 0) => {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(2026, 11, 29, hour + 6, minute, seconds));
};
const later = (from: Date, seconds: number) => new Date(from.getTime() + seconds * 1_000);

const person = (id: string, organizationId = ORG): AuthenticatedUser => ({
  id,
  authUserId: `auth-${id}`,
  organizationId,
  displayName: id,
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['cameras:read', 'cameras:watch', 'cameras:control'],
  mustChangePassword: false,
  principalType: 'USER',
});
const office = person('office-1');
const manager = person('office-2');

const env = { ...process.env };
beforeEach(() => {
  process.env.PLIX_API_KEY = 'plix_sk_test_not_a_key';
  process.env.PLIX_ORGANIZATION_ID = ORG;
  delete process.env.PLIX_LIVE_DAILY_MINUTES;
  delete process.env.PLIX_LIVE_VIEW_MINUTES;
});
afterEach(() => {
  process.env = { ...env };
  jest.restoreAllMocks();
});

function harness() {
  const store = plixStore([
    { id: DANA, displayName: 'Dana Whitfield' },
    { id: ALEX, displayName: 'Alex Rivera' },
  ]);
  let session = 0;
  const plix = {
    startLive: jest.fn(async () => ({ sessionId: `session-${(session += 1)}`, streamUrl: null as string | null, keepaliveIntervalSeconds: 30 })),
    keepLive: jest.fn(async (_config: unknown, sessionId: string) => ({ sessionId, streamUrl: 'https://live.example.com/a.m3u8' as string | null, keepaliveIntervalSeconds: 30 })),
    stopLive: jest.fn(async () => undefined),
    command: jest.fn(async () => undefined),
    recordings: jest.fn(async (): Promise<{ recordings: PlixRecording[]; nextToken: string | null }> => ({ recordings: [], nextToken: null })),
    recordingLinks: jest.fn(async () => ({ videoUrl: 'https://files.example.com/a.mp4', transcriptUrl: null as string | null })),
    transcript: jest.fn(async () => [{ at: 4, text: 'Good morning' }]),
  };
  const client = plix as unknown as PlixClient;
  const live = new CameraLiveService(store.prisma, client);
  const cameras = new CamerasService(store.prisma, client, live);
  const recordings = new CameraRecordingsService(store.prisma, client);
  for (const service of [live, recordings]) jest.spyOn((service as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined);
  const camera = async (over: Row = {}) => {
    const n = store.plixCamera.rows.length + 1;
    const row = await store.plixCamera.create({
      data: {
        id: `40000000-0000-4000-8000-00000000000${n}`,
        organizationId: ORG,
        plixDeviceId: `dev-${n}`,
        name: `Camera 0${n}`,
        personId: 'p-1',
        personName: 'Alex Rivera',
        online: true,
        shiftActive: true,
        isRecording: false,
        isCharging: false,
        batteryLevel: 80,
        lastSeenAt: at('13:41'),
        readAt: at('13:41', 30),
        createdAt: at('7:00'),
        ...over,
      },
    });
    return row as Row & { id: string };
  };
  const shift = (cameraId: string, over: Row = {}) =>
    store.plixShift.create({
      data: { organizationId: ORG, cameraId, personId: 'p-1', personName: 'Alex Rivera', startedAt: at('7:56'), startedAfter: at('7:55'), lastOnAt: at('13:41'), ...over },
    });
  const reading = (over: Row = {}) => store.plixReading.create({ data: { organizationId: ORG, nextReadAt: at('13:42'), lastReadAt: at('13:41', 30), ...over } });
  return { store, plix, live, cameras, recordings, camera, shift, reading };
}

const code = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'NOT_REFUSED';
};
const actions = (store: ReturnType<typeof plixStore>) => store.auditLog.rows.map((row) => row.action);

describe('the cameras’ day', () => {
  it('shows who is on shift, asking Plix nothing', async () => {
    const { store, plix, cameras, camera, shift, reading } = harness();
    await reading();
    const one = await camera({ isRecording: true, recordingSince: at('13:20') });
    await shift(one.id);
    await store.plixTechnicianMatch.create({ data: { organizationId: ORG, holderKey: 'person:p-1', technicianId: ALEX } });
    const day = await cameras.day(office, TODAY, at('13:42'));
    expect(day).toMatchObject({ connection: { state: 'WORKING', problem: null }, asOf: at('13:42').toISOString(), since: TODAY, live: { dailyMinutes: 120, viewMinutes: 10, usedSeconds: 0 } });
    expect(day.cameras).toEqual([
      expect.objectContaining({ name: 'Camera 01', holderKey: 'person:p-1', personName: 'Alex Rivera', technicianId: ALEX, onShift: true, silent: false, recording: true, recordingSince: at('13:20').toISOString() }),
    ]);
    expect(day.shifts).toEqual([expect.objectContaining({ technicianId: ALEX, startedAt: at('7:56').toISOString(), endedAt: null })]);
    for (const call of Object.values(plix)) expect(call).not.toHaveBeenCalled();
  });

  it('calls a camera silent after half an hour, not on shift and not recording', async () => {
    const { cameras, camera, shift, reading } = harness();
    await reading();
    const one = await camera({ isRecording: true, lastSeenAt: at('12:47') });
    await shift(one.id, { lastOnAt: at('12:47') });
    const [shown] = (await cameras.day(office, TODAY, at('13:42'))).cameras;
    expect(shown).toMatchObject({ onShift: false, silent: true, recording: false, recordingSince: null });
  });

  it('is as of the last read when Plix stops answering, so nobody turns silent for its sake', async () => {
    const { cameras, camera, shift, reading } = harness();
    await reading({ lastReadAt: at('13:05'), problemCode: 'PLIX_UNREACHABLE' });
    const one = await camera({ lastSeenAt: at('13:04') });
    await shift(one.id, { lastOnAt: at('13:04') });
    const day = await cameras.day(office, TODAY, at('13:42'));
    expect(day).toMatchObject({ connection: { state: 'FAILING', lastReadAt: at('13:05').toISOString(), problem: null }, asOf: at('13:05').toISOString() });
    expect(day.cameras[0]).toMatchObject({ onShift: true, silent: false });
  });

  it('says at once that the key was refused', async () => {
    const { cameras, reading } = harness();
    await reading({ problemCode: 'PLIX_KEY_REFUSED' });
    expect((await cameras.day(office, TODAY, at('13:42'))).connection).toMatchObject({ state: 'FAILING', problem: expect.stringContaining('refused the key') });
  });

  it('is not connected without a key, and for any organization the key is not for', async () => {
    const { cameras, camera, reading } = harness();
    expect((await cameras.day(office, TODAY, at('13:42'))).connection.state).toBe('WAITING');
    await reading();
    await camera();
    const elsewhere = await cameras.day(person('stranger', OTHER_ORG), TODAY, at('13:42'));
    expect(elsewhere).toMatchObject({ connection: { state: 'NOT_CONFIGURED' }, cameras: [], shifts: [] });
    delete process.env.PLIX_API_KEY;
    expect((await cameras.day(office, TODAY, at('13:42'))).connection.state).toBe('NOT_CONFIGURED');
  });

  it('keeps a shift on the day it started, and shows one still open today', async () => {
    const { cameras, camera, shift, reading } = harness();
    await reading();
    const one = await camera();
    const yesterday = (time: string) => later(at(time), -86_400);
    await shift(one.id, { startedAt: yesterday('8:00'), lastOnAt: yesterday('16:00'), endedAt: yesterday('16:00') });
    const open = await shift(one.id, { startedAt: yesterday('20:00') });
    const today = await cameras.day(office, TODAY, at('13:42'));
    expect(today.shifts.map((each) => each.id)).toEqual([open.id]);
    expect((await cameras.day(office, '2026-12-28', at('13:42'))).shifts).toHaveLength(2);
    expect((await cameras.day(office, '2026-12-27', at('13:42'))).shifts).toHaveLength(0);
  });

  it('drops a camera Plix no longer lists', async () => {
    const { cameras, camera, reading } = harness();
    await reading();
    await camera();
    await camera({ readAt: at('9:00') });
    expect((await cameras.day(office, TODAY, at('13:42'))).cameras.map((each) => each.name)).toEqual(['Camera 01']);
  });
});

describe('the cameras beside the timesheet', () => {
  it('gives a week Sunday to Saturday, each shift on its own day, from the first day there were cameras', async () => {
    const { store, cameras, camera, shift } = harness();
    const one = await camera();
    await store.plixTechnicianMatch.create({ data: { organizationId: ORG, holderKey: 'person:p-1', technicianId: ALEX } });
    const on = (days: number) => shift(one.id, { startedAt: later(at('8:00'), days * 86_400), lastOnAt: later(at('16:00'), days * 86_400), endedAt: later(at('16:00'), days * 86_400) });
    // The 29th is a Tuesday: Sunday is the 27th, Saturday the 2nd.
    for (const days of [-3, -2, 0, 4, 5]) await on(days);
    const week = await cameras.hours(office, TODAY, 'week');
    expect(week.shifts.map((each) => each.date)).toEqual(['2026-12-27', '2026-12-29', '2027-01-02']);
    expect(week).toMatchObject({ since: TODAY, matchedTechnicianIds: [ALEX] });
    expect((await cameras.hours(office, TODAY, 'day')).shifts).toHaveLength(1);
  });

  it('asks who a person is once, with the one technician they may be, and never about a camera in a drawer', async () => {
    const { store, cameras, camera, shift } = harness();
    await camera({ personId: 'p-2', personName: 'D Whitfield' });
    await camera({ personId: null, personName: null });
    const worn = await camera({ personId: null, personName: null });
    await shift(worn.id, { personId: null, personName: null });
    const before = await cameras.matching(office, at('13:42'));
    expect(before.toMatch).toEqual([
      { holderKey: 'person:p-2', cameraName: 'Camera 01', personName: 'D Whitfield', suggestedTechnicianId: DANA },
      { holderKey: `camera:${worn.id}`, cameraName: 'Camera 03', personName: null, suggestedTechnicianId: null },
    ]);
    const after = await cameras.match(office, { holderKey: 'person:p-2', technicianId: DANA });
    expect(after.toMatch.map((each) => each.holderKey)).not.toContain('person:p-2');
    expect(store.plixTechnicianMatch.rows[0]).toMatchObject({ technicianId: DANA, matchedById: office.id });
    expect(actions(store)).toEqual(['CAMERA_MATCHED']);
  });

  it('matches only somebody Plix has named, to one of the organization’s technicians', async () => {
    const { store, cameras, camera } = harness();
    await camera({ personId: 'p-2' });
    expect(await code(cameras.match(office, { holderKey: 'person:made-up', technicianId: DANA }))).toBe('CAMERA_NOT_FOUND');
    expect(await code(cameras.match(person('stranger', OTHER_ORG), { holderKey: 'person:p-2', technicianId: DANA }))).toBe('CAMERA_NOT_FOUND');
    expect(await code(cameras.match(office, { holderKey: 'person:p-2', technicianId: '30000000-0000-4000-8000-0000000000ff' }))).toBe('TECHNICIAN_NOT_FOUND');
    expect(store.plixTechnicianMatch.rows).toHaveLength(0);
  });
});

describe('starting and ending a shift from the console', () => {
  it('is written down with who asked before Plix is asked, and once', async () => {
    const { store, plix, cameras, camera } = harness();
    const one = await camera();
    plix.command.mockImplementation(async () => {
      expect(actions(store)).toEqual(['CAMERA_COMMAND_ASKED']);
    });
    expect(await cameras.command(office, one.id, 'END_SHIFT', at('13:42'))).toEqual({ cameraId: one.id, command: 'END_SHIFT', requestedAt: at('13:42').toISOString() });
    expect(plix.command).toHaveBeenCalledTimes(1);
    expect(plix.command).toHaveBeenCalledWith(expect.anything(), 'END_SHIFT', 'dev-1');
    expect(store.auditLog.rows[0]).toMatchObject({ actorUserId: office.id, entityId: one.id, metadata: { command: 'END_SHIFT' } });
  });

  it('reaches no other organization’s camera', async () => {
    const { plix, cameras, camera } = harness();
    const one = await camera({ organizationId: OTHER_ORG });
    expect(await code(cameras.command(office, one.id, 'END_SHIFT'))).toBe('CAMERA_NOT_FOUND');
    expect(await code(cameras.command(person('stranger', OTHER_ORG), one.id, 'END_SHIFT'))).toBe('PLIX_NOT_CONFIGURED');
    expect(plix.command).not.toHaveBeenCalled();
  });
});

describe('watching live', () => {
  const playing = (sequence: number) => ({ playback: { sequence, playedMilliseconds: sequence * 30_000, state: 'playing' as const } });

  it('opens a camera on shift, says when it stops, and writes down who watched and how long', async () => {
    const { store, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:42'));
    // No address yet: the page asks again soon.
    expect(view).toEqual({ viewId: expect.any(String), streamUrl: null, keepEverySeconds: 5, endsAt: at('13:52').toISOString(), endsInSeconds: 600 });
    const kept = await live.keep(office, view.viewId, playing(1), at('13:42', 5));
    expect(kept).toMatchObject({ streamUrl: 'https://live.example.com/a.m3u8', keepEverySeconds: 30, endsAt: at('13:52').toISOString(), endsInSeconds: 595 });
    await live.stop(office, view.viewId, undefined, at('13:42', 30));
    await live.stop(office, view.viewId, undefined, at('13:43'));
    expect(actions(store)).toEqual(['CAMERA_LIVE_VIEW_STARTED', 'CAMERA_LIVE_VIEW_ENDED']);
    expect(store.auditLog.rows[1]).toMatchObject({ actorUserId: office.id, metadata: { watchedSeconds: 30 } });
    // The address of the video is never written down.
    expect(JSON.stringify([store.plixLiveView.rows, store.auditLog.rows])).not.toContain('live.example.com');
  });

  it.each([
    ['off shift', { shiftActive: false }],
    ['silent', { lastSeenAt: at('12:47') }],
  ])('never opens a camera that is %s: it may be in somebody’s home', async (_what, over) => {
    const { plix, live, camera } = harness();
    const one = await camera(over);
    expect(await code(live.start(office, one.id, at('13:42')))).toBe('CAMERA_NOT_ON_SHIFT');
    expect(plix.startLive).not.toHaveBeenCalled();
  });

  it('stops when the shift ends while somebody is watching', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:42'));
    Object.assign(store.plixCamera.rows[0]!, { shiftActive: false });
    expect(await code(live.keep(office, view.viewId, playing(1), at('13:42', 30)))).toBe('LIVE_VIEW_OVER');
    expect(plix.stopLive).toHaveBeenCalledTimes(1);
    expect(plix.keepLive).not.toHaveBeenCalled();
  });

  it('stops after ten minutes on the server’s clock, whatever the page says, unless somebody is still watching', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:40'));
    let now = at('13:40');
    let sequence = 0;
    const keep = (stillWatching?: boolean) => live.keep(office, view.viewId, { ...playing((sequence += 1)), stillWatching }, now);
    for (; now < at('13:49', 30); now = later(now, 30)) await keep();
    expect((await keep(true)).endsAt).toBe(at('13:59', 30).toISOString());
    for (now = later(now, 30); now <= at('13:59', 30); now = later(now, 30)) await keep();
    expect(await code(keep())).toBe('LIVE_VIEW_OVER');
    expect(plix.stopLive).toHaveBeenCalledTimes(1);
    expect(store.plixLiveView.rows[0]!.endedAt).toEqual(at('14:00'));
    // Nothing more is asked of Plix for it.
    const asked = plix.keepLive.mock.calls.length;
    expect(await code(keep(true))).toBe('LIVE_VIEW_OVER');
    expect(plix.keepLive).toHaveBeenCalledTimes(asked);
  });

  it('is one view a person: opening another closes the first', async () => {
    const { store, plix, live, camera } = harness();
    const [one, two] = [await camera(), await camera()];
    await live.start(office, one.id, at('13:41'));
    await live.start(manager, one.id, at('13:41'));
    await live.start(office, two.id, at('13:42'));
    expect(plix.stopLive).toHaveBeenCalledTimes(1);
    expect(store.plixLiveView.rows.map((row) => row.endedAt)).toEqual([at('13:42'), null, null]);
  });

  it('never goes past the day’s two hours, with a dozen people watching at once and nobody closing a page', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const people = Array.from({ length: 12 }, (_, index) => person(`viewer-${index}`));
    const open = new Map<string, string>();
    let sequence = 0;
    let refused = 0;
    // Everybody tries every half minute, always "still watching", and starts again when stopped.
    for (let now = at('8:00'); now < at('9:00'); now = later(now, 30)) {
      await store.plixCamera.update({ where: { id: one.id }, data: { lastSeenAt: now } });
      for (const viewer of people) {
        const viewId = open.get(viewer.id);
        try {
          if (viewId) await live.keep(viewer, viewId, { ...playing((sequence += 1)), stillWatching: true }, now);
          else open.set(viewer.id, (await live.start(viewer, one.id, now)).viewId);
        } catch (error) {
          refused += 1;
          expect(['LIVE_VIEW_USED_UP', 'LIVE_VIEW_OVER']).toContain((error as { code: string }).code);
          open.delete(viewer.id);
        }
      }
    }
    const { usedSeconds, views, people: watched } = await live.usedOn(ORG, TODAY, at('9:00'));
    // Two hours, and the half minute each of the twelve had already begun.
    expect(usedSeconds).toBeGreaterThanOrEqual(7_200);
    expect(usedSeconds).toBeLessThanOrEqual(7_200 + 12 * 30);
    expect([views, watched]).toEqual([12, 12]);
    expect(refused).toBeGreaterThan(1_000);
    // Plix allows 1,000 live view calls an hour. This took fewer, and nothing more is asked that day.
    const calls = plix.startLive.mock.calls.length + plix.keepLive.mock.calls.length + plix.stopLive.mock.calls.length;
    expect(calls).toBeLessThan(300);
  });

  it('opens again the next day', async () => {
    const { store, live, camera } = harness();
    process.env.PLIX_LIVE_DAILY_MINUTES = '1';
    const one = await camera({ lastSeenAt: at('23:58') });
    await store.plixLiveView.create({ data: { organizationId: ORG, cameraId: one.id, userId: 'x', plixSessionId: 's', startedAt: at('10:00'), lastKeptAt: at('10:01'), confirmedAt: at('10:00'), endedAt: at('10:01') } });
    expect(await code(live.start(office, one.id, at('23:59')))).toBe('LIVE_VIEW_USED_UP');
    expect(await code(live.start(office, one.id, at('24:01')))).toBe('NOT_REFUSED');
  });

  it('stops a view whose page went away, and counts it no further than Plix does', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    await live.start(office, one.id, at('13:42'));
    expect(await live.stopAbandoned(at('13:43'))).toBe(0);
    expect(await live.stopAbandoned(at('13:44'))).toBe(1);
    expect(await live.stopAbandoned(at('13:45'))).toBe(0);
    expect(plix.stopLive).toHaveBeenCalledTimes(1);
    expect(store.plixLiveView.rows[0]!.endedAt).toEqual(at('13:43', 30));
  });

  it('is ended here even when Plix does not hear that it is', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:42'));
    plix.stopLive.mockRejectedValue(new PlixError(502, 'PLIX_UNREACHABLE', 'Plix did not answer.'));
    expect(await live.stop(office, view.viewId, undefined, at('13:43'))).toEqual({ stopped: true });
    expect(store.plixLiveView.rows[0]!.endedAt).toEqual(at('13:43'));
  });

  it('goes on through one answer Plix did not give, and ends when Plix says it is over', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:42'));
    plix.keepLive.mockRejectedValueOnce(new PlixError(502, 'PLIX_UNREACHABLE', 'Plix did not answer.'));
    expect(await code(live.keep(office, view.viewId, playing(1), at('13:42', 30)))).toBe('PLIX_UNREACHABLE');
    expect(store.plixLiveView.rows[0]!.endedAt).toBeNull();
    plix.keepLive.mockRejectedValueOnce(new PlixError(410, 'LIVE_VIEW_OVER', 'The live view has stopped.'));
    expect(await code(live.keep(office, view.viewId, playing(2), at('13:43')))).toBe('LIVE_VIEW_OVER');
    expect(store.plixLiveView.rows[0]!.endedAt).toEqual(at('13:43'));
  });

  it('is nobody else’s to keep or stop', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    const view = await live.start(office, one.id, at('13:42'));
    expect(await code(live.keep(manager, view.viewId, playing(1), at('13:42', 30)))).toBe('LIVE_VIEW_OVER');
    await live.stop(manager, view.viewId, undefined, at('13:42', 30));
    expect(plix.stopLive).not.toHaveBeenCalled();
    expect(store.plixLiveView.rows[0]!.endedAt).toBeNull();
  });

  it('leaves nothing running at Plix that could not be written down', async () => {
    const { store, plix, live, camera } = harness();
    const one = await camera();
    jest.spyOn(store.plixLiveView, 'create').mockRejectedValueOnce(new Error('database away'));
    await expect(live.start(office, one.id, at('13:42'))).rejects.toThrow('database away');
    expect(plix.stopLive).toHaveBeenCalledTimes(1);
  });
});

describe('recordings', () => {
  const recording = (over: Partial<PlixRecording> = {}): PlixRecording => ({
    id: 'r-1',
    deviceId: 'dev-1',
    recordingType: 'shift',
    title: null,
    timeRecorded: at('9:10'),
    timeEnded: null,
    durationMs: 1_320_000,
    assignedUserName: 'Alex Rivera',
    viewUrl: null,
    ...over,
  });

  it('lists a Texas day, in order, with an end worked out where Plix gives only a length', async () => {
    const { plix, recordings, camera } = harness();
    const one = await camera();
    plix.recordings.mockResolvedValueOnce({
      recordings: [
        recording({ id: 'r-2', timeRecorded: at('11:00'), durationMs: null, deviceId: 'gone', recordingType: 'livestream' }),
        recording(),
        recording({ id: 'r-3', timeRecorded: null }),
      ],
      nextToken: null,
    });
    const day = await recordings.day(office, TODAY, at('17:00'));
    expect(plix.recordings).toHaveBeenCalledWith(expect.anything(), { from: at('0:00'), to: at('17:00'), nextToken: null });
    expect(day).toEqual({
      date: TODAY,
      more: false,
      recordings: [
        expect.objectContaining({ id: 'r-1', cameraId: one.id, cameraName: 'Camera 01', kind: 'RECORDING', startedAt: at('9:10').toISOString(), endedAt: at('9:32').toISOString() }),
        expect.objectContaining({ id: 'r-2', cameraId: null, cameraName: 'A camera no longer in Plix', kind: 'LIVE', endedAt: null }),
      ],
    });
    expect(day.recordings[0]).not.toHaveProperty('deviceId');
  });

  it('asks Plix once in five minutes for a day the whole office has open', async () => {
    const { plix, recordings } = harness();
    // Twenty pages open for two hours, each asking again every minute.
    for (let now = at('8:00'); now < at('10:00'); now = later(now, 60)) await Promise.all(Array.from({ length: 20 }, () => recordings.day(office, TODAY, now)));
    // 12 an hour, of Plix's 120.
    expect(plix.recordings).toHaveBeenCalledTimes(24);
  });

  it('stops short of the hour’s limit when somebody steps through a year of days', async () => {
    const { plix, recordings } = harness();
    plix.recordings.mockResolvedValue({ recordings: [], nextToken: 'more' });
    let refused = 0;
    for (let back = 1; back <= 365; back += 1) {
      const day = later(at('12:00'), -back * 86_400).toISOString().slice(0, 10);
      if ((await code(recordings.day(office, day, at('13:00')))) === 'PLIX_BUSY') refused += 1;
    }
    expect(plix.recordings).toHaveBeenCalledTimes(LIST_CALLS_AN_HOUR);
    expect(refused).toBe(365 - LIST_CALLS_AN_HOUR / 3);
    // And an hour on, it may ask again.
    expect(await code(recordings.day(office, '2026-01-15', at('14:01')))).toBe('NOT_REFUSED');
  });

  it('does not keep a failure: the next person asks again', async () => {
    const { plix, recordings } = harness();
    plix.recordings.mockRejectedValueOnce(new PlixError(502, 'PLIX_UNREACHABLE', 'Plix did not answer.'));
    expect(await code(recordings.day(office, TODAY, at('13:00')))).toBe('PLIX_UNREACHABLE');
    expect((await recordings.day(office, TODAY, at('13:01'))).recordings).toEqual([]);
  });

  it('gives another organization, and a day to come, nothing and no call', async () => {
    const { plix, recordings } = harness();
    expect((await recordings.day(person('stranger', OTHER_ORG), TODAY, at('13:00'))).recordings).toEqual([]);
    expect((await recordings.day(office, '2026-12-30', at('13:00'))).recordings).toEqual([]);
    expect(plix.recordings).not.toHaveBeenCalled();
  });

  it('writes down who opened one, with what was said when there is any', async () => {
    const { store, plix, recordings } = harness();
    expect(await recordings.play(office, 'r-1')).toEqual({ videoUrl: 'https://files.example.com/a.mp4', transcript: 'NONE' });
    plix.recordingLinks.mockResolvedValue({ videoUrl: 'https://files.example.com/a.mp4', transcriptUrl: 'https://files.example.com/a.vtt' });
    expect((await recordings.play(office, 'r-1')).transcript).toEqual([{ at: 4, text: 'Good morning' }]);
    plix.transcript.mockRejectedValueOnce(new Error('gone'));
    // The words failing never keeps the video from playing.
    expect(await recordings.play(office, 'r-1')).toEqual({ videoUrl: 'https://files.example.com/a.mp4', transcript: 'FAILED' });
    expect(actions(store)).toEqual(['CAMERA_RECORDING_OPENED', 'CAMERA_RECORDING_OPENED', 'CAMERA_RECORDING_OPENED']);
    expect(JSON.stringify(store.auditLog.rows)).not.toContain('files.example.com');
  });
});

describe('the cameras’ routes', () => {
  const needs = (route: keyof CamerasController): PermissionKey[] => Reflect.getMetadata(PERMISSIONS_METADATA_KEY, CamerasController.prototype[route]) as PermissionKey[];

  it('ask for three permissions, because they are three decisions', () => {
    for (const route of ['day', 'hours', 'listRecordings'] as const) expect(needs(route)).toEqual(['cameras:read']);
    for (const route of ['watch', 'keep', 'stop', 'play'] as const) expect(needs(route)).toEqual(['cameras:read', 'cameras:watch']);
    expect(needs('command')).toEqual(['cameras:read', 'cameras:control']);
    for (const route of ['matching', 'match'] as const) expect(needs(route)).toEqual(['cameras:read', 'inspections:manage']);
  });

  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const takes = async (metatype: Type<unknown>, value: unknown, type: 'body' | 'query' = 'body') => {
    try {
      await pipe.transform(value, { type, metatype });
      return true;
    } catch {
      return false;
    }
  };

  it('take what the page sends', async () => {
    const playback = { sequence: 1, playedMilliseconds: 0, state: 'loading' };
    expect(await takes(CamerasDayDto, { date: TODAY }, 'query')).toBe(true);
    expect(await takes(CameraHoursDto, { date: TODAY, span: 'week' }, 'query')).toBe(true);
    expect(await takes(CameraKeepDto, { playback })).toBe(true);
    expect(await takes(CameraKeepDto, { playback, stillWatching: true })).toBe(true);
    expect(await takes(CameraStopDto, {})).toBe(true);
    expect(await takes(CameraStopDto, { playback })).toBe(true);
    expect(await takes(CameraCommandDto, { command: 'START_RECORDING' })).toBe(true);
    expect(await takes(CameraMatchDto, { holderKey: 'person:abc|1', technicianId: DANA })).toBe(true);
    expect(await takes(CameraMatchDto, { holderKey: `camera:${DANA}`, technicianId: DANA })).toBe(true);
    expect(await takes(CameraPlayDto, { recordingId: 'shift/2026/a b.mp4' })).toBe(true);
  });

  it('refuse what it never would', async () => {
    expect(await takes(CamerasDayDto, { date: '2026-02-31' }, 'query')).toBe(false);
    expect(await takes(CamerasDayDto, {}, 'query')).toBe(false);
    expect(await takes(CameraHoursDto, { date: TODAY, span: 'year' }, 'query')).toBe(false);
    expect(await takes(CameraKeepDto, {})).toBe(false);
    expect(await takes(CameraKeepDto, { playback: { sequence: 0, playedMilliseconds: -1, state: 'dancing' } })).toBe(false);
    expect(await takes(CameraCommandDto, { command: 'REBOOT' })).toBe(false);
    expect(await takes(CameraMatchDto, { holderKey: 'somebody', technicianId: DANA })).toBe(false);
    expect(await takes(CameraPlayDto, { recordingId: '' })).toBe(false);
  });
});
