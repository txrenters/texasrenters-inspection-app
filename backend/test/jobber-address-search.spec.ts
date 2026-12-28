import type { AuthenticatedUser } from '../src/common/auth';
import {
  JobberAddressSearchService,
  LIVE_SEARCHES_PER_DAY,
  LIVE_SEARCH_CLIENTS,
  LIVE_SEARCH_REST_MS,
  readsAsAddress,
} from '../src/integrations/jobber/jobber-address-search.service';

/**
 * "Search client or address", for an address Jobber has that this app's copy
 * does not have yet (the office, 2026-12-28: an address added in Jobber that
 * morning was found by Jobber's search and not by ours). Every client and
 * address is invented; the database and Jobber are stubs.
 */

const ORG = '00000000-0000-4000-8000-000000000002';
const user = { id: '00000000-0000-4000-8000-0000000000aa', organizationId: ORG } as AuthenticatedUser;
const NOW = new Date('2026-12-28T18:00:00Z');

/** How Jobber's published API lets its clients be searched, and holds a client's properties. */
const SHAPE = {
  root: { fields: [{ name: 'clients', args: [{ name: 'first' }, { name: 'after' }, { name: 'searchTerm' }] }] },
  client: {
    fields: [
      { name: 'clientProperties', args: [{ name: 'first' }], type: { kind: 'NON_NULL', name: null, ofType: { kind: 'OBJECT', name: 'PropertyConnection', ofType: null } } },
    ],
  },
};

const jobberClient = (id: string, name: string, street1: string) => ({
  id: `client-${id}`,
  name,
  clientProperties: { nodes: [{ id: `property-${id}`, address: { street1, street2: null, city: 'Houston', province: 'Texas', postalCode: '77084' } }] },
});

type Row = { jobberId: string; address: string | null; payload: unknown; deletedInJobberAt: Date | null };

function harness(options: { copy?: Row[]; inJobber?: unknown[]; linked?: string[]; refuse?: boolean } = {}) {
  const copy: Row[] = [...(options.copy ?? [])];
  const words = (where: { AND: Array<{ OR: Array<{ address: { contains: string } }> }> }) => (row: Row) =>
    where.AND.every((each) => each.OR.some((or) => (row.address ?? '').toLowerCase().includes(or.address.contains)));
  const prisma = {
    jobberRecord: {
      findMany: jest.fn(async ({ where }: { where: never }) => copy.filter((row) => !row.deletedInJobberAt).filter(words(where))),
      upsert: jest.fn(async ({ where, create }: { where: { organizationId_kind_jobberId: { jobberId: string } }; create: Row }) => {
        const at = copy.findIndex((row) => row.jobberId === where.organizationId_kind_jobberId.jobberId);
        if (at >= 0) copy[at] = create;
        else copy.push(create);
      }),
    },
    jobberPropertyLink: { findMany: jest.fn(async () => (options.linked ?? []).map((jobberPropertyId) => ({ jobberPropertyId }))) },
  };
  const request = jest.fn(async (...[, query]: [organizationId: string, query: string, variables?: Record<string, unknown>]) => {
    if (options.refuse) throw new Error('Jobber is not connected.');
    if (query.includes('ClientSearchShape')) return SHAPE;
    return { clients: { nodes: options.inJobber ?? [], pageInfo: { hasNextPage: false } } };
  });
  const service = new JobberAddressSearchService(prisma as never, { request } as never);
  const searches = () => request.mock.calls.filter((call) => call[1].includes('FindClients'));
  return { service, prisma, request, copy, searches };
}

const inCopy = (id: string, address: string, clientName: string): Row => ({
  jobberId: `property-${id}`,
  address,
  payload: { id: `property-${id}`, client: { id: `client-${id}`, name: clientName } },
  deletedInJobberAt: null,
});

describe('what reads as an address worth asking Jobber for', () => {
  it('is a house number and then some of a street', () => {
    expect(readsAsAddress('6850 n fry')).toBe(true);
    expect(readsAsAddress('6850 North')).toBe(true);
    expect(readsAsAddress('12B Sample')).toBe(true);
  });
  it('is not a number alone, a name, or a number with a letter or two', () => {
    expect(readsAsAddress('6850')).toBe(false);
    expect(readsAsAddress('6850 n')).toBe(false);
    expect(readsAsAddress('sample depot')).toBe(false);
    expect(readsAsAddress('')).toBe(false);
  });
});

