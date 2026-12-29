import { otherMaterialProblem, otherMaterialsCount, quantityTyped } from '@/src/utils/other-materials';

/** What was used on a job that was not on the truck, typed on the phone (the office, 2026-12-29). */
describe('an item typed because it was not on the truck', () => {
  it('reads how many as a number, with a comma or a point', () => {
    expect(quantityTyped('2')).toBe(2);
    expect(quantityTyped(' 0.5 ')).toBe(0.5);
    expect(quantityTyped('1,5')).toBe(1.5);
  });

  it('reads nothing usable from a blank, a word, zero, or more than two decimals', () => {
    for (const typed of ['', 'two', '0', '0.00', '1.234', '-1', '12345']) expect(quantityTyped(typed)).toBeNull();
  });

  it('needs what it is and how many before it is added, and nothing else', () => {
    expect(otherMaterialProblem(' ', '1')).toBe('Say what the item is.');
    expect(otherMaterialProblem('Door hinge', 'a few')).toBe('Say how many, as a number: 2, or 0.5.');
    expect(otherMaterialProblem('Door hinge', '2')).toBeNull();
  });

  it('is counted on the job’s Materials row, and not mentioned when there is none', () => {
    expect(otherMaterialsCount([])).toBeNull();
    expect(otherMaterialsCount([{ id: 'a' }, { id: 'b' }])).toBe('2 written by hand');
  });
});

// The office, 2026-12-29: "instead of opening to new page can we just put it there? also please make the ui/ux super friendly".
describe('the truck’s items on the Complete visit sheet', () => {
  const { MOST_TRUCK_ROWS, truckRows } = jest.requireActual<typeof import('@/src/utils/other-materials')>('@/src/utils/other-materials');
  const truck = Array.from({ length: 9 }, (_, index) => ({ itemId: `i-${index}`, code: `MNT-${index}`, name: index === 7 ? 'Wire nuts' : `Filter ${index}` }));

  it('shows the first few with no search, and every match with one', () => {
    expect(truckRows(truck, {}, '')).toHaveLength(MOST_TRUCK_ROWS);
    expect(truckRows(truck, {}, 'wire').map((item) => item.name)).toEqual(['Wire nuts']);
    expect(truckRows(truck, {}, 'mnt-8').map((item) => item.itemId)).toEqual(['i-8']);
    expect(truckRows(truck, {}, 'zzz')).toEqual([]);
  });

  it('keeps an item being counted in sight, first, whatever is searched next', () => {
    const counted = { 'i-7': 2 };
    expect(truckRows(truck, counted, '')[0]!.name).toBe('Wire nuts');
    expect(truckRows(truck, counted, '')).toHaveLength(MOST_TRUCK_ROWS);
    expect(truckRows(truck, counted, 'filter 1').map((item) => item.name)).toEqual(['Wire nuts', 'Filter 1']);
  });
});

describe('why an item was not saved, in plain words', () => {
  const { otherMaterialFailure } = jest.requireActual<typeof import('@/src/features/other-materials')>('@/src/features/other-materials');
  const { ApiConnectionError, ApiRefusalError } = jest.requireActual<typeof import('@/src/storage/offline-record-cache')>('@/src/storage/offline-record-cache');

  it('never shows the server’s "Cannot PUT /api/..." for an office not updated yet', () => {
    const said = otherMaterialFailure(new ApiRefusalError('Cannot PUT /api/v1/technician/inspections/x/other-materials/y', 404, 'REQUEST_FAILED'));
    expect(said).toContain('the office is still being updated');
    expect(said).not.toContain('/api/');
  });

  it('says the server’s own sentence when it has one, and no connection when there is none', () => {
    expect(otherMaterialFailure(new ApiRefusalError('A job holds at most 50 items written by hand.', 409, 'OTHER_MATERIALS_FULL'))).toBe('A job holds at most 50 items written by hand.');
    expect(otherMaterialFailure(new ApiConnectionError('offline', 'fault'))).toContain('no connection');
  });
});
