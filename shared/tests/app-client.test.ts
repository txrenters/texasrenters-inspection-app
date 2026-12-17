import { describe, expect, it } from 'vitest';

import { addClientSchema, clientDisplayName, foundAddress, isClientProperty, newClientAddressSchema, newClientSchema } from '../src/contracts/app-client';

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
