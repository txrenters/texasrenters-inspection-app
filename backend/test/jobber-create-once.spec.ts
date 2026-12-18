import { JobberError } from '../src/integrations/jobber/jobber.errors';
import {
  CLOCK_SLACK_MS,
  CREATE_OUTCOME_UNCLEAR,
  createOnce,
  madeListQuery,
  madeSince,
  wentUnanswered,
  type CreateOnce,
  type MadeKind,
} from '../src/integrations/jobber/jobber-create-once';

/**
 * A job or a visit Jobber was asked to make and never answered about (the
 * project review, 2026-12-18).
 *
 * The outbound worker sent `jobCreate` and `visitCreate` again after a
 * timeout, up to six times, without asking whether the first one was made.
 * Every id, title and time here is invented.
 */

const ASKED = new Date('2026-12-18T15:00:00.000Z');
const TITLE = 'Zone 1 - Q1 2027 Tenant Benefit Package';
const unanswered = () => new JobberError('Jobber could not be reached.', 'JOBBER_UNREACHABLE', 504, true);

const field = (name: string, ...args: string[]) => ({ name, args: args.map((arg) => ({ name: arg })) });
/** Jobber's schema as this app needs it for the look-up. */
const schema = (what: MadeKind, overrides: Record<string, unknown> = {}) => ({
  root: { fields: [field(what === 'job' ? 'property' : 'job', 'id')] },
  parent: { fields: [field(what === 'job' ? 'jobs' : 'visits', 'first', 'after', 'filter')] },
  made: { fields: [{ name: 'id' }, { name: 'title' }, { name: 'createdAt' }] },
  ...overrides,
});

interface Node {
  id: string;
  title?: string | null;
  createdAt?: string | null;
}
const page = (what: MadeKind, nodes: Node[], next: string | null = null) => {
  const listed = { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } };
  return what === 'job' ? { property: { jobs: listed } } : { job: { visits: listed } };
};

/** Jobber, answering the schema question and then each page in turn. */
function jobber(what: MadeKind, pages: unknown[], shape: unknown = schema(what)) {
  const asked: { query: string; variables?: Record<string, unknown> }[] = [];
  const waiting = [...pages];
  const ask = async <T>(query: string, variables?: Record<string, unknown>) => {
    asked.push({ query, variables });
    if (query.includes('__type')) return shape as T;
    if (!waiting.length) throw new Error('Jobber was asked for a page the test did not expect.');
    return waiting.shift() as T;
  };
  return { ask, asked, lists: () => asked.filter((call) => !call.query.includes('__type')) };
}

const nobodys = async () => [] as string[];
const minutesAfter = (minutes: number) => new Date(ASKED.getTime() + minutes * 60_000).toISOString();

describe('whether Jobber may have done what it was asked', () => {
  it('may have, when it could not be reached or timed out', () => {
    expect(wentUnanswered(unanswered())).toBe(true);
  });

  it('may have, when a gateway answered for it', () => {
    expect(wentUnanswered(new JobberError('Jobber is temporarily unavailable.', 'JOBBER_REQUEST_FAILED', 504, true))).toBe(true);
    expect(wentUnanswered(new JobberError('Jobber is temporarily unavailable.', 'JOBBER_REQUEST_FAILED', 502, true))).toBe(true);
  });

  it('did not, when it answered: a refusal, a rate limit, a rejected query', () => {
    expect(wentUnanswered(new JobberError('Jobber rejected the update.', 'JOBBER_USER_ERROR', 422))).toBe(false);
    expect(wentUnanswered(new JobberError('Jobber rate limit was reached.', 'JOBBER_REQUEST_FAILED', 429, true))).toBe(false);
    expect(wentUnanswered(new JobberError('Jobber rejected the query.', 'JOBBER_GRAPHQL_ERROR', 429, true))).toBe(false);
    expect(wentUnanswered(new Error('something else'))).toBe(false);
  });
});

