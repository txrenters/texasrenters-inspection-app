import { JobberTaskService } from '../src/integrations/jobber/jobber-task.service';
import { taskCompleteCall } from '../src/integrations/jobber/jobber-task-complete';

/**
 * Completed ticked on one of Jobber's tasks from the Schedule (the office,
 * 2026-12-21, with Jobber's "Key information" popup and its tick: "add
 * complete task on inspection app under task"). Sent to Jobber on the click,
 * by a mutation read from Jobber's own schema; this app's copy follows only
 * what Jobber took.
 *
 * Every name and address here is made up.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const USER = { id: '20000000-0000-4000-8000-000000000001', organizationId: ORG };
const NOW = new Date('2026-12-21T21:00:00.000Z');

const scalar = (name: string) => ({ name, kind: 'SCALAR', ofType: null });
const object = (name: string) => ({ name, kind: 'OBJECT', ofType: null });
const input = (name: string) => ({ name, kind: 'INPUT_OBJECT', ofType: null });
const nonNull = (ofType: unknown) => ({ name: null, kind: 'NON_NULL', ofType });
const list = (ofType: unknown) => ({ name: null, kind: 'LIST', ofType });

/** Jobber's schema with a mutation of its own for each direction, as a visit has. */
const OWN = {
  mutations: [
    { name: 'taskCreate', args: [{ name: 'input', type: nonNull(input('TaskCreateInput')) }], type: object('TaskCreatePayload') },
    { name: 'taskComplete', args: [{ name: 'taskId', type: nonNull(scalar('EncodedId')) }], type: object('TaskCompletePayload') },
    { name: 'taskUncomplete', args: [{ name: 'taskId', type: nonNull(scalar('EncodedId')) }], type: object('TaskUncompletePayload') },
    { name: 'visitComplete', args: [{ name: 'visitId', type: nonNull(scalar('EncodedId')) }], type: object('VisitCompletePayload') },
  ],
  types: {
    TaskCompletePayload: { fields: [{ name: 'task', type: object('Task') }, { name: 'userErrors', type: list(object('MutationErrors')) }] },
    TaskUncompletePayload: { fields: [{ name: 'userErrors', type: list(object('MutationErrors')) }] },
  },
};

/** Jobber's schema with only an edit, whose changes hold the tick. */
const EDIT = {
  mutations: [
    {
      name: 'taskEdit',
      args: [
        { name: 'taskId', type: nonNull(scalar('EncodedId')) },
        { name: 'input', type: nonNull(input('TaskEditInput')) },
      ],
      type: object('TaskEditPayload'),
    },
    { name: 'taskDelete', args: [{ name: 'taskIds', type: nonNull(list(nonNull(scalar('EncodedId')))) }], type: object('TaskDeletePayload') },
  ],
  types: {
    TaskEditInput: { inputFields: [{ name: 'title', type: scalar('String') }, { name: 'isComplete', type: scalar('Boolean') }] },
    TaskEditPayload: { fields: [{ name: 'task', type: object('Task') }, { name: 'userErrors', type: nonNull(list(object('MutationErrors'))) }] },
  },
};

type Schema = { mutations: unknown[]; types: Record<string, unknown> };

/** Answers introspection from `schema`; anything else is a mutation, answered by `mutate`. */
function jobber(schema: Schema, mutate: (query: string, variables: Record<string, unknown>) => unknown = () => ({})) {
  return jest.fn(async (_organizationId: string, query: string, variables: Record<string, unknown> = {}) => {
    if (query.includes('TaskCompleteShape')) return { __type: { fields: schema.mutations } };
    if (query.includes('TaskCompleteFields')) {
      const named = (alias: string) => schema.types[new RegExp(`${alias}: __type\\(name: "(\\w+)"\\)`).exec(query)?.[1] ?? ''] ?? null;
      return { payload: named('payload'), input: named('input') };
    }
    return mutate(query, variables);
  });
}

const ask = (schema: Schema) => {
  const request = jobber(schema);
  return (query: string, variables?: Record<string, unknown>) => request(ORG, query, variables) as Promise<never>;
};

const task = (over: Record<string, unknown> = {}) => ({
  id: 'task-keys',
  title: 'Key information',
  instructions: '1 Example St (Key #2)',
  startAt: '2026-12-18T06:00:00Z',
  endAt: '2026-12-19T05:59:59Z',
  allDay: true,
  isComplete: false,
  client: { id: 'client-office', name: 'EXAMPLE OFFICE' },
  assignedUsers: { nodes: [{ id: 'ju-ada', email: { raw: 'ada@example.test' }, name: { full: 'Ada L.' } }] },
  ...over,
});

const ENV = [
  'JOBBER_SCHEDULE_EDITS',
  'JOBBER_SYNC_ENABLED',
  'JOBBER_PUSH_EDITS_ENABLED',
  'JOBBER_SCHEDULE_EDITS_LIVE_ONLY',
  'JOBBER_CLIENT_ID',
  'JOBBER_CLIENT_SECRET',
  'JOBBER_OAUTH_REDIRECT_URI',
  'JOBBER_API_VERSION',
] as const;
const before = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

