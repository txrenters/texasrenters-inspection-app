import { describe, expect, it } from 'vitest';

import { addClientSchema, addressSuggestions, clientDisplayName, foundAddress, shortStreet, typedHouseNumber, worthSuggesting, isClientProperty, newClientAddressSchema, newClientSchema } from '../src/contracts/app-client';

/**
 * The "New client" form's rules (the office, 2026-12-17: "add new client an
 * their address the same how as jobber works"). Everything here is invented.
 */

const KEY = '11111111-1111-4111-8111-111111111111';
const ADDRESS = { street1: ' 100  Sample Store Rd ', city: 'Katy', state: 'TX', postalCode: '77449' };

describe('a new client', () => {
  // The office, 2026-12-17: "there is address and without client, then we can add client".
  it('may be an address alone, but a phone or a lead source needs somebody to belong to, and the address must be whole', () => {
    expect(newClientSchema.safeParse({ requestKey: KEY, address: ADDRESS }).success).toBe(true);
    expect(newClientSchema.safeParse({ requestKey: KEY, phone: '555-010-0100', address: ADDRESS }).error?.issues[0]?.message).toContain(
      'Enter a first name, a last name or a company name',
    );
    expect(addClientSchema.safeParse({ requestKey: KEY, phone: '555-010-0100' }).success).toBe(false);
    expect(addClientSchema.safeParse({ requestKey: KEY, lastName: 'Person' }).success).toBe(true);
    expect(newClientSchema.safeParse({ requestKey: KEY, lastName: 'Person', address: { ...ADDRESS, city: '' } }).error?.issues[0]?.message).toBe(
      'Enter the city.',
    );
    expect(newClientSchema.safeParse({ requestKey: KEY, lastName: 'Person', address: ADDRESS }).success).toBe(true);
  });

  it('is kept as typed, with stray spaces taken out, and billed at the property unless a billing address is given', () => {
    const client = newClientSchema.parse({ requestKey: KEY, companyName: '  Sample   Supply Co ', address: ADDRESS });
    expect(client).toMatchObject({
      title: null,
      companyName: 'Sample Supply Co',
      contacts: [],
      billingAddress: null,
      address: { street1: '100 Sample Store Rd', street2: '', country: 'United States' },
    });
  });

  it('refuses a title that is not one of Jobber’s, an email that is not one, and a contact with nothing in it', () => {
    const base = { requestKey: KEY, companyName: 'Sample', address: ADDRESS };
    expect(newClientSchema.safeParse({ ...base, title: 'Sir' }).success).toBe(false);
    expect(newClientSchema.safeParse({ ...base, title: 'Dr.' }).success).toBe(true);
    expect(newClientSchema.safeParse({ ...base, email: 'not an email' }).success).toBe(false);
    expect(newClientSchema.safeParse({ ...base, email: 'desk@example.test' }).success).toBe(true);
    expect(newClientSchema.safeParse({ ...base, contacts: [{}] }).success).toBe(false);
    expect(newClientSchema.safeParse({ ...base, contacts: [{ phone: '555-010-0101' }] }).success).toBe(true);
  });

  it('is named by its company, else by the person', () => {
    expect(clientDisplayName({ firstName: 'Sample', lastName: 'Person', companyName: 'Sample Supply Co' })).toBe('Sample Supply Co');
    expect(clientDisplayName({ firstName: 'Sample', lastName: 'Person', companyName: ' ' })).toBe('Sample Person');
  });
});

describe('another address for a client', () => {
  it('needs the form’s key and a whole address', () => {
    expect(newClientAddressSchema.safeParse({ address: ADDRESS }).success).toBe(false);
    expect(newClientAddressSchema.safeParse({ requestKey: KEY, address: ADDRESS }).success).toBe(true);
  });
});

describe('a place', () => {
  it('is a client’s address only by its source, which no sync writes', () => {
    expect(isClientProperty({ sourceSystem: 'client' })).toBe(true);
    expect(isClientProperty({ sourceSystem: 'propertyware' })).toBe(false);
    expect(isClientProperty({})).toBe(false);
  });
});

describe('what Find made of an address typed on one line', () => {
  it('takes the city, state and ZIP from the answer, and keeps the street as it was typed', () => {
    // Census writes "1111 SAMPLE RD" for "1111 N Sample Rd": the office's own spelling is kept.
    expect(foundAddress('1111 N Sample Rd katy', '1111 SAMPLE RD, KATY, TX, 77449')).toEqual({
      street1: '1111 N Sample Rd',
      city: 'Katy',
      state: 'TX',
      postalCode: '77449',
      matched: '1111 SAMPLE RD, KATY, TX, 77449',
    });
    expect(foundAddress('1111 n sample rd, 77449', '1111 SAMPLE RD, KATY, TX, 77449')?.street1).toBe('1111 n sample rd');
  });

  it('uses the answer’s own street where the typed one cannot be told apart, or is another house number', () => {
    expect(foundAddress('sample rd 1111 tx', '1111 SAMPLE RD, KATY, TX, 77449')?.street1).toBe('1111 Sample Rd');
    expect(foundAddress('1112 Sample Rd Katy', '1111 SAMPLE RD, KATY, TX, 77449')?.street1).toBe('1111 Sample Rd');
    expect(foundAddress('1111 Sample Rd Katy', '1111 SAMPLE RD, SAN ANTONIO, TX, 78201')?.city).toBe('San Antonio');
  });

  it('is nothing where the answer is not street, city, state, ZIP', () => {
    expect(foundAddress('1111 Sample Rd Katy', 'KATY, TX')).toBeNull();
  });
});

