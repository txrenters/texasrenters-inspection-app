import { JobberError } from './jobber.errors';

/**
 * A job or a visit Jobber was asked to make and never answered about (the
 * project review, 2026-12-18).
 *
 * No answer is not a refusal. A `jobCreate` that timed out at thirty seconds
 * may have been made at thirty-one, and the outbound worker sent it again on
 * the next attempt -- up to six times, with nobody watching -- so one slow
 * afternoon at Jobber could leave a home with the same job several times over.
 * The same for `visitCreate`, on every retry.
 *
 * So the task writes down when it asks (`jobCreateUnansweredAt`,
 * `visitCreateUnansweredAt`), before the request leaves: a process stopped
 * mid-request by a deploy is covered as a timeout is. Jobber answering either
 * way clears it. One still set on the next attempt has Jobber asked what it
 * made since then, and:
 * - exactly one that fits, and is nobody else's here: that is the one, and
 *   nothing more is made;
 * - none: it was never made, and it is made now;
 * - more than one, a list too long to read whole, or a Jobber that cannot be
 *   asked: nothing is made and nothing is guessed. The task stops for a person
 *   with `JOBBER_CREATE_OUTCOME_UNCLEAR`.
 *
 * "Fits" is the same title, under the same property (a job) or job (a visit),
 * made no earlier than the request less two minutes for the two clocks.
 *
 * How a property lists its jobs is asked of Jobber's schema and not guessed,
 * as `clientCreateCalls` does: a guess that is wrong reads as "Jobber has
 * none", which is the one answer that makes a second job.
 *
 * Calls to Jobber: none on a create that is answered. After one that was not,
 * one read of the schema and up to `MAX_PAGES` pages of the list, once an
 * attempt, at most six attempts. Not a billed provider.
 */

export const CREATE_OUTCOME_UNCLEAR = 'JOBBER_CREATE_OUTCOME_UNCLEAR';

/** How much earlier than the request Jobber's own "made at" may read. */
export const CLOCK_SLACK_MS = 2 * 60_000;
const PAGE = 50;
const MAX_PAGES = 6;

type Ask = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
export type MadeKind = 'job' | 'visit';

/**
 * Whether Jobber may have done what it was asked: it could not be reached, or
 * the request died in between (a gateway's 5xx). A refusal it put into words,
 * a rate limit and a rejected query are answers, and nothing was made.
 */
export function wentUnanswered(error: unknown): boolean {
  if (!(error instanceof JobberError)) return false;
  if (error.code === 'JOBBER_UNREACHABLE') return true;
  return error.code === 'JOBBER_REQUEST_FAILED' && error.providerStatus >= 500;
}

const unclear = (what: MadeKind, why: string) =>
  new JobberError(
    `Jobber did not answer when asked to make this ${what}, and ${why} Nothing more was sent. Look for the ${what} in Jobber before sending this again.`,
    CREATE_OUTCOME_UNCLEAR,
    409,
  );

interface ShapeField {
  name: string;
  args: { name: string }[];
}
interface Shape {
  root: { fields: ShapeField[] | null } | null;
  parent: { fields: ShapeField[] | null } | null;
  made: { fields: { name: string }[] | null } | null;
}

const SHAPES: Record<MadeKind, { root: string; parentType: string; list: string; madeType: string }> = {
  // A property's jobs.
  job: { root: 'property', parentType: 'Property', list: 'jobs', madeType: 'Job' },
  // A job's visits.
  visit: { root: 'job', parentType: 'Job', list: 'visits', madeType: 'Visit' },
};

