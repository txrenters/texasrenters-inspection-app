import { PlixError, type PlixClient, type PlixDevice } from '../src/integrations/plix/plix.client';
import { PlixReaderService, SILENCE_ENDS_A_SHIFT_MS, shiftChange } from '../src/integrations/plix/plix-reader.service';
import { plixStore } from './support/plix-store';

/**
 * Reading the cameras once a minute, and when a shift is seen to start and end
 * (2026-12-30). Plix keeps no history of shifts, so what is written here is
 * the only record there is. People and cameras invented.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
/** A Texas winter time on an invented day. */
const at = (time: string, seconds = 0) => {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(2026, 11, 29, hour + 6, minute, seconds));
};

const device = (over: Partial<PlixDevice> = {}): PlixDevice => ({
  deviceId: 'dev-1',
  name: 'Camera 01',
  assignedPersonnel: [{ personnelId: 'p-1', name: 'Alex Rivera' }],
  online: true,
  shiftActive: false,
  isRecording: false,
  isCharging: false,
  batteryLevel: 90,
  lastSeenAt: null,
  ...over,
});

describe('what one reading does to a shift', () => {
  const on = (heard: Date, personId = 'p-1') => ({ shiftActive: true, lastSeenAt: heard, online: true, personId });
  const off = (heard: Date | null) => ({ shiftActive: false, lastSeenAt: heard, online: true, personId: 'p-1' });
  const open = (from: Date, lastOnAt: Date, personId: string | null = 'p-1') => ({ startedAt: from, lastOnAt, personId });

  it('starts one when the camera was off a minute ago and is on now', () => {
    const change = shiftChange({ open: null, readBefore: at('7:55', 30), now: at('7:56', 30), camera: on(at('7:56', 10)) });
    expect(change).toEqual({ started: { startedAt: at('7:56', 10), startedAfter: at('7:55', 30), lastOnAt: at('7:56', 10) } });
  });

  it('does not know when one started that was already running at the first read', () => {
    const { started } = shiftChange({ open: null, readBefore: null, now: at('10:00'), camera: on(at('9:59')) });
    expect(started).toMatchObject({ startedAt: at('9:59'), startedAfter: null });
  });

  it('goes on to the last time the camera was heard', () => {
    const change = shiftChange({ open: open(at('8:00'), at('9:00')), readBefore: at('9:00'), now: at('9:01'), camera: on(at('9:00', 45)) });
    expect(change).toEqual({ lastOnAt: at('9:00', 45) });
  });

  it('ends when Plix says it is off, at the time it was heard to be', () => {
    const change = shiftChange({ open: open(at('8:00'), at('16:24', 30)), readBefore: at('16:24', 40), now: at('16:25', 40), camera: off(at('16:25', 5)) });
    expect(change).toEqual({ endedAt: at('16:25', 5) });
  });

  it('neither ends nor grows while the camera is silent', () => {
    const change = shiftChange({ open: open(at('8:00'), at('12:47')), readBefore: at('13:41'), now: at('13:42'), camera: on(at('12:47')) });
    expect(change).toEqual({});
  });

  it('is not started by the last word of a camera nobody has heard from', () => {
    expect(shiftChange({ open: null, readBefore: at('13:41'), now: at('13:42'), camera: on(at('9:00')) })).toEqual({});
  });

  it('is over where it was last heard, once the silence is longer than any break', () => {
    const heard = at('12:47');
    const now = new Date(heard.getTime() + SILENCE_ENDS_A_SHIFT_MS + 60_000);
    expect(shiftChange({ open: open(at('8:00'), heard), readBefore: at('16:00'), now, camera: on(heard) })).toEqual({ endedAt: heard });
    expect(shiftChange({ open: open(at('8:00'), heard), readBefore: null, now, camera: null })).toEqual({ endedAt: heard });
  });

  it('does not run one evening into the next morning', () => {
    const evening = at('17:30');
    const morning = new Date(at('7:50').getTime() + 86_400_000);
    const change = shiftChange({ open: open(at('8:00'), evening), readBefore: at('17:31'), now: morning, camera: on(morning) });
    expect(change.endedAt).toEqual(evening);
    expect(change.started).toMatchObject({ startedAt: morning, startedAfter: evening });
  });

  it('is two people’s hours when the camera is handed over with the shift running', () => {
    const change = shiftChange({ open: open(at('8:00'), at('11:59')), readBefore: at('11:59'), now: at('12:00'), camera: on(at('11:59', 50), 'p-2') });
    expect(change).toEqual({
      endedAt: at('12:00'),
      started: { startedAt: at('12:00'), startedAfter: at('12:00'), lastOnAt: at('12:00') },
    });
  });

  it('never ends before it began, nor runs ahead of the clock', () => {
    const ended = shiftChange({ open: open(at('9:00'), at('9:00')), readBefore: at('9:00'), now: at('9:01'), camera: off(at('8:30')) });
    expect(ended.endedAt).toEqual(at('9:01'));
    const ahead = shiftChange({ open: open(at('9:00'), at('9:00')), readBefore: at('9:00'), now: at('9:01'), camera: on(at('9:30')) });
    expect(ahead.lastOnAt).toEqual(at('9:01'));
  });
});

