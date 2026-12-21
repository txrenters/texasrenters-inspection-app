import { JobberError } from './jobber.errors';

/**
 * How one of Jobber's tasks is ticked Completed, or opened again, from the
 * Schedule (the office, 2026-12-21, with Jobber's "Key information" popup and
 * its Completed tick beside this app's: "add complete task on inspection app
 * under task").
 *
 * Asked of Jobber's own schema rather than guessed, as `jobEditMutation` is:
 * `Query.tasks` and `Task.isComplete` are verified (the sync reads both), but
 * no mutation on a task has ever been sent from here, and Jobber's reference
 * could not be read when this was written. Twice a guessed name came back
 * "Jobber rejected the query". So the mutation is written from what the live
 * schema says, in this order:
 *
 * 1. a mutation of its own -- `taskComplete` / `taskUncomplete`, as a visit
 *    has `visitComplete` / `visitUncomplete` -- or one that takes the tick as a
 *    Boolean of its own;
 * 2. `taskEdit` (or `taskUpdate`), where its changes hold the tick as a Boolean.
 *
 * Refused in words, nothing sent, when Jobber has neither, when either needs
 * something this app does not have to give, or when the answer would say
 * neither `userErrors` nor the task. Introspection only: nothing is changed by
 * asking.
 */

interface TypeRef {
  name: string | null;
  kind: string;
  ofType?: TypeRef | null;
}
interface Arg {
  name: string;
  type: TypeRef;
}
interface MutationField {
  name: string;
  args: Arg[];
  type: TypeRef;
}

const TYPE_REF = 'name kind ofType { name kind ofType { name kind ofType { name kind } } }';
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;
/** What Jobber might call the tick inside a task's changes. `Task.isComplete` is what it is called when read. */
const TICK_FIELDS = ['isComplete', 'completed', 'complete', 'isCompleted'];

const unwrapped = (type: TypeRef | null | undefined): TypeRef | null =>
  !type ? null : type.kind === 'NON_NULL' || type.kind === 'LIST' ? unwrapped(type.ofType) : type;
const isList = (type: TypeRef | null | undefined): boolean =>
  !type ? false : type.kind === 'LIST' || (type.kind === 'NON_NULL' && isList(type.ofType));
const required = (type: TypeRef) => type.kind === 'NON_NULL';
/** The type as a variable is declared with it: `EncodedId!`, `[EncodedId!]!`. */
const written = (type: TypeRef | null | undefined): string =>
  !type ? '' : type.kind === 'NON_NULL' ? `${written(type.ofType)}!` : type.kind === 'LIST' ? `[${written(type.ofType)}]` : (type.name ?? '');

type Ask = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

const unavailable = (why: string) =>
  new JobberError(`This task could not be ticked in Jobber from here: ${why} Tick it in Jobber.`, 'JOBBER_TASK_COMPLETE_UNAVAILABLE', 422);

export interface TaskCompleteCall {
  mutation: string;
  /** The mutation's name, which is where its answer is. */
  field: string;
  /** Whether the answer gives the task back, to be read before the tick is believed. */
  readsTask: boolean;
  variables(jobberTaskId: string): Record<string, unknown>;
}

export interface TaskCompleteAnswer {
  userErrors?: { message: string }[] | null;
  task?: { id?: string | null; isComplete?: boolean | null } | null;
}

