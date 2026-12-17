import { Prisma } from '@prisma/client';

import { CLIENTS_PER_DAY, clientCreateCalls, jobberPropertyForNewHome } from '../src/integrations/jobber/jobber-client-create';

/**
 * A home Jobber does not have, made there when a job is sent for it
 * (2026-12-17): one already in Jobber at the address is linked and nothing is
 * made; two there is refused; a press that died between the client and the
 * property is finished with that same client; and nothing at all is made with
 * the switch off, for an address that is not a home from Propertyware, past a
 * day's cap, or when the copy of Jobber's properties is too old to trust.
 *
 * Every name and address here is made up.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const USER = { id: '10000000-0000-4000-8000-000000000002', organizationId: ORG };
const HOME = '60000000-0000-4000-8000-000000000001';
const ROW = '70000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-17T18:00:00Z');

const saved = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});
const on = () => (process.env.JOBBER_CLIENT_CREATE_ENABLED = 'true');

const named = (name: string) => ({ name, kind: 'INPUT_OBJECT' });
const nonNull = (ofType: object) => ({ name: null, kind: 'NON_NULL', ofType });
const scalar = (name: string) => ({ name, kind: 'SCALAR' });
const object = (name: string) => ({ name, kind: 'OBJECT' });

/** Jobber's schema as its published API describes it: the address is one of a list of properties. */
const SCHEMA = {
  mutation: {
    __type: {
      fields: [
        { name: 'clientCreate', args: [{ name: 'input', type: nonNull(named('ClientCreateInput')) }], type: nonNull(object('ClientCreatePayload')) },
        {
          name: 'propertyCreate',
          args: [
            { name: 'clientId', type: nonNull(scalar('EncodedId')) },
            { name: 'input', type: nonNull(named('PropertyCreateInput')) },
          ],
          type: nonNull(object('PropertyCreatePayload')),
        },
      ],
    },
  },
  fields: {
    clientInput: { inputFields: [{ name: 'firstName' }, { name: 'companyName' }, { name: 'isCompany' }] },
    clientPayload: { fields: [{ name: 'client' }, { name: 'userErrors' }] },
    propertyInput: {
      inputFields: [{ name: 'properties', type: nonNull({ name: null, kind: 'LIST', ofType: nonNull(named('PropertyAttributes')) }) }],
    },
    propertyPayload: { fields: [{ name: 'properties' }, { name: 'userErrors' }] },
  },
  item: { __type: { inputFields: [{ name: 'address' }, { name: 'name' }] } },
};

/** How Jobber's published API lets its clients be searched, and holds a client's properties. */
const SEARCH_SHAPE = {
  root: { fields: [{ name: 'clients', args: [{ name: 'first' }, { name: 'after' }, { name: 'searchTerm' }] }] },
  client: {
    fields: [
      { name: 'name', args: [], type: scalar('String') },
      { name: 'clientProperties', args: [{ name: 'first' }], type: nonNull(object('PropertyConnection')) },
    ],
  },
};
const there = (over: Record<string, unknown> = {}) => ({
  id: 'client-there',
  name: '100 Sample Ridge Dr',
  clientProperties: { nodes: [{ id: 'prop-there', address: { street1: '100 Sample Ridge Dr', street2: null, city: 'Exampleville', province: 'Texas', postalCode: '77001' } }] },
  ...over,
});

const copyRow = (over: Record<string, unknown> = {}) => ({
  jobberId: 'prop-there',
  street1: '100 Sample Ridge Dr',
  street2: null,
  city: 'Exampleville',
  province: 'Texas',
  postalCode: '77001-1234',
  clientId: 'client-there',
  clientName: '100 Sample Ridge Dr',
  linkStatus: null,
  linkedBuildingId: null,
  linkedAddressLine1: null,
  linkedPostalCode: null,
  ...over,
});