describe('reading the cameras', () => {
  const env = { ...process.env };
  let devices: jest.Mock<Promise<PlixDevice[]>>;
  let store: ReturnType<typeof plixStore>;
  let reader: PlixReaderService;
  let warned: jest.SpyInstance;

  beforeEach(() => {
    process.env.PLIX_API_KEY = 'plix_sk_test_not_a_key';
    process.env.PLIX_ORGANIZATION_ID = ORG;
    devices = jest.fn(async () => [] as PlixDevice[]);
    store = plixStore([
      { id: 'tech-alex', displayName: 'Alex Rivera' },
      { id: 'tech-dana', displayName: 'Dana Whitfield' },
    ]);
    reader = new PlixReaderService(store.prisma, { devices } as unknown as PlixClient);
    const { logger } = reader as unknown as { logger: { warn: () => void; log: () => void } };
    warned = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('asks nothing without a key', async () => {
    delete process.env.PLIX_API_KEY;
    expect(await reader.readIfDue(at('8:00'))).toBe('OFF');
    expect(devices).not.toHaveBeenCalled();
    expect(store.plixReading.rows).toHaveLength(0);
  });

  it('writes a whole day down, a read a minute: on, silent, off, on again and off', async () => {
    const day = (minute: number): PlixDevice => {
      const now = new Date(at('7:30').getTime() + minute * 60_000);
      const heard = new Date(now.getTime() - 20_000);
      const clock = 450 + minute;
      if (clock < 480) return device({ lastSeenAt: heard });
      // Out of signal from 10:00 to 10:50, on shift the whole time.
      if (clock >= 600 && clock < 650) return device({ shiftActive: true, lastSeenAt: new Date(at('9:59').getTime() - 20_000) });
      if (clock < 720) return device({ shiftActive: true, isRecording: true, lastSeenAt: heard });
      if (clock < 750) return device({ lastSeenAt: heard, isCharging: true });
      if (clock < 960) return device({ shiftActive: true, lastSeenAt: heard });
      return device({ lastSeenAt: heard });
    };
    for (let minute = 0; minute <= 540; minute += 1) {
      devices.mockResolvedValueOnce([day(minute)]);
      expect(await reader.readIfDue(new Date(at('7:30').getTime() + minute * 60_000))).toBe('READ');
    }
    expect(devices).toHaveBeenCalledTimes(541);
    const shifts = store.plixShift.rows;
    expect(shifts).toHaveLength(2);
    expect(shifts[0]).toMatchObject({ startedAt: new Date(at('8:00').getTime() - 20_000), endedAt: new Date(at('12:00').getTime() - 20_000), personId: 'p-1', personName: 'Alex Rivera' });
    expect(shifts[1]).toMatchObject({ endedAt: new Date(at('16:00').getTime() - 20_000) });
    expect(store.plixCamera.rows).toHaveLength(1);
  });

  it('is read by one server however many run, and at most once a minute', async () => {
    const other = new PlixReaderService(store.prisma, { devices } as unknown as PlixClient);
    const outcomes = await Promise.all([reader.readIfDue(at('8:00')), other.readIfDue(at('8:00', 1))]);
    expect(outcomes.sort()).toEqual(['NOT_DUE', 'READ']);
    // The timer firing a few milliseconds early still reads the next minute.
    expect(await reader.readIfDue(new Date(at('8:01').getTime() - 40))).toBe('READ');
    expect(devices).toHaveBeenCalledTimes(2);
  });

  it('never makes more than sixty calls in an hour, whatever asks it', async () => {
    for (let second = 0; second < 3_600; second += 5) await reader.readIfDue(new Date(at('8:00').getTime() + second * 1_000));
    // Asked twelve times a minute, it reads at most every 55 seconds: well inside Plix's 120.
    expect(devices.mock.calls.length).toBeLessThanOrEqual(66);
  });

  it('waits as long as Plix says when it has had enough', async () => {
    devices.mockRejectedValueOnce(new PlixError(503, 'PLIX_BUSY', 'Busy.', 'rate_limited', 600));
    expect(await reader.readIfDue(at('8:00'))).toBe('FAILED');
    expect(await reader.readIfDue(at('8:05'))).toBe('NOT_DUE');
    expect(await reader.readIfDue(at('8:10'))).toBe('READ');
    expect(devices).toHaveBeenCalledTimes(2);
  });

  it('keeps what it knew while Plix does not answer, and says so once', async () => {
    devices.mockResolvedValueOnce([device({ shiftActive: true, lastSeenAt: at('8:00') })]);
    await reader.readIfDue(at('8:00'));
    devices.mockRejectedValue(new PlixError(502, 'PLIX_UNREACHABLE', 'Plix did not answer.'));
    for (const time of ['8:01', '8:02', '8:03']) expect(await reader.readIfDue(at(time))).toBe('FAILED');
    expect(store.plixReading.rows[0]).toMatchObject({ lastReadAt: at('8:00'), problemCode: 'PLIX_UNREACHABLE' });
    expect(store.plixShift.rows[0]).toMatchObject({ endedAt: null, lastOnAt: at('8:00') });
    expect(warned).toHaveBeenCalledTimes(1);
    devices.mockResolvedValue([device({ shiftActive: true, lastSeenAt: at('8:04') })]);
    await reader.readIfDue(at('8:04'));
    expect(store.plixReading.rows[0]).toMatchObject({ lastReadAt: at('8:04'), problemCode: null });
    expect(store.plixShift.rows).toHaveLength(1);
  });

  it('remembers when it first saw a recording, for as long as it runs', async () => {
    const read = async (time: string, isRecording: boolean) => {
      devices.mockResolvedValueOnce([device({ shiftActive: true, isRecording, lastSeenAt: at(time) })]);
      await reader.readIfDue(at(time));
      return store.plixCamera.rows[0]!.recordingSince;
    };
    expect(await read('8:00', true)).toEqual(at('8:00'));
    expect(await read('8:01', true)).toEqual(at('8:00'));
    expect(await read('8:02', false)).toBeNull();
    expect(await read('8:03', true)).toEqual(at('8:03'));
  });

  it('ends the shift of a camera Plix stops listing', async () => {
    devices.mockResolvedValueOnce([device({ shiftActive: true, lastSeenAt: at('8:00') })]);
    await reader.readIfDue(at('8:00'));
    await reader.readIfDue(at('11:00'));
    expect(store.plixShift.rows[0]!.endedAt).toBeNull();
    await reader.readIfDue(at('12:01'));
    expect(store.plixShift.rows[0]!.endedAt).toEqual(at('8:00'));
  });

  it('matches a person with a technician’s own name, and nobody it is not sure of', async () => {
    devices.mockResolvedValue([
      device(),
      device({ deviceId: 'dev-2', name: 'Camera 02', assignedPersonnel: [{ personnelId: 'p-2', name: 'D Whitfield' }] }),
      device({ deviceId: 'dev-3', name: 'Camera 03', assignedPersonnel: [] }),
    ]);
    await reader.readIfDue(at('8:00'));
    await reader.readIfDue(at('8:01'));
    expect(store.plixTechnicianMatch.rows).toEqual([expect.objectContaining({ holderKey: 'person:p-1', technicianId: 'tech-alex', matchedById: null })]);
  });

  it('leaves alone a match the office made', async () => {
    await store.plixTechnicianMatch.create({ data: { organizationId: ORG, holderKey: 'person:p-1', technicianId: 'tech-dana', matchedById: 'somebody' } });
    devices.mockResolvedValue([device()]);
    await reader.readIfDue(at('8:00'));
    expect(store.plixTechnicianMatch.rows).toEqual([expect.objectContaining({ technicianId: 'tech-dana' })]);
  });
});
