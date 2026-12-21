import { InspectionStatus, UserRole } from '@prisma/client';

import type { AuthenticatedUser } from '../src/common/auth';
import { TechnicianService } from '../src/technician/technician.service';
import { visitIsPaused, visitPauses } from '../src/technician/visit-clock';

/**
 * A work order's visit clock (the office, 2026-12-21: "can we add pause in
 * time?"): Pause and Resume, kept a press a row, and where the technician was
 * when the visit was started and ended.
 */

const at = (time: string) => new Date(`2026-12-21T${time}:00.000Z`);

describe('what the presses come to', () => {
  it('pairs each pause with the resume after it, and leaves the last one open', () => {
    const presses = [
      { kind: 'PAUSE', at: at('15:00') },
      { kind: 'RESUME', at: at('15:30') },
      { kind: 'PAUSE', at: at('16:00') },
    ];
    expect(visitPauses(presses)).toEqual([
      { startedAt: '2026-12-21T15:00:00.000Z', endedAt: '2026-12-21T15:30:00.000Z' },
      { startedAt: '2026-12-21T16:00:00.000Z', endedAt: null },
    ]);
    expect(visitIsPaused(presses)).toBe(true);
    expect(visitIsPaused(presses.slice(0, 2))).toBe(false);
  });

  it('counts a press sent twice once, and a resume with nothing paused as nothing', () => {
    expect(
      visitPauses([
        { kind: 'RESUME', at: at('14:00') },
        { kind: 'PAUSE', at: at('15:00') },
        { kind: 'PAUSE', at: at('15:05') },
        { kind: 'RESUME', at: at('15:30') },
        { kind: 'RESUME', at: at('15:31') },
      ]),
    ).toEqual([{ startedAt: '2026-12-21T15:00:00.000Z', endedAt: '2026-12-21T15:30:00.000Z' }]);
  });
});

const technician = {
  id: 'tech-1',
  authUserId: 'auth-tech',
  organizationId: '10000000-0000-4000-8000-000000000001',
  displayName: 'Technician',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [],
  mustChangePassword: false,
  principalType: 'USER',
} as unknown as AuthenticatedUser;

function build({ type = 'MAINTENANCE', status = InspectionStatus.IN_PROGRESS as InspectionStatus, presses = [] as { kind: string; at: Date }[], stamped = 0 } = {}) {
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue({ id: 'visit-1', inspectionType: type, status }) },
    visitClockEvent: {
      findMany: jest.fn().mockResolvedValue(presses),
      count: jest.fn().mockResolvedValue(stamped),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const service = new TechnicianService(prisma as never, {} as never, {} as never, {} as never);
  return { service, prisma };
}

describe('a press on the visit clock', () => {
  it('pauses a running work order, with the place the phone gave, under this organization and technician', async () => {
    const { service, prisma } = build();
    const answer = await service.visitClock(technician, 'visit-1', { kind: 'PAUSE', latitude: 29.76, longitude: -95.37, accuracyMeters: 12 });
    expect(answer.paused).toBe(true);
    expect(answer.pauses).toHaveLength(1);
    expect(answer.pauses[0]?.endedAt).toBeNull();
    expect(prisma.visitClockEvent.create.mock.calls[0][0].data).toMatchObject({
      organizationId: technician.organizationId,
      inspectionId: 'visit-1',
      technicianId: 'tech-1',
      kind: 'PAUSE',
      latitude: 29.76,
      longitude: -95.37,
      accuracyMeters: 12,
    });
    // The technician's own visits only: the read that finds it is scoped to them.
    expect(JSON.stringify(prisma.inspection.findFirst.mock.calls[0][0].where)).toContain('tech-1');
  });

  it('resumes a paused one, and keeps no half a place', async () => {
    const { service, prisma } = build({ presses: [{ kind: 'PAUSE', at: at('15:00') }] });
    const answer = await service.visitClock(technician, 'visit-1', { kind: 'RESUME', latitude: 29.76 });
    expect(answer.paused).toBe(false);
    expect(answer.pauses[0]?.endedAt).not.toBeNull();
    expect(prisma.visitClockEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'RESUME', latitude: null, longitude: null, accuracyMeters: null });
  });

  it('writes nothing for a press that changes nothing', async () => {
    const paused = build({ presses: [{ kind: 'PAUSE', at: at('15:00') }] });
    expect((await paused.service.visitClock(technician, 'visit-1', { kind: 'PAUSE' })).paused).toBe(true);
    expect(paused.prisma.visitClockEvent.create).not.toHaveBeenCalled();

    const running = build();
    expect((await running.service.visitClock(technician, 'visit-1', { kind: 'RESUME' })).paused).toBe(false);
    expect(running.prisma.visitClockEvent.create).not.toHaveBeenCalled();

    const started = build({ stamped: 1 });
    await started.service.visitClock(technician, 'visit-1', { kind: 'START', latitude: 29.76, longitude: -95.37 });
    expect(started.prisma.visitClockEvent.create).not.toHaveBeenCalled();
  });

  it('keeps where a visit was started without pausing anything', async () => {
    const { service, prisma } = build();
    const answer = await service.visitClock(technician, 'visit-1', { kind: 'START', latitude: 29.76, longitude: -95.37 });
    expect(answer).toEqual({ pauses: [], paused: false });
    expect(prisma.visitClockEvent.create.mock.calls[0][0].data).toMatchObject({ kind: 'START', latitude: 29.76, longitude: -95.37 });
  });

  it('refuses an inspection, and a visit that is not in progress', async () => {
    await expect(build({ type: 'MOVE_OUT' }).service.visitClock(technician, 'visit-1', { kind: 'PAUSE' })).rejects.toMatchObject({
      code: 'VISIT_CLOCK_NOT_A_WORK_ORDER',
    });
    await expect(
      build({ status: InspectionStatus.SCHEDULED }).service.visitClock(technician, 'visit-1', { kind: 'PAUSE' }),
    ).rejects.toMatchObject({ code: 'VISIT_CLOCK_NOT_RUNNING' });
  });
});
