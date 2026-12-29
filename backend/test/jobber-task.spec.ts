import { JobberTaskService } from '../src/integrations/jobber/jobber-task.service';
import { JobberError } from '../src/integrations/jobber/jobber.errors';
import { TASKS_QUERY } from '../src/integrations/jobber/jobber.queries';

/**
 * Jobber's own tasks on the Schedule (2026-12-08): the office asked for "Key
 * information" beside the day's visits. Read by the sync, one query a run;
 * shown by the day from what was stored; never written to Jobber.
 *
 * Every name, address and code here is made up.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const ADA = { id: '30000000-0000-4000-8000-000000000001', displayName: 'Ada Lovelace', email: 'Ada@Example.test' };
const WINDOW = { startAfter: '2026-12-01T00:00:00.000Z', startBefore: '2027-02-06T00:00:00.000Z' };
const NOW = new Date('2026-12-08T15:00:00.000Z');

const task = (over: Record<string, unknown> = {}) => ({
  id: 'task-keys',
  title: 'Key information',
  instructions: '1 Example St (Key #2) 2 Sample Ave (Key #1 and LB Code: 0000)',
  // A whole-day task: Jobber gives it Texas midnight.
  startAt: '2026-12-08T06:00:00Z',
  endAt: '2026-12-09T05:59:59Z',
  allDay: true,
  isComplete: false,
  client: { id: 'client-office', name: 'EXAMPLE OFFICE' },
  assignedUsers: { nodes: [{ id: 'ju-ada', email: { raw: 'ada@example.test' }, name: { full: 'Ada L.' } }] },
  property: {
    id: 'jp-office',
    address: { street1: '100 Example Fwy', street2: 'Ste 1', city: 'Houston', province: 'Texas', postalCode: '77000' },
  },
  ...over,
});

const page = (nodes: unknown[], next: string | null = null) => ({
  data: { tasks: { nodes, pageInfo: { hasNextPage: Boolean(next), endCursor: next } } },
});

function build(stored: Array<{ id: string; jobberTaskId: string; payload: unknown }> = []) {
  const prisma = {
    jobberTask: {
      findMany: jest.fn().mockResolvedValue(stored),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const client = { requestDetailed: jest.fn() };
  return { service: new JobberTaskService(prisma as never, client as never), prisma, client };
}

describe("Jobber's tasks, read by the sync", () => {
  it('asks Jobber once for the window and stores each task with a day', async () => {
    const { service, prisma, client } = build();
    client.requestDetailed.mockResolvedValue(page([task(), task({ id: 'task-no-day', startAt: null })]));

    const result = await service.sync(ORG, WINDOW, 'run-1', NOW);

    expect(client.requestDetailed).toHaveBeenCalledTimes(1);
    expect(client.requestDetailed).toHaveBeenCalledWith(ORG, TASKS_QUERY, { first: 50, after: null, ...WINDOW }, 'run-1');
    expect(prisma.jobberTask.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.jobberTask.upsert.mock.calls[0][0]).toMatchObject({
      where: { organizationId_jobberTaskId: { organizationId: ORG, jobberTaskId: 'task-keys' } },
      create: { organizationId: ORG, jobberTaskId: 'task-keys', startAt: new Date('2026-12-08T06:00:00Z') },
    });
    expect(result).toMatchObject({ seen: 1, written: 1, truncated: false });
  });

  it('writes nothing for a task that has not changed since the last run', async () => {
    const { service, prisma, client } = build([{ id: 'row-1', jobberTaskId: 'task-keys', payload: task() }]);
    client.requestDetailed.mockResolvedValue(page([task()]));

    const result = await service.sync(ORG, WINDOW, undefined, NOW);

    expect(prisma.jobberTask.upsert).not.toHaveBeenCalled();
    expect(result).toMatchObject({ seen: 1, written: 0 });
  });

  it('writes a task whose instructions Jobber changed', async () => {
    const { service, prisma, client } = build([{ id: 'row-1', jobberTaskId: 'task-keys', payload: task() }]);
    client.requestDetailed.mockResolvedValue(page([task({ instructions: '3 Other Rd (Key #7)' })]));

    await service.sync(ORG, WINDOW, undefined, NOW);

    expect(prisma.jobberTask.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.jobberTask.upsert.mock.calls[0][0].update.payload.instructions).toBe('3 Other Rd (Key #7)');
  });

  it('deletes a stored task Jobber no longer has in the window, and anything thirty days past', async () => {
    const { service, prisma, client } = build([{ id: 'row-gone', jobberTaskId: 'task-deleted', payload: task({ id: 'task-deleted' }) }]);
    client.requestDetailed.mockResolvedValue(page([task()]));

    await service.sync(ORG, WINDOW, undefined, NOW);

    expect(prisma.jobberTask.deleteMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG,
        OR: [{ id: { in: ['row-gone'] } }, { startAt: { lt: new Date('2026-11-08T15:00:00.000Z') } }],
      },
    });
  });

  it('a large calendar: stops at six pages of 50, and then removes nothing it did not see', async () => {
    const { service, prisma, client } = build([{ id: 'row-unseen', jobberTaskId: 'task-on-page-7', payload: task({ id: 'task-on-page-7' }) }]);
    let n = 0;
    client.requestDetailed.mockImplementation(async () => {
      n += 1;
      return page(
        Array.from({ length: 50 }, (_, index) => task({ id: `task-${n}-${index}` })),
        `cursor-${n}`,
      );
    });

    const result = await service.sync(ORG, WINDOW, undefined, NOW);

    expect(client.requestDetailed).toHaveBeenCalledTimes(6);
    expect(result).toMatchObject({ seen: 300, written: 300, truncated: true });
    expect(prisma.jobberTask.deleteMany.mock.calls[0][0].where.OR[0]).toEqual({ id: { in: [] } });
  });

  it('does not ask again once Jobber has refused the query itself', async () => {
    const { service, prisma, client } = build();
    client.requestDetailed.mockRejectedValue(new JobberError('Jobber rejected the query.', 'JOBBER_GRAPHQL_ERROR', 502));

    await expect(service.sync(ORG, WINDOW, undefined, NOW)).rejects.toThrow('Jobber rejected the query.');
    await expect(service.sync(ORG, WINDOW, undefined, NOW)).resolves.toBeNull();

    expect(client.requestDetailed).toHaveBeenCalledTimes(1);
    expect(prisma.jobberTask.upsert).not.toHaveBeenCalled();
    expect(prisma.jobberTask.deleteMany).not.toHaveBeenCalled();
  });

  it('asks again next run after a throttle, which passes', async () => {
    const { service, client } = build();
    client.requestDetailed.mockRejectedValueOnce(new JobberError('Jobber is throttling.', 'JOBBER_REQUEST_FAILED', 429, true));
    client.requestDetailed.mockResolvedValue(page([task()]));

    await expect(service.sync(ORG, WINDOW, undefined, NOW)).rejects.toThrow('Jobber is throttling.');
    await expect(service.sync(ORG, WINDOW, undefined, NOW)).resolves.toMatchObject({ seen: 1 });
  });

  it('stores nothing from an answer in a shape it does not know', async () => {
    const { service, prisma, client } = build();
    client.requestDetailed.mockResolvedValue({ data: { tasks: { nodes: [{ title: 'No id' }] } } });

    await expect(service.sync(ORG, WINDOW, undefined, NOW)).rejects.toMatchObject({ code: 'JOBBER_TASK_SCHEMA_MISMATCH' });
    expect(prisma.jobberTask.upsert).not.toHaveBeenCalled();
    expect(prisma.jobberTask.deleteMany).not.toHaveBeenCalled();
  });
});

describe("Jobber's tasks, on a day of the Schedule", () => {
  const bounds = { start: new Date('2026-12-08T06:00:00.000Z'), end: new Date('2026-12-09T06:00:00.000Z') };

  it('is a task of the day for the technician Jobber names, with its instructions, and asks Jobber nothing', async () => {
    const { service, prisma, client } = build();
    prisma.jobberTask.findMany.mockResolvedValue([{ payload: task() }]);

    const items = await service.forDay(ORG, bounds, [ADA]);

    expect(prisma.jobberTask.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG,
      startAt: { gte: bounds.start, lt: bounds.end },
    });
    expect(client.requestDetailed).not.toHaveBeenCalled();
    expect(items).toEqual([
      {
        id: 'jobber-task:task-keys',
        kind: 'TASK',
        title: 'Key information',
        details: '1 Example St (Key #2) 2 Sample Ave (Key #1 and LB Code: 0000)',
        date: '2026-12-08',
        startAt: null,
        durationMinutes: 1440,
        team: [{ technicianId: ADA.id, name: 'Ada Lovelace' }],
        completed: false,
        address: '100 Example Fwy, Ste 1, Houston, Texas 77000',
        buildingId: null,
        // Not looked up yet: a card with no pin.
        place: null,
        mode: 'live',
        source: 'jobber',
        jobberTeam: ['Ada Lovelace'],
        client: 'EXAMPLE OFFICE',
      },
    ]);
  });

  it('keeps the name Jobber has for somebody who is not a technician here, in no column', async () => {
    const { service, prisma } = build();
    prisma.jobberTask.findMany.mockResolvedValue([
      {
        payload: task({
          allDay: false,
          startAt: '2026-12-08T15:00:00Z',
          endAt: '2026-12-08T15:30:00Z',
          isComplete: true,
          assignedUsers: { nodes: [{ id: 'ju-x', email: { raw: 'someone@else.test' }, name: { full: 'Sam Outside' } }] },
        }),
      },
    ]);

    const [item] = await service.forDay(ORG, bounds, [ADA]);

    expect(item).toMatchObject({
      startAt: '2026-12-08T15:00:00.000Z',
      durationMinutes: 30,
      team: [],
      jobberTeam: ['Sam Outside'],
      completed: true,
    });
  });

  it('leaves out a stored row it cannot read', async () => {
    const { service, prisma } = build();
    prisma.jobberTask.findMany.mockResolvedValue([{ payload: { nothing: 'here' } }, { payload: task() }]);

    await expect(service.forDay(ORG, bounds, [ADA])).resolves.toHaveLength(1);
  });
});

// The office, 2026-12-29: "when i highlight in jobber it shows the address of the home depot ... in inspection not".
describe("where a Jobber task is, on a day of the Schedule", () => {
  const bounds = { start: new Date('2026-12-08T06:00:00.000Z'), end: new Date('2026-12-09T06:00:00.000Z') };
  const kept = { placeLatitude: 29.5572, placeLongitude: -95.153 };

  it('is the place kept for the address the task has now', async () => {
    const { service, prisma } = build();
    prisma.jobberTask.findMany.mockResolvedValue([{ payload: task(), placeAddress: '100 Example Fwy, Ste 1, Houston, Texas 77000', ...kept }]);
    expect((await service.forDay(ORG, bounds, [ADA]))[0]!.place).toEqual({ latitude: 29.5572, longitude: -95.153 });
  });

  it('is none while the place kept is for an address Jobber has since changed', async () => {
    const { service, prisma } = build();
    prisma.jobberTask.findMany.mockResolvedValue([{ payload: task(), placeAddress: '1 Old Rd, Houston, Texas 77000', ...kept }]);
    expect((await service.forDay(ORG, bounds, [ADA]))[0]!.place).toBeNull();
  });
});
