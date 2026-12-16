import { JobberError } from './jobber.errors';

/**
 * A Jobber job's title, read when its rename is sent (2026-12-17).
 *
 * `job(id:)` and `Job.title` are verified: the job page and the record mirror
 * read both.
 */
export const JOB_TITLE_QUERY = `
  query JobTitle($id: EncodedId!) {
    job(id: $id) {
      title
    }
  }
`;

interface TypeRef {
  name: string | null;
  kind: string;
  ofType?: TypeRef | null;
}

const TYPE_REF = 'name kind ofType { name kind ofType { name kind ofType { name kind } } }';

const unwrapped = (type: TypeRef | null | undefined): TypeRef | null =>
  !type ? null : type.kind === 'NON_NULL' || type.kind === 'LIST' ? unwrapped(type.ofType) : type;

const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

type Ask = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

const unavailable = (why: string) =>
  new JobberError(`Jobber's job title could not be changed from here: ${why}`, 'JOBBER_JOB_EDIT_UNAVAILABLE', 422);

/**
 * The mutation that renames a Jobber job, written from what Jobber's own schema
 * says `jobEdit` takes.
 *
 * Asked rather than guessed. Jobber's documentation could not be read when
 * this was written, and twice a name sent from a guess came back "Jobber
 * rejected the query" (`jobNoteCreate`, a visit's order: see
 * `JobberSchemaCheckService`). So the argument that takes the job's id, the
 * one that takes the changes, and the changes' type are read from the live
 * schema, and the rename is refused in words -- never sent -- when `jobEdit`
 * is missing, its changes have no `title`, or its answer has no `userErrors`.
 * Introspection only; nothing is changed by asking.
 */
export async function jobEditMutation(ask: Ask): Promise<string> {
  const root = await ask<{
    __type: { fields: { name: string; args: { name: string; type: TypeRef }[]; type: TypeRef }[] } | null;
  }>(`query JobEditShape { __type(name: "Mutation") { fields { name args { name type { ${TYPE_REF} } } type { ${TYPE_REF} } } } }`);
  const field = root.__type?.fields?.find((candidate) => candidate.name === 'jobEdit');
  if (!field) throw unavailable('it has no jobEdit.');

  const jobArg = field.args.find((arg) => unwrapped(arg.type)?.name === 'EncodedId');
  const inputArg = field.args.find((arg) => unwrapped(arg.type)?.kind === 'INPUT_OBJECT');
  const inputType = unwrapped(inputArg?.type)?.name;
  const payloadType = unwrapped(field.type)?.name;
  if (!jobArg || !inputArg || !inputType || !payloadType)
    throw unavailable('jobEdit does not take a job id and a set of changes.');
  if (![jobArg.name, inputArg.name, inputType, payloadType].every((name) => GRAPHQL_NAME.test(name)))
    throw unavailable('jobEdit is named in a way this app does not send.');

  const shape = await ask<{
    input: { inputFields: { name: string }[] | null } | null;
    payload: { fields: { name: string }[] | null } | null;
  }>(
    `query JobEditFields { input: __type(name: "${inputType}") { inputFields { name } } payload: __type(name: "${payloadType}") { fields { name } } }`,
  );
  if (!shape.input?.inputFields?.some((input) => input.name === 'title'))
    throw unavailable(`${inputType} has no title.`);
  if (!shape.payload?.fields?.some((payload) => payload.name === 'userErrors'))
    throw unavailable(`${payloadType} has no userErrors.`);

  return `
  mutation EditJobTitle($jobId: EncodedId!, $input: ${inputType}!) {
    jobEdit(${jobArg.name}: $jobId, ${inputArg.name}: $input) {
      userErrors {
        message
        path
      }
    }
  }
`;
}