describe.each(['job', 'visit'] as const)('what Jobber made since it was asked: a %s', (what) => {
  const where = { parentId: 'parent-1', title: TITLE, since: ASKED };

  it('is the one with this title made after the request', async () => {
    const { ask, lists } = jobber(what, [
      page(what, [
        { id: 'old', title: TITLE, createdAt: '2026-09-18T15:00:00.000Z' },
        { id: 'other', title: 'Gutter cleaning', createdAt: minutesAfter(1) },
        { id: 'made', title: TITLE, createdAt: minutesAfter(1) },
      ]),
    ]);

    await expect(madeSince(ask, what, where, nobodys)).resolves.toBe('made');
    expect(lists()[0]?.variables).toEqual({ id: 'parent-1', after: null });
  });

  it('is none when nothing with this title was made since', async () => {
    const { ask } = jobber(what, [page(what, [{ id: 'old', title: TITLE, createdAt: '2026-09-18T15:00:00.000Z' }])]);
    await expect(madeSince(ask, what, where, nobodys)).resolves.toBeNull();
  });

  it('allows for Jobber\'s clock reading a little behind this one', async () => {
    const inside = new Date(ASKED.getTime() - CLOCK_SLACK_MS + 1000).toISOString();
    const outside = new Date(ASKED.getTime() - CLOCK_SLACK_MS - 1000).toISOString();
    const { ask } = jobber(what, [
      page(what, [
        { id: 'too-early', title: TITLE, createdAt: outside },
        { id: 'made', title: TITLE, createdAt: inside },
      ]),
    ]);
    await expect(madeSince(ask, what, where, nobodys)).resolves.toBe('made');
  });

  it('reads the title as Jobber shows it: ends trimmed, runs of spaces as one', async () => {
    const { ask } = jobber(what, [page(what, [{ id: 'made', title: ` Zone 1 -  Q1 2027 Tenant Benefit Package `, createdAt: minutesAfter(0) }])]);
    await expect(madeSince(ask, what, where, nobodys)).resolves.toBe('made');
  });

  it('leaves out one that is already another record\'s here', async () => {
    // Two bookings of one title in the same minutes: the other task's is not this one's.
    const { ask } = jobber(what, [
      page(what, [
        { id: 'theirs', title: TITLE, createdAt: minutesAfter(1) },
        { id: 'made', title: TITLE, createdAt: minutesAfter(2) },
      ]),
    ]);
    const known = jest.fn(async () => ['theirs']);

    await expect(madeSince(ask, what, where, known)).resolves.toBe('made');
    // Asked only about the ones that fit.
    expect(known).toHaveBeenCalledWith(['theirs', 'made']);
  });

  it('is none when the only one that fits is somebody else\'s', async () => {
    const { ask } = jobber(what, [page(what, [{ id: 'theirs', title: TITLE, createdAt: minutesAfter(1) }])]);
    await expect(madeSince(ask, what, where, async () => ['theirs'])).resolves.toBeNull();
  });

  it('stops for a person when two could be it', async () => {
    const { ask } = jobber(what, [
      page(what, [
        { id: 'one', title: TITLE, createdAt: minutesAfter(1) },
        { id: 'two', title: TITLE, createdAt: minutesAfter(3) },
      ]),
    ]);
    await expect(madeSince(ask, what, where, nobodys)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR, retryable: false });
  });

  it('reads every page before saying there is none', async () => {
    const { ask, lists } = jobber(what, [
      page(what, [{ id: 'old', title: TITLE, createdAt: '2026-09-18T15:00:00.000Z' }], 'cursor-1'),
      page(what, [{ id: 'made', title: TITLE, createdAt: minutesAfter(1) }]),
    ]);

    await expect(madeSince(ask, what, where, nobodys)).resolves.toBe('made');
    expect(lists().map((call) => call.variables?.after)).toEqual([null, 'cursor-1']);
  });

  it('stops for a person when the list is too long to read whole', async () => {
    const endless = Array.from({ length: 10 }, (_, index) => page(what, [], `cursor-${index}`));
    const { ask, lists } = jobber(what, endless);

    await expect(madeSince(ask, what, where, nobodys)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR });
    // Bounded: six pages and no more.
    expect(lists()).toHaveLength(6);
  });

  it('stops for a person when Jobber does not say when one of this title was made', async () => {
    const { ask } = jobber(what, [page(what, [{ id: 'undated', title: TITLE, createdAt: null }])]);
    await expect(madeSince(ask, what, where, nobodys)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR });
  });

  it('stops for a person when what it was to be made on is gone from Jobber', async () => {
    const { ask } = jobber(what, [what === 'job' ? { property: null } : { job: null }]);
    await expect(madeSince(ask, what, where, nobodys)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR });
  });

  it.each([
    ['the list cannot be paged', { parent: { fields: [field(what === 'job' ? 'jobs' : 'visits', 'first')] } }],
    ['there is no such list', { parent: { fields: [field('notes', 'first', 'after')] } }],
    ['what is listed has no made-at time', { made: { fields: [{ name: 'id' }, { name: 'title' }] } }],
    ['it cannot be asked for by id', { root: { fields: [field('account')] } }],
  ])('asks for nothing, and stops for a person, when Jobber\'s schema says %s', async (_why, overrides) => {
    const { ask, lists } = jobber(what, [], schema(what, overrides));

    await expect(madeListQuery(ask, what)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR });
    // A query written by guess reads as "Jobber has none", which makes the second one.
    expect(lists()).toEqual([]);
  });
});

