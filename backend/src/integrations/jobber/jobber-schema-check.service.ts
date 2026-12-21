import { Inject, Injectable } from '@nestjs/common';

import { withTenant } from '../../database/tenant-context';
import { JobberClient } from './jobber.client';

/**
 * The inputs a visit is edited with, and the records the job and client pages read.
 *
 * And a task's (2026-12-08): the office asked for Jobber's "Key information"
 * task on the Schedule. `Query.tasks(filter: TaskFilterAttributes, sort:
 * TaskSortInput)` is known to exist; how it is asked for one day is not, and is
 * read here before a query is written against it.
 */
export const SCHEMA_CHECK_INPUTS = [
  'VisitEditAttributes',
  'VisitEditScheduleInput',
  'VisitCreateAttributes',
  'ScheduledItemAttributes',
  'TaskFilterAttributes',
  'TaskSortInput',
] as const;
export const SCHEMA_CHECK_TYPES = ['Visit', 'Job', 'JobNote', 'Client', 'ClientNote', 'TimeSheetEntry', 'Expense', 'JobCosting', 'Task'] as const;
/** Mutations worth reading for a way to give a visit a new place in the day, or to tick a task (2026-12-21). */
const MUTATION_WORDS = /visit|schedul|order|sort|position|route|assign|task/i;
/** One reading is kept this long: the schema does not change by the minute. */
const KEEP_MS = 60 * 60_000;

interface TypeRef {
  name: string | null;
  kind: string;
  ofType?: TypeRef | null;
}
const TYPE_REF = 'name kind ofType { name kind ofType { name kind ofType { name kind } } }';
const named = (type: TypeRef | null | undefined): string => {
  if (!type) return '?';
  if (type.kind === 'NON_NULL') return `${named(type.ofType)}!`;
  if (type.kind === 'LIST') return `[${named(type.ofType)}]`;
  return type.name ?? '?';
};

export interface JobberSchemaCheck {
  readAt: string;
  /** Each input's fields as `name: Type`; null for a name Jobber does not have. */
  inputs: Record<string, string[] | null>;
  types: Record<string, string[] | null>;
  /** `name(arg: Type, ...)` for every mutation that could bear on a visit's place. */
  mutations: string[];
}

/**
 * What Jobber's live schema has for the things this app guessed at (2026-12-05).
 *
 * Twice in two days a name was sent that Jobber does not have -- the order of
 * a dragged visit came back "Jobber rejected the query" -- because there was no
 * way to ask Jobber first. This asks: introspection only, of a fixed list of
 * names. It reads no record and changes nothing.
 *
 * Sixteen queries a reading, one reading an hour an organization however often
 * it is opened. Jobber's API is rate-limited, not billed.
 */
@Injectable()
export class JobberSchemaCheckService {
  private readonly kept = new Map<string, { at: number; check: JobberSchemaCheck }>();

  constructor(@Inject(JobberClient) private readonly client: JobberClient) {}

  async check(organizationId: string, now = new Date()): Promise<JobberSchemaCheck> {
    const held = this.kept.get(organizationId);
    if (held && now.getTime() - held.at < KEEP_MS) return held.check;

    const ask = <T>(query: string) => withTenant(organizationId, () => this.client.request<T>(organizationId, query, {}));
    const inputs: JobberSchemaCheck['inputs'] = {};
    for (const name of SCHEMA_CHECK_INPUTS) {
      const data = await ask<{ __type: { inputFields: { name: string; type: TypeRef }[] | null } | null }>(
        `query SchemaInput { __type(name: "${name}") { inputFields { name type { ${TYPE_REF} } } } }`,
      );
      inputs[name] = data.__type?.inputFields?.map((field) => `${field.name}: ${named(field.type)}`) ?? null;
    }
    const types: JobberSchemaCheck['types'] = {};
    for (const name of SCHEMA_CHECK_TYPES) {
      const data = await ask<{ __type: { fields: { name: string; type: TypeRef }[] | null } | null }>(
        `query SchemaType { __type(name: "${name}") { fields { name type { ${TYPE_REF} } } } }`,
      );
      types[name] = data.__type?.fields?.map((field) => `${field.name}: ${named(field.type)}`) ?? null;
    }
    const root = await ask<{ __type: { fields: { name: string; args: { name: string; type: TypeRef }[] }[] } | null }>(
      `query SchemaMutations { __type(name: "Mutation") { fields { name args { name type { ${TYPE_REF} } } } } }`,
    );
    const mutations = (root.__type?.fields ?? [])
      .filter((field) => MUTATION_WORDS.test(field.name))
      .map((field) => `${field.name}(${field.args.map((arg) => `${arg.name}: ${named(arg.type)}`).join(', ')})`)
      .sort();

    const check = { readAt: now.toISOString(), inputs, types, mutations };
    this.kept.set(organizationId, { at: now.getTime(), check });
    return check;
  }
}