function setup({
  building = { id: HOME, addressLine1: '100 Sample Ridge Drive', city: 'Exampleville', state: 'TX', postalCode: '77001' } as Record<string, unknown> | null,
  existing = null as Record<string, unknown> | null,
  copy = [] as Record<string, unknown>[],
  walkedAt = new Date('2026-12-17T06:00:00Z') as Date | null,
  today = 0,
  schema = SCHEMA,
  jobber = {} as { client?: unknown; property?: unknown },
  // What Jobber answers when asked for its clients by the street: nobody, unless a test says.
  search = [] as Record<string, unknown>[],
  searchShape = SEARCH_SHAPE as unknown,
  more = false,
  links = [] as Record<string, unknown>[],
} = {}) {
  let row = existing;
  const prisma = {
    propertywareBuilding: { findFirst: jest.fn<Promise<Record<string, unknown> | null>, [any]>(async () => building) },
    jobberClientCreation: {
      findFirst: jest.fn(async () => row),
      count: jest.fn(async () => today),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (row) throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
        row = { id: ROW, status: 'SENDING', jobberClientId: null, jobberPropertyId: null, ...data };
        return row;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => (row = { ...row, ...data })),
      updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (!row || row.status !== 'FAILED') return { count: 0 };
        row = { ...row, ...data };
        return { count: 1 };
      }),
    },
    jobberMirrorCursor: { findFirst: jest.fn(async () => (walkedAt ? { walkCompletedAt: walkedAt } : null)) },
    jobberPropertyLink: { upsert: jest.fn<Promise<object>, [any]>(async () => ({})), findMany: jest.fn(async () => links) },
    auditLog: { create: jest.fn<Promise<object>, [any]>(async () => ({})) },
    $queryRaw: jest.fn(async () => copy),
    $transaction: jest.fn(async (steps: Array<Promise<unknown>>) => Promise.all(steps)),
  };
  const client = {
    request: jest.fn(async (...[, query]: [string, string, Record<string, any>?]) => {
      if (query.includes('ClientCreateShape')) return schema.mutation;
      if (query.includes('ClientCreateFields')) return schema.fields;
      if (query.includes('PropertyCreateItem')) return schema.item;
      if (query.includes('ClientSearchShape')) return searchShape;
      if (query.includes('query FindClients')) return { clients: { nodes: search, pageInfo: { hasNextPage: more } } };
      const answer = query.includes('CreateClient')
        ? (jobber.client ?? { clientCreate: { client: { id: 'client-new' }, userErrors: [] } })
        : (jobber.property ?? { propertyCreate: { properties: [{ id: 'prop-new' }], userErrors: [] } });
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  const sent = (name: string) => client.request.mock.calls.filter((call) => call[1].includes(`mutation ${name}`)).map((call) => call[2] ?? {});
  const run = () => jobberPropertyForNewHome(prisma as never, client as never, USER, HOME, NOW);
  return { prisma, client, sent, run, row: () => row };
}

describe('a home Jobber does not have, when a job is sent for it', () => {
  it('is made there: a client named as the street, its property at the address, linked here and audited', async () => {
    on();
    const { run, sent, prisma, row } = setup();
    expect(await run()).toEqual({ jobberPropertyId: 'prop-new', address: '100 Sample Ridge Drive • Exampleville, TX • 77001' });

    expect(sent('CreateClient')).toEqual([{ input: { companyName: '100 Sample Ridge Drive', isCompany: true } }]);
    expect(sent('CreateProperty')).toEqual([
      {
        clientId: 'client-new',
        input: { properties: [{ address: { street1: '100 Sample Ridge Drive', city: 'Exampleville', province: 'TX', postalCode: '77001' } }] },
      },
    ]);
    expect(row()).toMatchObject({ status: 'SENT', jobberClientId: 'client-new', jobberPropertyId: 'prop-new' });
    expect(prisma.jobberPropertyLink.upsert.mock.calls[0]![0].create).toMatchObject({
      organizationId: ORG,
      jobberPropertyId: 'prop-new',
      jobberClientId: 'client-new',
      status: 'LINKED',
      propertywareBuildingId: HOME,
      linkedByUserId: USER.id,
    });
    expect(prisma.auditLog.create.mock.calls[0]![0].data).toMatchObject({ action: 'JOBBER_CLIENT_CREATED', entityId: HOME, actorUserId: USER.id });
    // Only this organization's own active home from Propertyware.
    expect(prisma.propertywareBuilding.findFirst.mock.calls[0]![0].where).toMatchObject({
      id: HOME,
      organizationId: ORG,
      sourceSystem: 'propertyware',
      isActive: true,
    });
  });

  it('cuts a whole address in line 1 down to the street', async () => {
    on();
    const { run, sent } = setup({
      building: { id: HOME, addressLine1: '100 Sample Ridge Drive, Exampleville, Texas 77001', city: 'Exampleville', state: 'TX', postalCode: '77001' },
    });
    await run();
    expect(sent('CreateClient')[0]!.input.companyName).toBe('100 Sample Ridge Drive');
    expect(sent('CreateProperty')[0]!.input.properties[0].address.street1).toBe('100 Sample Ridge Drive');
  });

  it('links the one Jobber already has at the address, written another way, and makes nothing', async () => {
    on();
    const { run, client, prisma } = setup({ copy: [copyRow()] });
    expect(await run()).toMatchObject({ jobberPropertyId: 'prop-there' });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.jobberClientCreation.create).not.toHaveBeenCalled();
    expect(prisma.jobberPropertyLink.upsert.mock.calls[0]![0].create).toMatchObject({
      jobberPropertyId: 'prop-there',
      jobberClientId: 'client-there',
      status: 'LINKED',
      method: 'ADDRESS_EXACT',
      propertywareBuildingId: HOME,
    });
    expect(prisma.auditLog.create.mock.calls[0]![0].data.action).toBe('JOBBER_PROPERTY_LINKED_BY_ADDRESS');
  });

  it('reads past one marked "(Do not use)", a unit of the street, and one a person linked to another house', async () => {
    on();
    const { run, sent } = setup({
      copy: [
        copyRow({ jobberId: 'retired', street1: '100 Sample Ridge Dr (Do not use)' }),
        copyRow({ jobberId: 'unit', street2: 'Unit B' }),
        copyRow({ jobberId: 'elsewhere', linkStatus: 'LINKED', linkedBuildingId: 'other', linkedAddressLine1: '9 Other Way', linkedPostalCode: '77001' }),
        copyRow({ jobberId: 'set-aside', linkStatus: 'IGNORED' }),
      ],
    });
    expect(await run()).toMatchObject({ jobberPropertyId: 'prop-new' });
    expect(sent('CreateClient')).toHaveLength(1);
  });

  it('refuses two Jobber properties at the address, and makes nothing', async () => {
    on();
    const { run, client } = setup({ copy: [copyRow(), copyRow({ jobberId: 'prop-twin', street1: '100 Sample Ridge Drive' })] });
    await expect(run()).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_AMBIGUOUS' });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('finishes a press that died after the client was made, with that client and no second one', async () => {
    on();
    const { run, sent, row } = setup({
      existing: { id: ROW, status: 'FAILED', jobberClientId: 'client-first', jobberPropertyId: null },
    });
    expect(await run()).toMatchObject({ jobberPropertyId: 'prop-new' });
    expect(sent('CreateClient')).toHaveLength(0);
    expect(sent('CreateProperty')[0]!.clientId).toBe('client-first');
    expect(row()).toMatchObject({ status: 'SENT', jobberClientId: 'client-first', jobberPropertyId: 'prop-new' });
  });

  it("keeps the client's id when Jobber refuses the property, and says what Jobber said", async () => {
    on();
    const { run, row } = setup({ jobber: { property: { propertyCreate: { properties: null, userErrors: [{ message: 'Address is invalid' }] } } } });
    await expect(run()).rejects.toMatchObject({ code: 'JOBBER_USER_ERROR', message: 'Jobber did not take the new property: Address is invalid' });
    expect(row()).toMatchObject({ status: 'FAILED', jobberClientId: 'client-new', jobberPropertyId: null });
  });

  it('refuses a second press while the first is still making it', async () => {
    on();
    const { run, client } = setup({ existing: { id: ROW, status: 'SENDING', jobberClientId: null, jobberPropertyId: null } });
    await expect(run()).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CREATING' });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('makes nothing a second time for a home made before and unlinked since', async () => {
    on();
    const { run, client } = setup({ existing: { id: ROW, status: 'SENT', jobberClientId: 'c', jobberPropertyId: 'p' } });
    expect(await run()).toBeNull();
    expect(client.request).not.toHaveBeenCalled();
  });

  it('makes nothing past a day\'s cap', async () => {
    on();
    const { run, client } = setup({ today: CLIENTS_PER_DAY });
    await expect(run()).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CREATE_LIMIT' });
    expect(client.request).not.toHaveBeenCalled();
  });

  describe("with no current copy of Jobber's properties (never walked, or not in two days)", () => {
    const stale = [null, new Date('2026-12-14T06:00:00Z')];

    it('asks Jobber for its clients by the house number and street name, and makes the home when it has none', async () => {
      on();
      for (const walkedAt of stale) {
        const { run, client, sent, prisma } = setup({ walkedAt, search: [there({ name: '100 Sample Court', clientProperties: { nodes: [{ id: 'other', address: { street1: '100 Sample Court', postalCode: '77001' } }] } })] });
        expect(await run()).toMatchObject({ jobberPropertyId: 'prop-new' });
        const asked = client.request.mock.calls.find((call) => call[1].includes('query FindClients'))!;
        expect(asked[2]).toEqual({ term: '100 Sample' });
        expect(asked[1]).toContain('clientProperties(first: 25) { nodes { id address');
        expect(sent('CreateClient')).toHaveLength(1);
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
      }
    });

    it('links the one Jobber has at the address and makes nothing', async () => {
      on();
      const { run, sent, prisma } = setup({ walkedAt: null, search: [there()] });
      expect(await run()).toMatchObject({ jobberPropertyId: 'prop-there' });
      expect(sent('CreateClient')).toHaveLength(0);
      expect(prisma.jobberClientCreation.create).not.toHaveBeenCalled();
      expect(prisma.jobberPropertyLink.upsert.mock.calls[0]![0].create).toMatchObject({
        jobberPropertyId: 'prop-there',
        jobberClientId: 'client-there',
        status: 'LINKED',
        propertywareBuildingId: HOME,
      });
    });

    it('refuses two there, and reads past one a person linked to another house', async () => {
      on();
      const twin = there({ id: 'client-twin', clientProperties: { nodes: [{ id: 'prop-twin', address: { street1: '100 Sample Ridge Drive', postalCode: '77001' } }] } });
      const two = setup({ walkedAt: null, search: [there(), twin] });
      await expect(two.run()).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_AMBIGUOUS' });
      expect(two.sent('CreateClient')).toHaveLength(0);

      const one = setup({
        walkedAt: null,
        search: [there(), twin],
        links: [{ jobberPropertyId: 'prop-twin', status: 'LINKED', propertywareBuildingId: 'other', propertywareBuilding: { addressLine1: '9 Other Way', postalCode: '77001' } }],
      });
      expect(await one.run()).toMatchObject({ jobberPropertyId: 'prop-there' });
    });

    it('reads a client that holds its properties as a plain list', async () => {
      on();
      const { run } = setup({
        walkedAt: null,
        searchShape: { ...SEARCH_SHAPE, client: { fields: [{ name: 'properties', args: [], type: nonNull({ name: null, kind: 'LIST', ofType: object('Property') }) }] } },
        search: [{ id: 'client-there', name: 'A Person', properties: [{ id: 'prop-there', address: { street1: '100 Sample Ridge Drive', postalCode: '77001-0001' } }] }],
      });
      expect(await run()).toMatchObject({ jobberPropertyId: 'prop-there' });
    });

    it('makes nothing when Jobber cannot be searched, or has more clients like the address than one read holds', async () => {
      on();
      const unsearchable = setup({ walkedAt: null, searchShape: { root: { fields: [{ name: 'clients', args: [{ name: 'first' }] }] }, client: SEARCH_SHAPE.client } });
      await expect(unsearchable.run()).rejects.toMatchObject({ code: 'JOBBER_CLIENT_SEARCH_UNAVAILABLE' });
      const wide = setup({ walkedAt: null, more: true });
      await expect(wide.run()).rejects.toMatchObject({ code: 'JOBBER_CLIENT_SEARCH_TOO_WIDE' });
      for (const { sent, prisma } of [unsearchable, wide]) {
        expect(sent('CreateClient')).toHaveLength(0);
        expect(prisma.jobberClientCreation.create).not.toHaveBeenCalled();
      }
    });
  });

  it('does nothing with the switch off, and reads nothing', async () => {
    const { run, client, prisma } = setup();
    expect(await run()).toBeNull();
    expect(prisma.propertywareBuilding.findFirst).not.toHaveBeenCalled();
    expect(client.request).not.toHaveBeenCalled();
  });

  it('does nothing for an address that is not an active home from Propertyware, or has no house number', async () => {
    on();
    for (const building of [null, { id: HOME, addressLine1: 'Sample Ridge Storage Yard', city: 'Exampleville', state: 'TX', postalCode: '77001' }]) {
      const { run, client, prisma } = setup({ building });
      expect(await run()).toBeNull();
      expect(client.request).not.toHaveBeenCalled();
      expect(prisma.jobberClientCreation.create).not.toHaveBeenCalled();
    }
  });
});

describe("the two mutations, written from Jobber's own schema", () => {
  const ask = (schema: typeof SCHEMA) =>
    (async (query: string) =>
      query.includes('ClientCreateShape') ? schema.mutation : query.includes('ClientCreateFields') ? schema.fields : schema.item) as never;

  it('sends the address as the input itself where the schema takes it so', async () => {
    const calls = await clientCreateCalls(
      ask({
        ...SCHEMA,
        fields: {
          ...SCHEMA.fields,
          clientInput: { inputFields: [{ name: 'companyName' }] },
          propertyInput: { inputFields: [{ name: 'address', type: named('AddressAttributes') }] } as never,
          propertyPayload: { fields: [{ name: 'property' }, { name: 'userErrors' }] },
        },
      }),
    );
    expect(calls.clientInput('1 A St')).toEqual({ companyName: '1 A St' });
    expect(calls.propertyInput({ street1: '1 A St', city: null, province: null, postalCode: '77001' })).toEqual({
      address: { street1: '1 A St', postalCode: '77001' },
    });
    expect(calls.propertyMutation).toContain('property {');
    expect(calls.propertyMutation).toContain('propertyCreate(clientId: $clientId, input: $input)');
  });

  it('refuses in words, and sends nothing, when Jobber has no propertyCreate or the client takes no company name', async () => {
    const without = { ...SCHEMA, mutation: { __type: { fields: SCHEMA.mutation.__type.fields.slice(0, 1) } } };
    await expect(clientCreateCalls(ask(without))).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CREATE_UNAVAILABLE' });
    const noName = { ...SCHEMA, fields: { ...SCHEMA.fields, clientInput: { inputFields: [{ name: 'firstName' }] } } };
    await expect(clientCreateCalls(ask(noName))).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CREATE_UNAVAILABLE' });
  });

  it('a schema that cannot be used leaves no client behind', async () => {
    on();
    const { run, sent, row } = setup({ schema: { ...SCHEMA, mutation: { __type: { fields: SCHEMA.mutation.__type.fields.slice(0, 1) } } } });
    await expect(run()).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CREATE_UNAVAILABLE' });
    expect(sent('CreateClient')).toHaveLength(0);
    expect(row()).toMatchObject({ status: 'FAILED', jobberClientId: null });
  });
});
