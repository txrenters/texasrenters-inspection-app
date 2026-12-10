import { JobberSyncWorker } from '../src/workers/jobber-sync/jobber-sync.worker';

/**
 * The start of the last run that read the whole rolling window, kept on the
 * connection (2026-12-10). Pages call a stored visit gone from Jobber's day
 * when no such run has read it since. Read from `lastSyncStartedAt` instead,
 * the mark moved the moment a run began, nothing was called gone while it ran,
 * and the technician map showed a day of 4 visits as 22 until it finished.
 */

jest.mock('../src/admin/actual-vs-budget-follow-jobber', () => ({
  followJobber: jest.fn().mockResolvedValue({ moved: 0, folded: 0, left: 0, failed: 0 }),
}));

const ORG = '00000000-0000-4000-8000-000000000001';

function build({ morePages = false } = {}) {
  const prisma = {
    jobberOutboundTask: { findMany: jest.fn().mockResolvedValue([]) },
    jobberConnection: {
      findUnique: jest.fn().mockResolvedValue({ status: 'CONNECTED' }),
      update: jest.fn().mockResolvedValue({}),
    },
    inspection: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const client = {
    requestDetailed: jest.fn().mockResolvedValue({
      data: { visits: { nodes: [], pageInfo: { hasNextPage: morePages, endCursor: morePages ? 'next' : null } } },
      cost: undefined,
    }),
  };
  const mapping = { buildingIndex: jest.fn().mockResolvedValue(new Map()) };
  return { worker: new JobberSyncWorker(prisma as never, client as never, mapping as never), prisma };
}

type Update = { data: Record<string, unknown> };
const updates = (prisma: ReturnType<typeof build>['prisma']) =>
  prisma.jobberConnection.update.mock.calls.map(([call]) => (call as Update).data);

describe('the start of the last full run of the Jobber sync', () => {
  it('is written when a run of the rolling window finishes: the start it wrote when it began', async () => {
    const { worker, prisma } = build();
    await worker.run(ORG);

    const [began, ...rest] = updates(prisma);
    const finished = rest.find((data) => data.lastSyncCompletedAt);
    expect(began!.lastSyncStartedAt).toBeInstanceOf(Date);
    expect(finished).toMatchObject({ lastCompletedSyncStartedAt: began!.lastSyncStartedAt });
  });

  it('is not written when the run begins, so pages read mid-run keep the last one', async () => {
    const { worker, prisma } = build();
    await worker.run(ORG);

    expect(updates(prisma)[0]).not.toHaveProperty('lastCompletedSyncStartedAt');
  });

  it('is left as it was by a backfill, whose slice says nothing about the rolling window', async () => {
    const { worker, prisma } = build();
    await worker.run(ORG, { startAfter: '2026-07-01T00:00:00.000Z', startBefore: '2026-10-01T00:00:00.000Z' });

    const finished = updates(prisma).find((data) => data.lastSyncCompletedAt);
    expect(finished).toBeDefined();
    expect(finished).not.toHaveProperty('lastCompletedSyncStartedAt');
  });

  it('is left as it was by a run cut short at the page cap, which did not read everything', async () => {
    const { worker, prisma } = build({ morePages: true });
    const result = await worker.run(ORG);

    expect(result.truncated).toBe(true);
    const finished = updates(prisma).find((data) => data.lastSyncCompletedAt);
    expect(finished).toBeDefined();
    expect(finished).not.toHaveProperty('lastCompletedSyncStartedAt');
  });
});