/**
 * The list under the Address box (the office, 2026-12-18): OpenStreetMap's
 * places, written as Jobber writes an address in Houston. Invented.
 */
describe('what is suggested under the Address box', () => {
  const place = (properties: Record<string, unknown>) => ({ type: 'Feature', properties });
  const HOUSE = { housenumber: '1111', street: 'North Sample Road', city: 'Katy', state: 'Texas', postcode: '77449', countrycode: 'US' };

  it('asks about three characters with a letter among them, and not about a house number alone', () => {
    expect(worthSuggesting('1111')).toBe(false);
    expect(worthSuggesting(' 1 s ')).toBe(true);
    expect(worthSuggesting('ab')).toBe(false);
    expect(worthSuggesting('Sample Supply')).toBe(true);
  });

  it('writes a street the way the post does, and leaves a street named for a direction alone', () => {
    expect(shortStreet('North Sample Avenue')).toBe('N Sample Ave');
    expect(shortStreet('Sample Street West')).toBe('Sample St W');
    expect(shortStreet('South Sample Houston Parkway East')).toBe('S Sample Houston Pkwy E');
    expect(shortStreet('North Street')).toBe('North St');
    expect(shortStreet('Sample Rose Hill Road')).toBe('Sample Rose Hill Rd');
    expect(shortStreet('Avenue B')).toBe('Avenue B');
  });

  it('reads a house and a store into the form’s fields, "TX" for Texas', () => {
    expect(addressSuggestions({ features: [place(HOUSE), place({ ...HOUSE, name: 'Sample Supply Co', housenumber: '200', street: 'Sample Boulevard' })] })).toEqual([
      { name: null, kind: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' },
      { name: 'Sample Supply Co', kind: 'STORE', street1: '200 Sample Blvd', city: 'Katy', state: 'TX', postalCode: '77449' },
    ]);
  });

  // The office, 2026-12-30: "with auto detect when we create them and auto suggest".
  it('says what the place is by its tag before its name, and nothing for a house', () => {
    const kinds = (properties: Record<string, unknown>) => addressSuggestions({ features: [place({ ...HOUSE, ...properties })] })[0]?.kind;
    expect(kinds({ name: 'Sample & Sons', osm_key: 'shop', osm_value: 'doityourself' })).toBe('STORE');
    expect(kinds({ name: 'Sample Partners', osm_key: 'office', osm_value: 'company' })).toBe('OFFICE');
    // The tag wins: a shop with "office" in its name is a shop.
    expect(kinds({ name: 'Sample Office Furniture', osm_key: 'shop', osm_value: 'furniture' })).toBe('STORE');
    expect(kinds({ name: 'Sample School', osm_key: 'amenity', osm_value: 'school' })).toBeNull();
    expect(kinds({})).toBeNull();
  });

  it('drops what the form could not be whole from, another state, and the same place twice; five at most', () => {
    const many = Array.from({ length: 9 }, (_, index) => place({ ...HOUSE, housenumber: String(100 + index) }));
    expect(
      addressSuggestions({
        features: [
          place({ ...HOUSE, housenumber: undefined }),
          place({ ...HOUSE, street: '' }),
          place({ ...HOUSE, city: undefined }),
          place({ ...HOUSE, state: 'Oklahoma' }),
          place({ ...HOUSE, countrycode: 'MX' }),
          place(HOUSE),
          place(HOUSE),
          null,
          { properties: 'no' },
          ...many,
        ],
      }).map((found) => found.street1),
    ).toEqual(['1111 N Sample Rd', '100 N Sample Rd', '101 N Sample Rd', '102 N Sample Rd', '103 N Sample Rd']);
  });

  // The office, 2026-12-18: "9086 N Point DR" was answered with places that only had "Point" in their names.
  it('keeps only the places at the house number typed, when one was', () => {
    expect(typedHouseNumber('9086 N Sample Point DR')).toBe('9086');
    expect(typedHouseNumber(' 12b Sample St')).toBe('12b');
    // Still being typed, or not a number at the front: no house is named yet.
    expect(typedHouseNumber('9086')).toBeNull();
    expect(typedHouseNumber('9086 ')).toBeNull();
    expect(typedHouseNumber('Sample Supply 9086')).toBeNull();

    const features = [place({ ...HOUSE, name: 'Sample Point Credit Union', housenumber: '141' }), place({ ...HOUSE, housenumber: '9086' })];
    expect(addressSuggestions({ features }, '9086').map((found) => found.street1)).toEqual(['9086 N Sample Rd']);
    expect(addressSuggestions({ features }, null)).toHaveLength(2);
  });

  it('leaves the ZIP to be typed where the answer has none, and is empty for an answer of another shape', () => {
    expect(addressSuggestions({ features: [place({ ...HOUSE, postcode: '25826-1' })] })[0]?.postalCode).toBe('');
    expect(addressSuggestions(null)).toEqual([]);
    expect(addressSuggestions({ features: 'none' })).toEqual([]);
  });
});
