import { describe, expect, it } from 'vitest';

import { detectPlaceKind, editPlaceSchema, isOwnOffice, newClientSchema, OFFICE_ADDRESS, placeKindFromName, placeKindFromTag, placeKindOf } from '../src/index.js';

/**
 * What an address that is not a managed home is (the office, 2026-12-30:
 * "stores/offices/others ... with auto detect when we create them"). The
 * chains are named, since they are what is being told; every address is
 * invented but our own office's, which this app already holds.
 */

const [OWN_STREET, , , OWN_STATE_ZIP] = OFFICE_ADDRESS.split(',').map((part) => part.trim());
const OWN_ZIP = OWN_STATE_ZIP!.split(' ')[1]!;

describe('what a name says', () => {
  it.each(['The Home Depot', 'home depot katy', 'Lowe’s Home Improvement', "Lowe's", 'LOWES', 'Sherwin-Williams Paints', 'Ace Hardware', 'Sample Supply Co', 'Sample Appliance'])(
    'a store: %s',
    (name) => expect(placeKindFromName(name)).toBe('STORE'),
  );
  // "Office" in a store's name does not make it an office.
  it.each(['Office Depot', 'OfficeMax'])('a store, not an office: %s', (name) => expect(placeKindFromName(name)).toBe('STORE'));
  it.each(['TexasRenters office', 'Main Office', 'Sample Realty', 'Sample Property Management'])('an office: %s', (name) => expect(placeKindFromName(name)).toBe('OFFICE'));
  it.each(['US Post Office', 'Sample Person', 'Sample School', 'Restore Church', '', null])('nothing: %s', (name) => expect(placeKindFromName(name)).toBeNull());
});

describe('what OpenStreetMap’s tag says', () => {
  it('is a store for any shop, an office for any office, and nothing for the rest', () => {
    expect(placeKindFromTag('shop', 'doityourself')).toBe('STORE');
    expect(placeKindFromTag('building', 'retail')).toBe('STORE');
    expect(placeKindFromTag('office', 'estate_agent')).toBe('OFFICE');
    expect(placeKindFromTag('building', 'house')).toBeNull();
    expect(placeKindFromTag(undefined, undefined)).toBeNull();
  });
});

describe('the type a new address is given', () => {
  it('is our own office by its address, whatever it is called and whatever suite is written', () => {
    expect(isOwnOffice({ street1: OWN_STREET, postalCode: OWN_ZIP })).toBe(true);
    expect(detectPlaceKind({ name: '', street1: `${OWN_STREET} Suite 4`, postalCode: `${OWN_ZIP}-0001` })).toBe('OFFICE');
    // The same street and number in another town is not ours; nor is a number that only starts with ours.
    expect(isOwnOffice({ street1: OWN_STREET, postalCode: '00000' })).toBe(false);
    expect(isOwnOffice({ street1: `1${OWN_STREET}`, postalCode: OWN_ZIP })).toBe(false);
    expect(isOwnOffice({ street1: null, postalCode: null })).toBe(false);
  });

  it('is "other" for one named by its street, whatever the street is called', () => {
    expect(detectPlaceKind({ name: '200 Depot Ln', street1: '200 Depot Ln', postalCode: '77449' })).toBe('OTHER');
    expect(detectPlaceKind({ name: '', street1: '', postalCode: '' })).toBe('OTHER');
    expect(detectPlaceKind({ name: 'Sample School', street1: '1 Sample Rd', postalCode: '77449' })).toBe('OTHER');
  });

  it('reads a stored or an older answer safely', () => {
    expect([placeKindOf('STORE'), placeKindOf(null), placeKindOf('HOUSE')]).toEqual(['STORE', 'OTHER', 'OTHER']);
  });
});

describe('what is sent', () => {
  const address = { street1: '1 Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' };
  const requestKey = '11111111-1111-4111-8111-111111111111';

  it('takes a name and a type for the place, neither of which makes a client, and needs neither', () => {
    expect(newClientSchema.parse({ requestKey, address, placeName: ' The  Home Depot ', placeKind: 'STORE' })).toMatchObject({
      placeName: 'The Home Depot',
      placeKind: 'STORE',
      firstName: '',
      companyName: '',
    });
    // The Schedule's own window, and a phone or console of an earlier release, send neither.
    expect(newClientSchema.parse({ requestKey, address })).toMatchObject({ placeName: '', placeKind: null });
    expect(newClientSchema.safeParse({ requestKey, address, placeKind: 'HOME' }).success).toBe(false);
  });

  it('edits a name, never to nothing', () => {
    expect(editPlaceSchema.parse({ name: ' Main   office ', placeKind: 'OFFICE' })).toEqual({ name: 'Main office', placeKind: 'OFFICE' });
    expect(editPlaceSchema.safeParse({ name: '   ', placeKind: 'OFFICE' }).success).toBe(false);
  });
});