describe.each(['job', 'visit'] as const)('making a %s once', (what) => {
  function setting(overrides: Partial<CreateOnce> = {}, pages: unknown[] = []) {
    const { ask, asked } = jobber(what, pages);
    const marks: (Date | null)[] = [];
    const create = jest.fn(async () => 'new-1');
    const options: CreateOnce = {
      what,
      parentId: 'parent-1',
      title: TITLE,
      unansweredAt: null,
      ask,
      known: nobodys,
      create,
      mark: async (at) => void marks.push(at),
      now: () => ASKED,
      ...overrides,
    };
    return { options, asked, marks, create: options.create as jest.Mock };
  }

  it('writes down that it is asking before it asks, and asks Jobber nothing else', async () => {
    const order: string[] = [];
    const { options, asked } = setting({
      mark: async (at) => void order.push(`mark:${at?.toISOString() ?? 'null'}`),
      create: jest.fn(async () => {
        order.push('create');
        return 'new-1';
      }),
    });

    await expect(createOnce(options)).resolves.toEqual({ id: 'new-1', found: false });
    // A request cut off by a restart leaves no error to catch: the mark is already there.
    expect(order).toEqual([`mark:${ASKED.toISOString()}`, 'create']);
    expect(asked).toEqual([]);
  });

  it('keeps the mark when Jobber does not answer', async () => {
    const { options, marks } = setting({ create: jest.fn().mockRejectedValue(unanswered()) });

    await expect(createOnce(options)).rejects.toMatchObject({ code: 'JOBBER_UNREACHABLE' });
    expect(marks).toEqual([ASKED]);
  });

  it('clears the mark when Jobber answers no', async () => {
    const refused = new JobberError('Jobber rejected the update.', 'JOBBER_USER_ERROR', 422);
    const { options, marks } = setting({ create: jest.fn().mockRejectedValue(refused) });

    await expect(createOnce(options)).rejects.toBe(refused);
    expect(marks).toEqual([ASKED, null]);
  });

  it('takes the one Jobber made the first time, and makes no second', async () => {
    const { options, create, marks } = setting({ unansweredAt: ASKED }, [
      page(what, [{ id: 'made', title: TITLE, createdAt: minutesAfter(1) }]),
    ]);

    await expect(createOnce(options)).resolves.toEqual({ id: 'made', found: true });
    expect(create).not.toHaveBeenCalled();
    // The caller clears the mark in the write that keeps the id.
    expect(marks).toEqual([]);
  });

  it('makes it when Jobber made none the first time, keeping the first request\'s time', async () => {
    const { options, create, marks } = setting({ unansweredAt: ASKED }, [page(what, [])]);

    await expect(createOnce(options)).resolves.toEqual({ id: 'new-1', found: false });
    expect(create).toHaveBeenCalledTimes(1);
    // Not moved later: a second silence must still find what the first request made.
    expect(marks).toEqual([]);
  });

  it('makes nothing when it cannot tell, however many times it is tried', async () => {
    const two = () => page(what, [
      { id: 'one', title: TITLE, createdAt: minutesAfter(1) },
      { id: 'two', title: TITLE, createdAt: minutesAfter(2) },
    ]);
    const { options, create } = setting({ unansweredAt: ASKED }, [two(), two(), two()]);

    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(createOnce(options)).rejects.toMatchObject({ code: CREATE_OUTCOME_UNCLEAR });
    expect(create).not.toHaveBeenCalled();
  });

  it('makes nothing while Jobber cannot be asked what it made', async () => {
    const { options, create, marks } = setting({ unansweredAt: ASKED, ask: jest.fn().mockRejectedValue(unanswered()) as never });

    // Still down: tried again later, mark as it was.
    await expect(createOnce(options)).rejects.toMatchObject({ code: 'JOBBER_UNREACHABLE', retryable: true });
    expect(create).not.toHaveBeenCalled();
    expect(marks).toEqual([]);
  });
});
