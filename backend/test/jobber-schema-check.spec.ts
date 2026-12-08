import { JobberSchemaCheckService, SCHEMA_CHECK_INPUTS, SCHEMA_CHECK_TYPES } from '../src/integrations/jobber/jobber-schema-check.service';

/**
 * What Jobber's schema has for the names this app guessed at (2026-12-05, after
 * a dragged visit's order came back "Jobber rejected the query"). Introspection
 * only, of a fixed list, kept an hour.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-05T18:00:00Z');
const scalar = (name: string) => ({ name, kind: 'SCALAR', ofType: null });

function setup() {
  const client = {
    request: jest.fn(async (...[, query]: [string, string, unknown]) => {
      if (query.includes('"Mutation"'))
        return {
          __type: {
            fields: [
              { name: 'visitEdit', args: [{ name: 'id', type: { name: null, kind: 'NON_NULL', ofType: scalar('EncodedId') } }] },
              { name: 'clientCreate', args: [] },
            ],
          },
        };
      if (query.includes('"JobCosting"')) return { __type: null };
      if (query.includes('inputFields')) return { __type: { inputFields: [{ name: 'title', type: scalar('String') }] } };
      return { __type: { fields: [{ name: 'notes', type: { name: null, kind: 'LIST', ofType: scalar('Note') } }] } };
    }),
  };
  return { service: new JobberSchemaCheckService(client as never), client };
}

describe("a reading of Jobber's schema", () => {
  it('asks only for the names listed, by introspection, and says which Jobber does not have', async () => {
    const { service, client } = setup();
    const check = await service.check(ORG, NOW);
    expect(client.request).toHaveBeenCalledTimes(SCHEMA_CHECK_INPUTS.length + SCHEMA_CHECK_TYPES.length + 1);
    // Every query is an introspection of a type: none reads a record, none is a mutation.
    for (const call of client.request.mock.calls) {
      expect(call[0]).toBe(ORG);
      expect(call[1]).toMatch(/^query \w+ \{ __type\(name: "\w+"\)/);
      expect(call[1]).not.toMatch(/mutation/);
    }
    expect(check.inputs.VisitEditAttributes).toEqual(['title: String']);
    expect(check.types.Job).toEqual(['notes: [Note]']);
    expect(check.types.JobCosting).toBeNull();
    // Only the mutations that could bear on a visit.
    expect(check.mutations).toEqual(['visitEdit(id: EncodedId!)']);
  });

  it('is read once an hour, however often it is opened', async () => {
    const { service, client } = setup();
    await service.check(ORG, NOW);
    await service.check(ORG, new Date(NOW.getTime() + 59 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(16);
    await service.check(ORG, new Date(NOW.getTime() + 61 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(32);
  });
});