function build(stored: unknown = task(), request = jobber(OWN, () => ({ taskComplete: { task: { id: 'task-keys', isComplete: true }, userErrors: [] } }))) {
  const prisma = {
    jobberTask: {
      findFirst: jest.fn().mockResolvedValue(stored ? { id: 'row-1', payload: stored } : null),
      updateMany: jest.fn().mockReturnValue('update'),
    },
    auditLog: { create: jest.fn().mockReturnValue('audit') },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const client = { request, requestDetailed: jest.fn() };
  const mutations = () => request.mock.calls.filter(([, query]) => /^\s*mutation/.test(query));
  return { service: new JobberTaskService(prisma as never, client as never), prisma, client, mutations };
}

beforeEach(() => {
  process.env.JOBBER_SCHEDULE_EDITS = 'live';
  process.env.JOBBER_SYNC_ENABLED = 'true';
  process.env.JOBBER_PUSH_EDITS_ENABLED = 'true';
  delete process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY;
  process.env.JOBBER_CLIENT_ID = 'id';
  process.env.JOBBER_CLIENT_SECRET = 'secret';
  process.env.JOBBER_OAUTH_REDIRECT_URI = 'https://example.test/callback';
  process.env.JOBBER_API_VERSION = '2025-01-20';
});

afterAll(() => {
  for (const name of ENV) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
});

describe("the mutation that ticks a Jobber task, written from Jobber's schema", () => {
  it("uses a mutation of the task's own for each direction, and reads the task back where the answer gives it", async () => {
    const done = await taskCompleteCall(ask(OWN), true);
    expect(done.field).toBe('taskComplete');
    expect(done.readsTask).toBe(true);
    expect(done.mutation).toContain('mutation TickTask($id: EncodedId!)');
    expect(done.mutation).toContain('taskComplete(taskId: $id)');
    expect(done.mutation).toContain('isComplete');
    expect(done.variables('task-keys')).toEqual({ id: 'task-keys' });

    const undone = await taskCompleteCall(ask(OWN), false);
    expect(undone.field).toBe('taskUncomplete');
    expect(undone.readsTask).toBe(false);
    expect(undone.mutation).toContain('userErrors');
    expect(undone.mutation).not.toContain('isComplete');
  });

  it('uses the edit when that is where Jobber keeps the tick, and sends the tick alone', async () => {
    const call = await taskCompleteCall(ask(EDIT), false);
    expect(call.field).toBe('taskEdit');
    expect(call.mutation).toContain('mutation TickTask($id: EncodedId!, $input: TaskEditInput!)');
    expect(call.mutation).toContain('taskEdit(taskId: $id, input: $input)');
    expect(call.variables('task-keys')).toEqual({ id: 'task-keys', input: { isComplete: false } });
  });

  it('takes one mutation with a Boolean of its own for both directions', async () => {
    const schema = {
      mutations: [
        {
          name: 'taskEditCompleteness',
          args: [
            { name: 'ids', type: nonNull(list(nonNull(scalar('EncodedId')))) },
            { name: 'isComplete', type: nonNull(scalar('Boolean')) },
          ],
          type: object('TaskCompletenessPayload'),
        },
      ],
      types: { TaskCompletenessPayload: { fields: [{ name: 'userErrors', type: list(object('MutationErrors')) }] } },
    };
    const call = await taskCompleteCall(ask(schema), false);
    expect(call.mutation).toContain('mutation TickTask($id: [EncodedId!]!, $completed: Boolean!)');
    expect(call.mutation).toContain('taskEditCompleteness(ids: $id, isComplete: $completed)');
    expect(call.variables('task-keys')).toEqual({ id: ['task-keys'], completed: false });
  });

  it('refuses in words, naming what Jobber does have, when it has no way to tick a task', async () => {
    const schema = { mutations: [OWN.mutations[0], EDIT.mutations[1]], types: {} };
    await expect(taskCompleteCall(ask(schema), true)).rejects.toMatchObject({
      code: 'JOBBER_TASK_COMPLETE_UNAVAILABLE',
      message: expect.stringContaining('taskCreate, taskDelete'),
    });
  });

  it('refuses an edit that has no tick, or that insists on something else', async () => {
    const without = { ...EDIT, types: { ...EDIT.types, TaskEditInput: { inputFields: [{ name: 'title', type: scalar('String') }] } } };
    await expect(taskCompleteCall(ask(without), true)).rejects.toThrow('has no tick for completed');
    const insists = {
      ...EDIT,
      types: {
        ...EDIT.types,
        TaskEditInput: { inputFields: [{ name: 'title', type: nonNull(scalar('String')) }, { name: 'isComplete', type: scalar('Boolean') }] },
      },
    };
    await expect(taskCompleteCall(ask(insists), true)).rejects.toThrow('also needs title');
  });

  it('asks only by introspection', async () => {
    const request = jobber(OWN);
    await taskCompleteCall((query, variables) => request(ORG, query, variables) as Promise<never>, true);
    expect(request).toHaveBeenCalledTimes(2);
    for (const [, query] of request.mock.calls) expect(query).toMatch(/^query \w+ \{ (__type|payload: __type)/);
  });
});

describe("Completed ticked on one of Jobber's tasks", () => {
  it('sends Jobber one mutation, then makes its own copy say the same, audited', async () => {
    const { service, prisma, mutations } = build();

    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).resolves.toEqual({ completed: true, sent: true });

    expect(prisma.jobberTask.findFirst.mock.calls[0][0].where).toEqual({ organizationId: ORG, jobberTaskId: 'task-keys' });
    expect(mutations()).toHaveLength(1);
    expect(mutations()[0]![0]).toBe(ORG);
    expect(mutations()[0]![2]).toEqual({ id: 'task-keys' });
    expect(prisma.jobberTask.updateMany).toHaveBeenCalledWith({
      where: { id: 'row-1', organizationId: ORG },
      data: { payload: expect.objectContaining({ id: 'task-keys', isComplete: true, title: 'Key information' }) },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG,
      actorUserId: USER.id,
      action: 'JOBBER_TASK_COMPLETED',
      entityType: 'JobberTask',
      entityId: 'task-keys',
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(['update', 'audit']);
  });

  it('many ticks in an hour: Jobber is asked for its schema once, and for one mutation a tick', async () => {
    const { service, client, mutations } = build();
    for (let n = 0; n < 40; n += 1)
      await service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, new Date(NOW.getTime() + n * 60_000));
    expect(mutations()).toHaveLength(40);
    expect(client.request).toHaveBeenCalledTimes(42);
    // Past the hour the schema is read again.
    await service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, new Date(NOW.getTime() + 61 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(45);
  });

  it('asks Jobber nothing for a task that is already as asked', async () => {
    const { service, prisma, client } = build(task({ isComplete: true }));
    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).resolves.toEqual({ completed: true, sent: false });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('keeps nothing when Jobber refuses, and says what Jobber said', async () => {
    const { service, prisma } = build(task(), jobber(OWN, () => ({ taskComplete: { task: null, userErrors: [{ message: 'The task is locked.' }] } })));
    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).rejects.toMatchObject({
      code: 'JOBBER_USER_ERROR',
      message: 'Jobber did not take it: The task is locked.',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not believe a tick the task Jobber gives back does not have', async () => {
    const { service, prisma } = build(task(), jobber(OWN, () => ({ taskComplete: { task: { id: 'task-keys', isComplete: false }, userErrors: [] } })));
    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).rejects.toMatchObject({ code: 'JOBBER_TASK_UNCHANGED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("names no task to Jobber that the sync has not stored for this organization", async () => {
    const { service, client } = build(null);
    await expect(service.complete(USER as never, { jobberTaskId: 'somebody-elses', completed: true }, NOW)).rejects.toMatchObject({
      code: 'JOBBER_TASK_NOT_FOUND',
    });
    expect(client.request).not.toHaveBeenCalled();
  });

  it.each([
    ['the Schedule is in test', 'JOBBER_SCHEDULE_EDITS', 'test', 'JOBBER_SCHEDULE_EDITS_OFF'],
    ['the Schedule is off', 'JOBBER_SCHEDULE_EDITS', 'off', 'JOBBER_SCHEDULE_EDITS_OFF'],
    ['pushes are off', 'JOBBER_PUSH_EDITS_ENABLED', 'false', 'JOBBER_PUSHES_OFF'],
    ['the sync is off', 'JOBBER_SYNC_ENABLED', 'false', 'JOBBER_PUSHES_OFF'],
  ])('sends nothing while %s', async (_what, name, value, code) => {
    process.env[name] = value;
    const { service, prisma, client } = build();
    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).rejects.toMatchObject({ code });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.jobberTask.findFirst).not.toHaveBeenCalled();
  });

  it("holds to the first live test's people: a task that is somebody else's is not sent, theirs is", async () => {
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'ju-ben';
    const other = build();
    await expect(other.service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).rejects.toMatchObject({
      code: 'JOBBER_SCHEDULE_EDITS_GUARDED',
    });
    expect(other.client.request).not.toHaveBeenCalled();

    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'ADA@example.test';
    const theirs = build();
    await expect(theirs.service.complete(USER as never, { jobberTaskId: 'task-keys', completed: true }, NOW)).resolves.toMatchObject({ sent: true });
  });

  it('refuses a request that does not say which task or which way', async () => {
    const { service, client } = build();
    await expect(service.complete(USER as never, { completed: true }, NOW)).rejects.toMatchObject({ code: 'JOBBER_TASK_INVALID' });
    await expect(service.complete(USER as never, { jobberTaskId: 'task-keys', completed: 'yes' }, NOW)).rejects.toMatchObject({ code: 'JOBBER_TASK_INVALID' });
    expect(client.request).not.toHaveBeenCalled();
  });
});
