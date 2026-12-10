import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianLocationService } from '../src/technician/technician-location.service';

/**
 * The position pushed to the console carries every fix of its upload
 * (production, 2026-12-10).
 *
 * The map draws a technician's line on to their marker between fetches of the
 * trail, a minute apart. With only the newest fix of each upload it had one
 * point to draw to, so that stretch was a straight line: 1,188 m of it after a
 * minute at 86 km/h, across a park where the road curved.
 */

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
} as AuthenticatedUser;

/** 2:41 PM in Texas on a Thursday: office hours. */
const NOW = Date.parse('2026-12-10T20:41:00.000Z');
const at = (seconds: number) => new Date(NOW - 60_000 + seconds * 1000).toISOString();
const dec = (value: number) => ({ toNumber: () => value });

const fix = (seconds: number, over: Record<string, unknown> = {}) => ({
  deviceFixId: `fix-${seconds}`,
  latitude: 30.3 + seconds / 10_000,
  longitude: -95.46,
  recordedAt: at(seconds),
  accuracyMeters: 6,
  speedMetersPerSecond: 21,
  headingDegrees: 160,
  ...over,
});

function build() {
  const publishTechnicianPosition = jest.fn();
  const prisma = {
    technicianLocationPing: {
      createMany: jest.fn().mockResolvedValue({ count: 3 }),
      findFirst: jest.fn().mockResolvedValue({
        id: 'ping-newest',
        technicianId: user.id,
        latitude: dec(30.3004),
        longitude: dec(-95.46),
        accuracyMeters: 6,
        batteryPercent: 80,
        headingDegrees: 160,
        speedMetersPerSecond: 21,
        recordedAt: new Date(at(4)),
        technician: { id: user.id, displayName: 'Example Technician' },
      }),
    },
  };
  const service = new TechnicianLocationService(prisma as never, { publishTechnicianPosition } as never);
  const published = () => publishTechnicianPosition.mock.calls.map((call) => call[1]);
  return { service, published };
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('the position pushed to the console', () => {
  it('is still one event per upload, for the newest fix', async () => {
    const { service, published } = build();

    await service.record(user, { fixes: [fix(0), fix(2), fix(4)] } as never);

    expect(published()).toHaveLength(1);
    expect(published()[0]).toMatchObject({ id: 'ping-newest', recordedAt: at(4) });
  });

  it('carries every fix of the upload, oldest first, with how fast the phone said it was going', async () => {
    const { service, published } = build();

    await service.record(user, { fixes: [fix(4), fix(0), fix(2, { speedMetersPerSecond: -1 })] } as never);

    expect(published()[0].fixes).toEqual([
      { latitude: 30.3, longitude: -95.46, recordedAt: at(0), accuracyMeters: 6, speedMetersPerSecond: 21 },
      // The platforms' -1 for "no speed" goes as none, as it is stored.
      { latitude: 30.3002, longitude: -95.46, recordedAt: at(2), accuracyMeters: 6, speedMetersPerSecond: null },
      { latitude: 30.3004, longitude: -95.46, recordedAt: at(4), accuracyMeters: 6, speedMetersPerSecond: 21 },
    ]);
  });

  it('carries only the fixes that were stored', async () => {
    const { service, published } = build();

    await service.record(user, {
      fixes: [fix(0), fix(2, { accuracyMeters: 5_000 }), fix(3, { recordedAt: '2026-12-12T20:00:00.000Z' })],
    } as never);

    expect(published()[0].fixes.map((each: { recordedAt: string }) => each.recordedAt)).toEqual([at(0)]);
  });
});
