import type { InspectionStatus } from '@prisma/client';

import {
  CHANGED_JOBS_QUERY,
  MOST_PAGES,
  WorkOrderJobberJobFinder,
  workOrderNumberIn,
  type ChangedJob,
} from '../src/work-orders/work-order-jobber-job-finder';

/**
 * A work order finds the Jobber job the maintenance app never named for it,
 * by the number the job's title ends in, and its job's notes reach the done
 * reader (the office, 2026-12-18). Streets, numbers and ids are invented.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-18T20:00:00.000Z');

const payload = (number: number) => ({
  idempotency_key: `tx-maintenance:work-order:${number}`,
  source_system: 'tx-maintenance',
  work_order: { id: number, number, is_crystal_creek: false, is_emergency: false, description: 'No heat', jobber: {} },
  property: null,
  outside_customer: null,
  occupied: true,
  tenants: [],
  vendors: [],
});

interface OrderRow {
  id: string;
  workOrderNumber: number | null;
  jobberJobId: string | null;
  status?: InspectionStatus;
}

const job = (id: string, title: string, notes: string[] = [], over: Partial<ChangedJob> = {}): ChangedJob => ({
  id,
  jobNumber: 9000,
  title,
  jobStatus: 'active',
  notes: { nodes: notes.map((message, index) => ({ message, createdAt: `2026-12-18T1${index}:00:00.000Z` })) },
  ...over,
});

function harness(orders: OrderRow[], pages: ChangedJob[][]) {
  const rows = orders.map((order) => ({ ...order }));
  const audits: Array<Record<string, unknown>> = [];
  const prisma: Record<string, unknown> = {
    inspection: {
      findMany: jest.fn(async () =>
        rows.map((row) => ({ ...row, workOrderImports: [{ payload: payload(row.workOrderNumber ?? 0) }] })),
      ),
      findFirst: jest.fn(async ({ where }: { where: { jobberJobId: string } }) =>
        rows.find((row) => row.jobberJobId === where.jobberJobId) ?? null,
      ),
      updateMany: jest.fn(async ({ where, data }: { where: { id: string }; data: { jobberJobId: string } }) => {
        const row = rows.find((candidate) => candidate.id === where.id && candidate.jobberJobId === null);
        if (!row) return { count: 0 };
        row.jobberJobId = data.jobberJobId;
        return { count: 1 };
      }),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => audits.push(data)) },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma)),
  };
  const request = jest.fn();
  pages.forEach((nodes, index) =>
    request.mockResolvedValueOnce({
      jobs: { nodes, pageInfo: { hasNextPage: index < pages.length - 1, endCursor: `cursor-${index}` } },
    }),
  );
  const doneReader = { read: jest.fn(async () => null) };
  const finder = new WorkOrderJobberJobFinder(prisma as never, { request } as never, doneReader as never);
  return { finder, rows, audits, request, doneReader };
}

describe('the work order number a Jobber job title ends in', () => {
  it('is read from the end of the title only', () => {
    expect(workOrderNumberIn('18 Lantern Row - Zone 2 - HVAC - #40001')).toBe(40001);
    expect(workOrderNumberIn('18 Lantern Row - HVAC - # 40001 ')).toBe(40001);
    expect(workOrderNumberIn('Unit #4 - 18 Lantern Row - HVAC')).toBeNull();
    expect(workOrderNumberIn('18 Lantern Row - HVAC')).toBeNull();
    expect(workOrderNumberIn(null)).toBeNull();
  });

  // Work order 45099, 2026-12-23: Jobber's job was titled "Zone 1 - General Maintenance - 45099".
  it('is read with no "#" when it is the last part of the title and as long as a work order number', () => {
    expect(workOrderNumberIn('18 Lantern Row - Zone 1 - General Maintenance - 40001')).toBe(40001);
    expect(workOrderNumberIn('Zone 1 - General Maintenance - 40001 ')).toBe(40001);
    expect(workOrderNumberIn('18 Lantern Row - General Maintenance - Zone 4')).toBeNull();
    expect(workOrderNumberIn('18 Lantern Row - General Maintenance - Unit 601')).toBeNull();
    expect(workOrderNumberIn('General Maintenance - 601')).toBeNull();
    expect(workOrderNumberIn('18 Lantern Row, Houston, TX 77043')).toBeNull();
    expect(workOrderNumberIn('General Maintenance at 40001 Lantern Row')).toBeNull();
  });
});

describe('finding the Jobber job of a work order', () => {
  it('does not ask Jobber while no work order is open', async () => {
    const { finder, request } = harness([], []);
    await expect(finder.run(ORG, NOW)).resolves.toMatchObject({ open: 0, jobsRead: 0 });
    expect(request).not.toHaveBeenCalled();
  });

  it('links a work order with no job to the one job whose title ends in its number, and hands its notes to the done reader', async () => {
    const { finder, rows, audits, request, doneReader } = harness(
      [{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: null }],
      [[job('job-1', '18 Lantern Row - Zone 2 - HVAC - #40001', ['Job completed'])]],
    );

    await expect(finder.run(ORG, NOW)).resolves.toEqual({ open: 1, jobsRead: 1, linked: 1, notesRead: 1, truncated: false });

    expect(rows[0]!.jobberJobId).toBe('job-1');
    expect(audits).toEqual([
      expect.objectContaining({ action: 'WORK_ORDER_LINKED_TO_JOBBER_JOB', entityId: 'wo-1', organizationId: ORG }),
    ]);
    // One page, the jobs changed in the last three days on a first look.
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(ORG, CHANGED_JOBS_QUERY, { first: 50, after: null, since: '2026-12-15T20:00:00.000Z' });
    expect(doneReader.read).toHaveBeenCalledWith(
      { organizationId: ORG },
      'wo-1',
      expect.objectContaining({ work_order: expect.objectContaining({ number: 40001 }) }),
      [{ message: 'Job completed', createdAt: '2026-12-18T10:00:00.000Z' }],
    );
  });

  it('looks only at what changed since the last look, the next time', async () => {
    const { finder, request } = harness([{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: null }], []);
    request.mockResolvedValue({ jobs: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } });
    await finder.run(ORG, NOW);
    await finder.run(ORG, new Date('2026-12-18T20:10:00.000Z'));
    // Two minutes before the first look began: a job changed during it is read again.
    expect(request.mock.calls[1]![2]).toMatchObject({ since: '2026-12-18T19:58:00.000Z' });
  });

  it('hands over the notes of a job the maintenance app already named, and links nothing', async () => {
    const { finder, audits, doneReader } = harness(
      [{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: 'job-1' }],
      [[job('job-1', 'A title somebody rewrote', ['Replaced the capacitor. Cooling now.'])]],
    );
    await expect(finder.run(ORG, NOW)).resolves.toMatchObject({ linked: 0, notesRead: 1 });
    expect(audits).toEqual([]);
    expect(doneReader.read).toHaveBeenCalledTimes(1);
  });

  it('does not read a job with no notes: nothing new to ask the AI about', async () => {
    const { finder, doneReader } = harness(
      [{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: null }],
      [[job('job-1', '18 Lantern Row - HVAC - #40001')]],
    );
    await expect(finder.run(ORG, NOW)).resolves.toMatchObject({ linked: 1, notesRead: 0 });
    expect(doneReader.read).not.toHaveBeenCalled();
  });

  it('links nothing where the number is not one job and one work order', async () => {
    // Two jobs end in the same number.
    const twoJobs = harness(
      [{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: null }],
      [[job('job-1', '18 Lantern Row - HVAC - #40001'), job('job-2', '18 Lantern Row - Plumbing - #40001')]],
    );
    await expect(twoJobs.finder.run(ORG, NOW)).resolves.toMatchObject({ linked: 0 });

    // Two open work orders carry the number.
    const twoOrders = harness(
      [
        { id: 'wo-1', workOrderNumber: 40001, jobberJobId: null },
        { id: 'wo-2', workOrderNumber: 40001, jobberJobId: null },
      ],
      [[job('job-1', '18 Lantern Row - HVAC - #40001')]],
    );
    await expect(twoOrders.finder.run(ORG, NOW)).resolves.toMatchObject({ linked: 0 });

    // The work order already has another job, the job is archived, or the title names no work order here.
    const others = harness(
      [
        { id: 'wo-1', workOrderNumber: 40001, jobberJobId: 'job-other' },
        { id: 'wo-2', workOrderNumber: 40002, jobberJobId: null },
      ],
      [
        [
          job('job-1', '18 Lantern Row - HVAC - #40001'),
          job('job-2', '20 Lantern Row - HVAC - #40002', [], { jobStatus: 'archived' }),
          job('job-3', '22 Lantern Row - HVAC - #49999'),
        ],
      ],
    );
    await expect(others.finder.run(ORG, NOW)).resolves.toMatchObject({ linked: 0 });
    expect(others.rows.map((row) => row.jobberJobId)).toEqual(['job-other', null]);
  });

  it('reads no more than its pages of a busy span, says so, and reads the same span again next time', async () => {
    const pages = Array.from({ length: MOST_PAGES + 2 }, (_, index) => [job(`job-${index}`, `Job ${index}`)]);
    const { finder, request } = harness([{ id: 'wo-1', workOrderNumber: 40001, jobberJobId: null }], pages);

    await expect(finder.run(ORG, NOW)).resolves.toMatchObject({ jobsRead: MOST_PAGES, truncated: true });
    expect(request).toHaveBeenCalledTimes(MOST_PAGES);

    await finder.run(ORG, new Date('2026-12-18T20:10:00.000Z'));
    expect(request.mock.calls[MOST_PAGES]![2]).toMatchObject({ since: '2026-12-15T20:10:00.000Z' });
  });
});