describe('an address in the copy', () => {
  it('is the answer, and Jobber is asked nothing', async () => {
    const { service, request } = harness({ copy: [inCopy('1', '6850 North Sample Road, Houston, Texas 77084', 'Sample Lube')] });
    await expect(service.search(user, '6850 n sample', NOW)).resolves.toEqual([
      { jobberPropertyId: 'property-1', clientName: 'Sample Lube', address: '6850 North Sample Road, Houston, Texas 77084' },
    ]);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('an address made in Jobber since the copy was walked', () => {
  it('is asked of Jobber once, saved into the copy as the walk saves it, and found', async () => {
    const { service, searches, copy } = harness({ inJobber: [jobberClient('9', 'Sample Lube', '6850 North Sample Road')] });
    await expect(service.search(user, '6850 n sample', NOW)).resolves.toEqual([
      { jobberPropertyId: 'property-9', clientName: 'Sample Lube', address: '6850 North Sample Road, Houston, Texas 77084' },
    ]);
    expect(searches()).toHaveLength(1);
    expect(searches()[0]![0]).toBe(ORG);
    expect(searches()[0]![1]).toContain(`clients(first: ${LIVE_SEARCH_CLIENTS}, searchTerm: $term)`);
    expect(searches()[0]![2]).toEqual({ term: '6850 n sample' });
    expect(copy[0]).toMatchObject({
      organizationId: ORG,
      kind: 'PROPERTY',
      jobberId: 'property-9',
      address: '6850 North Sample Road, Houston, Texas 77084',
      clientJobberId: 'client-9',
      payload: { id: 'property-9', client: { id: 'client-9', name: 'Sample Lube' } },
    });

    // Typed again: the copy has it now.
    await service.search(user, '6850 n sample', new Date(NOW.getTime() + 1000));
    expect(searches()).toHaveLength(1);
  });

  it('is still held to what was typed: a client Jobber gave for other words is saved and not listed', async () => {
    const { service, copy } = harness({ inJobber: [jobberClient('9', '6850 Holdings', '12 Other Lane')] });
    await expect(service.search(user, '6850 n sample', NOW)).resolves.toEqual([]);
    expect(copy).toHaveLength(1);
  });

  it('already a place here is not offered again', async () => {
    const { service } = harness({ inJobber: [jobberClient('9', 'Sample Lube', '6850 North Sample Road')], linked: ['property-9'] });
    await expect(service.search(user, '6850 n sample', NOW)).resolves.toEqual([]);
  });
});

describe('how often Jobber is asked', () => {
  it('is never for a name, a number alone, or less than three characters', async () => {
    const { service, request } = harness();
    for (const typed of ['sample depot', '6850', '68', undefined]) await service.search(user, typed, NOW);
    expect(request).not.toHaveBeenCalled();
  });

  it('is once in ten minutes for the same words, however they are spaced or cased', async () => {
    const { service, searches } = harness();
    await service.search(user, '6850 n sample', NOW);
    await service.search(user, '  6850  N Sample ', new Date(NOW.getTime() + 60_000));
    expect(searches()).toHaveLength(1);
    await service.search(user, '6850 n sample', new Date(NOW.getTime() + LIVE_SEARCH_REST_MS));
    expect(searches()).toHaveLength(2);
  });

  it('stops at the day’s ceiling, and reads Jobber’s schema once for all of them', async () => {
    const { service, searches, request } = harness();
    for (let at = 0; at < LIVE_SEARCHES_PER_DAY + 25; at += 1) await service.search(user, `${1000 + at} sample road`, NOW);
    expect(searches()).toHaveLength(LIVE_SEARCHES_PER_DAY);
    expect(request.mock.calls.filter((call) => call[1].includes('ClientSearchShape'))).toHaveLength(1);
    // Another organization has its own day.
    await service.search({ ...user, organizationId: '00000000-0000-4000-8000-0000000000ff' } as AuthenticatedUser, '1 sample road', NOW);
    expect(searches()).toHaveLength(LIVE_SEARCHES_PER_DAY + 1);
  });

  it('refused or not connected is the copy’s answer, with nothing thrown', async () => {
    const { service } = harness({ refuse: true });
    await expect(service.search(user, '6850 n sample', NOW)).resolves.toEqual([]);
  });
});
