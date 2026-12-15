import {
  addressKeyCandidates,
  buildBuildingIndex,
  clientNameAsAddress,
  looseAddressKey,
  matchBuildingByAddressOrName,
  matchBuildingWithFallback,
  namesAsAddresses,
  type NamedAddressCandidate,
} from '../src/integrations/jobber/jobber.address';
import { JobberMappingService } from '../src/integrations/jobber/jobber.mapping.service';

/**
 * A Jobber property matched through the name the office gave the building
 * (2026-12-09).
 *
 * Propertyware's address line is the postal form of the house; its name is
 * what the office typed, and the office typed Jobber too. A move-in at a house
 * whose street Propertyware writes as two words and the office as one never
 * became an inspection, and visits at a `Ridge` it writes `Rdg` sat held for
 * weeks -- both active properties here, both "No active property matches this
 * address". Streets, numbers and ZIPs invented.
 */

const ORG = '30000000-0000-4000-8000-000000000001';

const buildings: NamedAddressCandidate[] = [
  { id: 'bird', name: '5150 Fauxbird Lane', addressLine1: '5150 Faux Bird Ln', postalCode: '77000-0101' },
  { id: 'ridge', name: '3307 Pretend Ridge', addressLine1: '3307 Pretend Rdg', postalCode: '77001-0102' },
];
const index = buildBuildingIndex(buildings);

const match = (line1: string, postal: string, within = index) =>
  matchBuildingByAddressOrName(within, addressKeyCandidates(line1, null, postal), looseAddressKey(line1, postal));

describe('a building whose name is written the way Jobber writes it', () => {
  it('matches a street written as one word in Jobber and two in the postal form', () => {
    // What was failing: the address alone has no answer.
    expect(
      matchBuildingWithFallback(
        index.strict,
        index.loose,
        addressKeyCandidates('5150 Fauxbird Lane', null, '77000-0101'),
        looseAddressKey('5150 Fauxbird Lane', '77000-0101'),
      ),
    ).toEqual({ outcome: 'NONE' });
    expect(match('5150 Fauxbird Lane', '77000-0101')).toEqual({ outcome: 'MATCHED', buildingId: 'bird' });
  });

  it('matches a street type spelled out in Jobber and abbreviated in the postal form', () => {
    expect(match('3307 Pretend Ridge', '77001')).toEqual({ outcome: 'MATCHED', buildingId: 'ridge' });
  });

  it('matches when Jobber leaves the street type off as well', () => {
    expect(match('5150 Fauxbird', '77000')).toEqual({ outcome: 'MATCHED', buildingId: 'bird' });
  });

  it('links the Jobber property when the sync resolves it', async () => {
    const db = {
      propertywareBuilding: { findMany: jest.fn().mockResolvedValue(buildings) },
      jobberPropertyLink: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: 'link-1', ...create })),
      },
      propertywareUnit: { count: jest.fn().mockResolvedValue(0) },
      invoice: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const mapping = new JobberMappingService(db as never);

    const link = await mapping.resolveProperty(
      ORG,
      { jobberPropertyId: 'p-1', addressLine1: '5150 Fauxbird Lane', postalCode: '77000-0101' },
      await mapping.buildingIndex(ORG),
    );

    expect(db.propertywareBuilding.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ name: true }) }),
    );
    expect(link).toMatchObject({ status: 'LINKED', method: 'ADDRESS_EXACT', propertywareBuildingId: 'bird' });
  });
});

