import type { AuthenticatedUser } from '../src/common/auth';
import type { PrismaService } from '../src/common/prisma.service';
import { TimeTrackingService } from '../src/time-tracking/time-tracking.service';

/**
 * A job's labor, from the automatic timesheet (the office, 2026-12-15, on what
 * tracks a technician's time once Jobber is removed: "Automatic time first.
 * If the phone was at the property that day, Labor shows that: arrival,
 * departure, hours inside"). People and ids invented.
 */

const USER = { id: 'admin-1', organizationId: 'org-1', permissions: [] } as unknown as AuthenticatedUser;

/** Ten in the morning in Texas on 2026-10-06 (daylight time: five hours behind UTC). */
const START = Date.UTC(2026, 9, 6, 15, 0, 0);
const at = (minutes: number) => new Date(START + minutes * 60_000);
const stretch = (technicianId: string, from: number, to: number, over: Record<string, unknown> = {}) => ({
  technicianId,
  startedAt: at(from),
  endedAt: at(to),
  durationSeconds: (to - from) * 60,
  quietSeconds: 0,
  source: 'AUTOMATIC',
  adjustedAt: null,
  technician: { displayName: technicianId === 'tech-1' ? 'Ada Lane' : 'Ben Sample' },
  ...over,
});

function setup({
  job = { id: 'job-1', scheduledAt: new Date('2026-10-06T00:00:00.000Z'), startedAt: null, submittedAt: null, propertywareBuildingId: 'b1' },
  segments = [] as unknown[],
  others = 0,
}: { job?: unknown; segments?: unknown[]; others?: number } = {}) {
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(job), count: jest.fn().mockResolvedValue(others) },
    timeSegment: { findMany: jest.fn().mockResolvedValue(segments) },
  };
  return { service: new TimeTrackingService(prisma as unknown as PrismaService), prisma };
}

describe("a job's labor, from the timesheet", () => {
  it('is a row a technician a day: first arrival, last departure, and only the time inside', async () => {
    const { service, prisma } = setup({
      // Ada stepped out to the van for ten minutes; Ben came for half an hour.
      segments: [stretch('tech-1', 0, 60), stretch('tech-2', 30, 60), stretch('tech-1', 70, 100, { quietSeconds: 120 })],
    });

    const labor = await service.jobLabor(USER, 'job-1');

    expect(labor.rows).toEqual([
      {
        technicianId: 'tech-1',
        technician: 'Ada Lane',
        date: '2026-10-06',
        arrivedAt: at(0).toISOString(),
        leftAt: at(100).toISOString(),
        seconds: 90 * 60,
        quietSeconds: 120,
        corrected: false,
      },
      {
        technicianId: 'tech-2',
        technician: 'Ben Sample',
        date: '2026-10-06',
        arrivedAt: at(30).toISOString(),
        leftAt: at(60).toISOString(),
        seconds: 30 * 60,
        quietSeconds: 0,
        corrected: false,
      },
    ]);
    expect(labor.totalSeconds).toBe(120 * 60);

    // Only time on site, in this office, for this job or at its property on its day.
    const where = prisma.timeSegment.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ organizationId: 'org-1', category: 'ONSITE' });
    expect(where.OR[0]).toEqual({ inspectionId: 'job-1' });
    expect(where.OR[1].buildingId).toBe('b1');
    // The Texas day: from five in the morning UTC to the same the next day.
    expect(where.OR[1].OR).toEqual([
      { startedAt: { gte: new Date('2026-10-06T05:00:00.000Z'), lt: new Date('2026-10-07T05:00:00.000Z') } },
    ]);
  });

  it('reads the day it was worked on as well as the day it was booked for', async () => {
    const { service, prisma } = setup({
      job: {
        id: 'job-1',
        scheduledAt: new Date('2026-10-06T00:00:00.000Z'),
        startedAt: new Date('2026-10-07T15:00:00.000Z'),
        submittedAt: new Date('2026-10-07T17:00:00.000Z'),
        propertywareBuildingId: 'b1',
      },
    });
    await service.jobLabor(USER, 'job-1');
    expect(prisma.timeSegment.findMany.mock.calls[0]![0].where.OR[1].OR).toHaveLength(2);
  });

  it('says a correction the office made, and how many other jobs share the stay', async () => {
    const { service } = setup({ segments: [stretch('tech-1', 0, 45, { source: 'MANUAL' })], others: 1 });
    const labor = await service.jobLabor(USER, 'job-1');
    expect(labor.rows[0]).toMatchObject({ corrected: true, seconds: 45 * 60 });
    expect(labor.sharedWithJobs).toBe(1);
  });

  it('is empty, not an error, for a job nobody was at, and asks about no property a job does not have', async () => {
    const { service, prisma } = setup({
      job: { id: 'job-1', scheduledAt: new Date('2026-10-06T00:00:00.000Z'), startedAt: null, submittedAt: null, propertywareBuildingId: null },
    });
    await expect(service.jobLabor(USER, 'job-1')).resolves.toEqual({ rows: [], totalSeconds: 0, sharedWithJobs: 0 });
    expect(prisma.timeSegment.findMany.mock.calls[0]![0].where.OR).toEqual([{ inspectionId: 'job-1' }]);
    expect(prisma.inspection.count).not.toHaveBeenCalled();
  });

  it("is not found for another office's job, and reads no time for it", async () => {
    const { service, prisma } = setup({ job: null });
    await expect(service.jobLabor(USER, 'job-9')).rejects.toMatchObject({ status: 404 });
    expect(prisma.inspection.findFirst.mock.calls[0]![0].where).toEqual({ id: 'job-9', organizationId: 'org-1' });
    expect(prisma.timeSegment.findMany).not.toHaveBeenCalled();
  });
});
