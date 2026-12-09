import {
  addressKeyCandidates,
  buildBuildingIndex,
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
