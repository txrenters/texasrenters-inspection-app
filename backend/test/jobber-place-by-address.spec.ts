import { placesByAddress, postalCodesOf } from '../src/integrations/jobber/jobber-place-by-address';

/**
 * Jobber's own work at an address this app holds, on the map though its Jobber property was never linked
 * (2026-12-23: a make-ready at the office, "not on the map", beside a visit made here at the same address).
 * Addresses invented.
 */
const building = (id: string, addressLine1: string, postalCode: string | null = '77001', name: string | null = null) => ({ id, name: name ?? addressLine1, addressLine1, postalCode });
const property = (jobberPropertyId: string, street1: string | null, postalCode: string | null = '77001', street2: string | null = null) => ({ jobberPropertyId, street1, street2, postalCode });

describe("a Jobber visit's place, from its address", () => {
  it('is the one property here at that street and ZIP, whatever note Jobber wrote after the street', () => {
    const places = placesByAddress(
      [property('jp-1', '12 Sample Drive (New Office)', '77001-1234'), property('jp-2', '40 Lantern Row')],
      [building('b-office', '12 Sample Drive'), building('b-other', '99 Elsewhere St')],
    );
    expect([...places]).toEqual([['jp-1', 'b-office']]);
  });

  it('is none when two properties here share the address: nobody guesses between them', () => {
    const places = placesByAddress([property('jp-1', '12 Sample Drive')], [building('b-1', '12 Sample Drive'), building('b-2', '12 Sample Drive')]);
    expect(places.size).toBe(0);
  });

  it('is none for another ZIP, no street, or no ZIP at all', () => {
    const here = [building('b-office', '12 Sample Drive')];
    expect(placesByAddress([property('jp-1', '12 Sample Drive', '77002')], here).size).toBe(0);
    expect(placesByAddress([property('jp-2', null)], here).size).toBe(0);
    expect(placesByAddress([property('jp-3', '12 Sample Drive', null)], here).size).toBe(0);
    expect(placesByAddress([], here).size).toBe(0);
    expect(placesByAddress([property('jp-1', '12 Sample Drive')], []).size).toBe(0);
  });

  it('reads properties only in the ZIP codes of the visits that need a place', () => {
    expect(postalCodesOf([property('a', 'x', '77001-1234'), property('b', 'y', '77001'), property('c', 'z', '77043'), property('d', 'w', null)])).toEqual(['77001', '77043']);
  });
});