/** The query that lists what a property or a job holds, written from Jobber's schema. Introspection only. */
export async function madeListQuery(ask: Ask, what: MadeKind): Promise<string> {
  const { root, parentType, list, madeType } = SHAPES[what];
  const shape = await ask<Shape>(
    `query MadeListShape {
      root: __type(name: "Query") { fields { name args { name } } }
      parent: __type(name: "${parentType}") { fields { name args { name } } }
      made: __type(name: "${madeType}") { fields { name } }
    }`,
  );
  const byId = shape.root?.fields?.find((field) => field.name === root);
  const listed = shape.parent?.fields?.find((field) => field.name === list);
  const has = (name: string) => shape.made?.fields?.some((field) => field.name === name) ?? false;
  if (
    !byId?.args.some((arg) => arg.name === 'id') ||
    !listed ||
    !['first', 'after'].every((name) => listed.args.some((arg) => arg.name === name)) ||
    !has('title') ||
    !has('createdAt')
  )
    throw unclear(what, `Jobber cannot be asked from here whether it made one.`);
  return `
  query MadeSince($id: EncodedId!, $after: String) {
    ${root}(id: $id) {
      ${list}(first: ${PAGE}, after: $after) {
        nodes {
          id
          title
          createdAt
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;
}

interface MadeNode {
  id: string;
  title?: string | null;
  createdAt?: string | null;
}
interface MadePage {
  nodes: MadeNode[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}

/** Titles compared as Jobber shows them: ends trimmed, runs of spaces as one. */
const sameTitle = (left: string | null | undefined, right: string | null | undefined) =>
  (left ?? '').trim().replace(/\s+/g, ' ') === (right ?? '').trim().replace(/\s+/g, ' ');

/**
 * The one job or visit Jobber made for this request, or null when it made none.
 *
 * `known` is given the ids that fit and answers with those already somebody's
 * here -- another task's, an inspection's, a stop's: a second booking of the
 * same title made in the same minutes is not this one.
 */
export async function madeSince(
  ask: Ask,
  what: MadeKind,
  where: { parentId: string; title: string | null; since: Date },
  known: (ids: string[]) => Promise<string[]>,
): Promise<string | null> {
  const query = await madeListQuery(ask, what);
  const { root, list } = SHAPES[what];
  const earliest = where.since.getTime() - CLOCK_SLACK_MS;
  const fits: string[] = [];
  let after: string | null = null;
  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) throw unclear(what, `Jobber's list is too long to read whole.`);
    const answer: Record<string, Record<string, MadePage> | null> = await ask(query, { id: where.parentId, after });
    const listed: MadePage | undefined = answer[root]?.[list];
    // The property or the job itself is not there: nothing can be said about what it holds.
    if (!listed) throw unclear(what, `Jobber no longer has what it was to be made on.`);
    for (const node of listed.nodes) {
      if (!sameTitle(node.title, where.title)) continue;
      const madeAt = node.createdAt ? Date.parse(node.createdAt) : Number.NaN;
      if (Number.isNaN(madeAt)) throw unclear(what, `Jobber does not say when one with this title was made.`);
      if (madeAt >= earliest) fits.push(node.id);
    }
    if (!listed.pageInfo.hasNextPage) break;
    after = listed.pageInfo.endCursor ?? null;
    if (!after) throw unclear(what, `Jobber's list could not be read whole.`);
  }
  if (!fits.length) return null;
  const taken = new Set(await known(fits));
  const free = fits.filter((id) => !taken.has(id));
  if (free.length > 1) throw unclear(what, `Jobber has ${free.length} that could be it.`);
  return free[0] ?? null;
}

export interface CreateOnce {
  what: MadeKind;
  /** The property a job is made on; the job a visit is made on. */
  parentId: string;
  title: string | null;
  /** The task's mark as it was read for this attempt. */
  unansweredAt: Date | null;
  ask: Ask;
  known(ids: string[]): Promise<string[]>;
  /** Sends the mutation and answers with the new id; throws on a refusal. */
  create(): Promise<string>;
  /** Writes the task's mark. */
  mark(at: Date | null): Promise<unknown>;
  now?: () => Date;
}

/**
 * Makes it, unless Jobber already did.
 *
 * Answers with the id either way, and whether it was found and not made. The
 * mark is left set on success: the caller clears it in the same write that
 * keeps the id, so the two cannot come apart.
 */
export async function createOnce(options: CreateOnce): Promise<{ id: string; found: boolean }> {
  const { what, parentId, title, unansweredAt } = options;
  if (unansweredAt) {
    const found = await madeSince(options.ask, what, { parentId, title, since: unansweredAt }, options.known);
    if (found) return { id: found, found: true };
  } else {
    // Before it is sent: a request cut off by a restart leaves no error to catch.
    await options.mark((options.now ?? (() => new Date()))());
  }
  try {
    return { id: await options.create(), found: false };
  } catch (error) {
    // An answer, and it was no: nothing was made by this request, and the
    // look-up above found nothing from an earlier one.
    if (!wentUnanswered(error)) await options.mark(null);
    throw error;
  }
}