describe('what a name must never do', () => {
  it('never overrules a building whose address matches', () => {
    const corner: NamedAddressCandidate[] = [
      { id: 'address', name: 'Corner lot', addressLine1: '12 Mockbird Ln', postalCode: '77002' },
      { id: 'name', name: '12 Mockbird Ln', addressLine1: '12 Mock Bird Ln', postalCode: '77002' },
    ];
    expect(match('12 Mockbird Lane', '77002', buildBuildingIndex(corner))).toEqual({
      outcome: 'MATCHED',
      buildingId: 'address',
    });
  });

  it('never settles an address that is ambiguous', () => {
    const duplex: NamedAddressCandidate[] = [
      { id: 'a', name: '77 Elm St', addressLine1: '77 Elm St', postalCode: '77004' },
      { id: 'b', name: '77 Elm Street', addressLine1: '77 Elm St', postalCode: '77004' },
    ];
    expect(match('77 Elm St', '77004', buildBuildingIndex(duplex))).toEqual({
      outcome: 'AMBIGUOUS',
      buildingIds: ['a', 'b'],
    });
  });

  it('never links another house: a name whose number is not its own address is not used', () => {
    // The office named it 2207; Propertyware's address is 2206. Which one is
    // the house is not something to decide here.
    const misnamed: NamedAddressCandidate[] = [
      { id: 'k', name: '2207 Fable Wilds Ln', addressLine1: '2206 Fable Wilds Ln', postalCode: '77003' },
    ];
    expect(namesAsAddresses(misnamed)).toEqual([]);
    expect(match('2207 Fable Wilds Ln', '77003', buildBuildingIndex(misnamed))).toEqual({ outcome: 'NONE' });
  });

  it('ignores a name that is a label, not an address', () => {
    expect(
      namesAsAddresses([
        { id: 'label', name: 'Oak duplex', addressLine1: '9 Oak St', postalCode: '77004' },
        { id: 'none', name: '9 Oak St', addressLine1: null, postalCode: '77004' },
      ]),
    ).toEqual([]);
  });

  it('sends two buildings with one name in one ZIP to a person', () => {
    const twins: NamedAddressCandidate[] = [
      { id: 'x', name: '40 Twinbird Ln', addressLine1: '40 Twin Bird Ln', postalCode: '77005' },
      { id: 'y', name: '40 Twinbird Ln', addressLine1: '40 Twin-Bird Ln', postalCode: '77005' },
    ];
    expect(match('40 Twinbird Lane', '77005', buildBuildingIndex(twins))).toEqual({
      outcome: 'AMBIGUOUS',
      buildingIds: ['x', 'y'],
    });
  });

  it('does not cross a ZIP boundary', () => {
    expect(match('5150 Fauxbird Lane', '77009')).toEqual({ outcome: 'NONE' });
  });
});

/**
 * The mapping queue as it stood on 2026-12-09, streets invented: fifteen
 * Jobber properties. Two were active properties written another way, one was a
 * house number Jobber has wrong, and twelve are not properties here at all.
 * Exactly the two may link; nothing else may change.
 */
describe('the whole queue', () => {
  const portfolio: NamedAddressCandidate[] = [
    ...buildings,
    { id: 'wilds-2202', name: '2202 Fable Wilds Ln', addressLine1: '2202 Fable Wilds Ln', postalCode: '77003' },
    { id: 'wilds-2206', name: '2206 Fable Wilds Ln', addressLine1: '2206 Fable Wilds Ln', postalCode: '77003' },
    { id: 'sample', name: '4471 Sample Ray Drive', addressLine1: '4471 Sample Ray Dr', postalCode: '77006' },
    { id: 'pond', name: '31402 Madeup Pond Ridge', addressLine1: '31402 Madeup Pond Rdg', postalCode: '77007' },
  ];
  const queue: Array<[string, string]> = [
    ['5150 Fauxbird Lane', '77000-0101'],
    ['3307 Pretend Ridge', '77001'],
    ['2207 Fable Wilds Ln', '77003-0103'],
    ['39104 Imagined Park Drive', '77010'],
    ['6203 Example Clear Lane', '77011'],
    ['4040 Bent Sample Ct', '77012-0104'],
    ['6125 Dummy Drive', '77013'],
    ['27380 Fictional Pasture Ln', '77014-0105'],
    ['417 Madeup Peak Place', '77015'],
    ['905 Placeholder Court', '77016'],
    ['7713 Sample Ridge Drive', '77006'],
    ['20418 Sample Hollow St', '77017-0106'],
    ['5806 Example Street', '77018'],
    ['20536 Pretend Point Dr', ''],
    ['31057 Fictional Park Drive', '77019'],
  ];

  it('links the two written another way and leaves the other thirteen for a person', () => {
    const within = buildBuildingIndex(portfolio);
    const linked = queue
      .map(([line1, postal]) => [line1, match(line1, postal, within)] as const)
      .filter(([, result]) => result.outcome !== 'NONE');
    expect(linked).toEqual([
      ['5150 Fauxbird Lane', { outcome: 'MATCHED', buildingId: 'bird' }],
      ['3307 Pretend Ridge', { outcome: 'MATCHED', buildingId: 'ridge' }],
    ]);
  });
});