/** The mutation that makes a Jobber task completed, or not completed. Two reads of Jobber's schema. */
export async function taskCompleteCall(ask: Ask, completed: boolean): Promise<TaskCompleteCall> {
  const root = await ask<{ __type: { fields: MutationField[] | null } | null }>(
    `query TaskCompleteShape { __type(name: "Mutation") { fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } } } }`,
  );
  const onTasks = (root.__type?.fields ?? []).filter((field) => /^task/i.test(field.name));
  const idOf = (field: MutationField) => field.args.find((arg) => unwrapped(arg.type)?.name === 'EncodedId');
  const undoes = (name: string) => /uncomplet|incomplet|reopen/i.test(name);

  // 1. A mutation of its own. One that needs anything but the task and the tick is not guessed at.
  let chosen: { field: MutationField; id: Arg; flag: Arg | null; input: Arg | null } | null = null;
  const own = onTasks
    .filter((field) => /complet/i.test(field.name))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
  for (const field of own) {
    const id = idOf(field);
    if (!id) continue;
    const others = field.args.filter((arg) => arg !== id);
    const flags = others.filter((arg) => unwrapped(arg.type)?.name === 'Boolean');
    if (others.some((arg) => required(arg.type) && !flags.includes(arg))) continue;
    if (flags.length === 1 && !undoes(field.name)) chosen = { field, id, flag: flags[0]!, input: null };
    else if (!flags.some((arg) => required(arg.type)) && undoes(field.name) === !completed) chosen = { field, id, flag: null, input: null };
    if (chosen) break;
  }

  // 2. The task's own edit, where its changes hold the tick.
  const edit = chosen ? null : onTasks.find((field) => /^task(Edit|Update)$/.test(field.name));
  const editId = edit ? idOf(edit) : undefined;
  const editInput = edit?.args.find((arg) => unwrapped(arg.type)?.kind === 'INPUT_OBJECT');
  const editable =
    edit && editId && editInput && !edit.args.some((arg) => arg !== editId && arg !== editInput && required(arg.type)) && !isList(editInput.type);

  const field = chosen?.field ?? (editable ? edit : null);
  const payloadType = unwrapped(field?.type)?.name;
  const inputType = chosen ? null : unwrapped(editInput?.type)?.name;
  if (!field || !payloadType || (!chosen && !inputType)) {
    const has = onTasks.map((candidate) => candidate.name).slice(0, 12).join(', ');
    throw unavailable(`Jobber's API has no way to ${completed ? 'complete' : 'reopen'} a task that this app knows (for a task it has: ${has || 'nothing'}).`);
  }
  const id = chosen?.id ?? editId!;
  if (![field.name, id.name, payloadType, inputType ?? 'x', chosen?.flag?.name ?? 'x', editInput?.name ?? 'x'].every((name) => GRAPHQL_NAME.test(name)))
    throw unavailable(`Jobber's ${field.name} is named in a way this app does not send.`);

  const shape = await ask<{
    payload: { fields: { name: string; type: TypeRef }[] | null } | null;
    input?: { inputFields: { name: string; type: TypeRef }[] | null } | null;
  }>(
    `query TaskCompleteFields { payload: __type(name: "${payloadType}") { fields { name type { ${TYPE_REF} } } }${
      inputType ? ` input: __type(name: "${inputType}") { inputFields { name type { ${TYPE_REF} } } }` : ''
    } }`,
  );

  let tick: string | null = null;
  if (!chosen) {
    const inputs = shape.input?.inputFields ?? [];
    tick = TICK_FIELDS.find((name) => inputs.some((input) => input.name === name && unwrapped(input.type)?.name === 'Boolean')) ?? null;
    if (!tick) throw unavailable(`Jobber's ${inputType} has no tick for completed.`);
    // Anything else it insists on is not this app's to make up.
    const needed = inputs.find((input) => input.name !== tick && required(input.type));
    if (needed) throw unavailable(`Jobber's ${inputType} also needs ${needed.name}.`);
  }

  const answers = shape.payload?.fields ?? [];
  const userErrors = answers.some((answer) => answer.name === 'userErrors');
  const task = answers.find((answer) => answer.name === 'task');
  const readsTask = Boolean(task && unwrapped(task.type)?.name === 'Task' && !isList(task.type));
  if (!userErrors && !readsTask) throw unavailable(`Jobber's ${payloadType} says neither what went wrong nor how the task stands.`);

  const declared = [`$id: ${written(id.type)}`];
  const passed = [`${id.name}: $id`];
  if (chosen?.flag) {
    declared.push(`$completed: ${written(chosen.flag.type)}`);
    passed.push(`${chosen.flag.name}: $completed`);
  }
  if (!chosen && editInput) {
    declared.push(`$input: ${written(editInput.type)}`);
    passed.push(`${editInput.name}: $input`);
  }
  const several = isList(id.type);
  return {
    field: field.name,
    readsTask,
    mutation: `
  mutation TickTask(${declared.join(', ')}) {
    ${field.name}(${passed.join(', ')}) {${
      readsTask
        ? `
      task {
        id
        isComplete
      }`
        : ''
    }${
      userErrors
        ? `
      userErrors {
        message
        path
      }`
        : ''
    }
    }
  }
`,
    variables: (jobberTaskId) => ({
      id: several ? [jobberTaskId] : jobberTaskId,
      ...(chosen?.flag ? { completed } : {}),
      ...(tick ? { input: { [tick]: completed } } : {}),
    }),
  };
}