/**
 * A home whose unit is only in the Jobber client's name (2026-12-16).
 *
 * The office named the client after the home, unit and all, and gave the
 * Jobber property the building's street alone. Propertyware holds the unit,
 * in its postal form and in the office's name for it, so the street alone
 * matched nothing and a finished move-in had no inspection to invoice.
 * Streets, numbers and ZIPs invented.
 */
describe('the unit only in the Jobber client name', () => {
  const units: NamedAddressCandidate[] = [
    { id: 'unit-43', name: '808 Mockery Boulevard #43', addressLine1: '808 Mockery Blvd Apt 43', postalCode: '77020-1234' },
    { id: 'unit-44', name: '808 Mockery Boulevard #44', addressLine1: '808 Mockery Blvd Apt 44', postalCode: '77020-1234' },
  ];

  const service = (candidates: NamedAddressCandidate[]) => {
    const db = {
      propertywareBuilding: { findMany: jest.fn().mockResolvedValue(candidates) },
      jobberPropertyLink: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => ({ id: 'link-1', ...create })),
      },
      propertywareUnit: { count: jest.fn().mockResolvedValue(0) },
      invoice: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    return new JobberMappingService(db as never);
  };
  const resolve = async (
    property: { addressLine1: string; addressLine2?: string | null; jobberClientName: string | null; postalCode: string },
    candidates = units,
  ) => {
    const mapping = service(candidates);
    return mapping.resolveProperty(ORG, { jobberPropertyId: 'p-2', ...property }, await mapping.buildingIndex(ORG));
  };

  it('links the unit the client name says, on the address Jobber holds', async () => {
    await expect(
      resolve({ addressLine1: '808 Mockery Boulevard', jobberClientName: '808 Mockery Boulevard #43', postalCode: '77020' }),
    ).resolves.toMatchObject({ status: 'LINKED', propertywareBuildingId: 'unit-43' });
  });

  it('reads the name only as the same street with a unit after it', () => {
    expect(clientNameAsAddress('808 Mockery Boulevard', null, '808 Mockery Blvd #43')).toBe('808 Mockery Blvd #43');
    // Another house number: which house it is stays Jobber's address.
    expect(clientNameAsAddress('808 Mockery Boulevard', null, '809 Mockery Boulevard #43')).toBeNull();
    // A person's name, or the bare street: nothing to add.
    expect(clientNameAsAddress('808 Mockery Boulevard', null, 'Pat Example')).toBeNull();
    expect(clientNameAsAddress('808 Mockery Boulevard', null, '808 Mockery Blvd')).toBeNull();
    // Jobber's address names a unit already: the name never overrules it.
    expect(clientNameAsAddress('808 Mockery Boulevard', 'Apt 44', '808 Mockery Boulevard #43')).toBeNull();
    expect(clientNameAsAddress(null, null, '808 Mockery Boulevard #43')).toBeNull();
  });

  it('never links another house when the name carries another number', async () => {
    await expect(
      resolve({ addressLine1: '808 Mockery Boulevard', jobberClientName: '809 Mockery Boulevard #43', postalCode: '77020' }),
    ).resolves.toMatchObject({ status: 'UNMATCHED', propertywareBuildingId: null });
  });

  it('never overrules a unit on Jobber line 2', async () => {
    await expect(
      resolve({
        addressLine1: '808 Mockery Boulevard',
        addressLine2: '#44',
        jobberClientName: '808 Mockery Boulevard #43',
        postalCode: '77020',
      }),
    ).resolves.toMatchObject({ status: 'LINKED', propertywareBuildingId: 'unit-44' });
  });

  it('never overrules a building the address matches on its own', async () => {
    const building: NamedAddressCandidate[] = [
      ...units,
      { id: 'whole', name: 'Mockery block', addressLine1: '808 Mockery Blvd', postalCode: '77020' },
    ];
    await expect(
      resolve({ addressLine1: '808 Mockery Boulevard', jobberClientName: '808 Mockery Boulevard #43', postalCode: '77020' }, building),
    ).resolves.toMatchObject({ status: 'LINKED', propertywareBuildingId: 'whole' });
  });

  it('does not cross a ZIP boundary', async () => {
    await expect(
      resolve({ addressLine1: '808 Mockery Boulevard', jobberClientName: '808 Mockery Boulevard #43', postalCode: '77021' }),
    ).resolves.toMatchObject({ status: 'UNMATCHED' });
  });
});
