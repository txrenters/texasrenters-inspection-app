import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AddClientDialog, NewClientFlow } from './new-client';

/**
 * Jobber's "Create client or address" windows, kept in this app (the office,
 * 2026-12-17: "can we add a feature to add new client and their address the
 * same how as jobber works?"). A Save is one request; what comes back is the
 * place the job is booked at. Everything here is invented.
 */

const sent = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: Record<string, unknown> | undefined }>,
  clients: [] as unknown[],
  onMap: true,
  refuse: null as string | null,
  found: null as unknown,
  suggested: [] as unknown[],
  /** What the server says where the street is in its own list and the number typed is on none of it. */
  hint: null as string | null,
  own: [] as unknown[],
}));
const toasts = vi.hoisted(() => ({ success: [] as string[], warning: [] as string[] }));
vi.mock('@/lib/api', () => ({
  queryString: (query: Record<string, string>) =>
    query.search ? `?search=${query.search}` : query.address ? `?address=${query.address}` : '',
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    sent.calls.push({ path, method: init.method ?? 'GET', body });
    if (path.includes('/addresses/find')) return { found: sent.found };
    if (path.includes('/addresses/suggest')) return { suggestions: sent.suggested, hint: sent.hint };
    if (!init.method && path.includes('/admin/properties?')) return { items: sent.own };
    if (!init.method) return sent.clients;
    if (sent.refuse) throw new Error(sent.refuse);
    const address = body.address ?? { street1: '100 Sample Store Rd', city: 'Katy', state: 'TX', postalCode: '77449' };
    const named = Boolean(body.firstName || body.lastName || body.companyName) || path.endsWith('/properties');
    return {
      client: named ? { id: 'client-1', name: 'Sample Supply Co' } : null,
      property: {
        id: 'place-1',
        externalId: 'client-address-x',
        name: 'Sample Supply Co',
        addressLine1: address.street1,
        addressLine2: null,
        city: address.city,
        state: address.state,
        postalCode: address.postalCode,
        sourceSystem: 'client',
        appClientId: named ? 'client-1' : null,
        isActive: true,
        lastSyncedAt: '2026-12-17T00:00:00.000Z',
        portfolio: null,
      },
      onMap: sent.onMap,
    };
  },
}));
// The Title and Country lists are Radix popovers; buttons stand in for their items here.
vi.mock('@/components/ui/select', async () => {
  const React = await import('react');
  const Pick = React.createContext<(value: string) => void>(() => {});
  return {
    Select: ({ onValueChange, children }: { onValueChange: (value: string) => void; children: React.ReactNode }) => (
      <Pick.Provider value={onValueChange}>{children}</Pick.Provider>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => {
      const pick = React.useContext(Pick);
      return (
        <button onClick={() => pick(value)} type="button">
          {children}
        </button>
      );
    },
  };
});
vi.mock('sonner', () => ({
  toast: {
    success: (words: string) => toasts.success.push(words),
    warning: (words: string, more: { description: string }) => toasts.warning.push(`${words} | ${more.description}`),
  },
}));

const created = vi.fn();
const closed = vi.fn();
const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const mount = (typed = '') => wrap(<NewClientFlow onClose={closed} onCreated={created} open typed={typed} />);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const posts = () => sent.calls.filter((call) => call.method === 'POST');
const finds = () => sent.calls.filter((call) => call.path.includes('/addresses/find'));
const suggests = () => sent.calls.filter((call) => call.path.includes('/addresses/suggest'));
const ownSearches = () => sent.calls.filter((call) => call.path.includes('/admin/properties'));
const address = () => {
  type('Property street 1', '100 Sample Store Rd');
  type('Property city', 'Katy');
  type('Property state', 'TX');
  type('Property ZIP code', '77449');
};
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

beforeEach(() => {
  sent.calls = [];
  sent.hint = null;
  sent.clients = [];
  sent.onMap = true;
  sent.refuse = null;
  sent.found = null;
  sent.suggested = [];
  sent.own = [];
  toasts.success = [];
  toasts.warning = [];
  created.mockReset();
  closed.mockReset();
});

describe('Create client or address', () => {
  // The office, 2026-12-17: "it is like finding a address first, then there is address and without client, then we can add client".
  it('opens on the address, and saves it by itself where no client is typed, in one request', async () => {
    mount();
    expect(screen.getByRole('heading', { name: 'New address or client' })).toBeTruthy();
    // Closed or open, the window reads nothing until something is asked of it.
    expect(sent.calls).toEqual([]);
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients');
    expect(posts()[0]!.body).toMatchObject({
      firstName: '',
      lastName: '',
      companyName: '',
      address: { street1: '100 Sample Store Rd', city: 'Katy', state: 'TX', postalCode: '77449', country: 'United States' },
    });
    expect(created.mock.calls[0]![0]).toMatchObject({ id: 'place-1', sourceSystem: 'client', appClientId: null });
    expect(toasts.success).toEqual(['The address was saved']);
    expect(closed).toHaveBeenCalled();
  });

  it('"Find" reads an address typed on one line into the fields, once a press, and shows what it found to be checked', async () => {
    sent.found = { street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449', matched: '1111 SAMPLE RD, KATY, TX, 77449' };
    // What was typed in the search that found nothing is the address to look for.
    mount('1111 n sample rd katy');
    expect(value('Find an address')).toBe('1111 n sample rd katy');
    // Typing does not press Find: only the button and Enter do.
    type('Find an address', '1111 N Sample Rd katy');
    expect(finds()).toEqual([]);
    type('Property street 2', 'Suite 4');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));

    expect((await screen.findByRole('status')).textContent).toContain('Found: 1111 SAMPLE RD, KATY, TX, 77449');
    expect(finds()).toHaveLength(1);
    expect(finds()[0]!.path).toContain('address=1111 N Sample Rd katy');
    expect([value('Property street 1'), value('Property city'), value('Property state'), value('Property ZIP code')]).toEqual([
      '1111 N Sample Rd',
      'Katy',
      'TX',
      '77449',
    ]);
    // The suite is the office's own: Find does not know one, and leaves it.
    expect(value('Property street 2')).toBe('Suite 4');
    // Found is not saved: nothing is written until Save.
    expect(posts()).toEqual([]);
  });

  it('says so when Find matches nothing, and leaves the fields to be typed', async () => {
    mount();
    type('Find an address', '1 Nowhere At All');
    fireEvent.keyDown(screen.getByLabelText('Find an address'), { key: 'Enter' });
    expect((await screen.findByRole('status')).textContent).toContain('No address was found');
    expect(value('Property street 1')).toBe('');
    // Enter in the Find line looks up; it does not save the form.
    expect(posts()).toEqual([]);
  });

  // The office, 2026-12-18, with "1111" typed in the Address box: "can you add suggestion in buttom".
  it('lists places under the Address box once typing has paused, and a pick fills the fields without saving', async () => {
    sent.suggested = [
      { name: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' },
      { name: 'Sample Supply Co', street1: '200 Sample Blvd', city: 'Katy', state: 'TX', postalCode: '' },
    ];
    mount();
    // A house number alone is not asked about, however long it rests -- and the window says what it waits for
    // (the office, 2026-12-18, with "1111" typed and nothing under it: "where is the auto search?").
    type('Find an address', '1111');
    // Said once this app's own addresses have been looked through and have none with it.
    expect((await screen.findByText(/Suggestions appear once part of the street or a name is typed/)).textContent).toContain('No address here has that.');
    expect(suggests()).toEqual([]);
    // Each character is not a request: only where the typing rested is asked about.
    type('Find an address', '1111 n');
    type('Find an address', '1111 n s');
    type('Find an address', '1111 n sa');
    expect(suggests()).toEqual([]);
    const list = await screen.findByRole('list', { name: 'Suggested addresses' });
    // With a list under the box there is nothing to explain.
    expect(screen.queryByText(/Suggestions appear once/)).toBeNull();
    expect(screen.queryByText(/No suggestions for that/)).toBeNull();
    expect(suggests()).toHaveLength(1);
    expect(suggests()[0]!.path).toContain('address=1111 n sa');
    expect(list.textContent).toContain('1111 N Sample Rd, Katy, TX 77449');
    expect(list.textContent).toContain('Sample Supply Co');
    expect(screen.getByText('© OpenStreetMap contributors')).toBeTruthy();

    type('Property street 2', 'Suite 4');
    fireEvent.click(screen.getByRole('button', { name: /1111 N Sample Rd/ }));
    expect([value('Property street 1'), value('Property street 2'), value('Property city'), value('Property state'), value('Property ZIP code')]).toEqual([
      '1111 N Sample Rd',
      'Suite 4',
      'Katy',
      'TX',
      '77449',
    ]);
    // The line reads what was picked, the list is gone, and that line is not asked about.
    expect(value('Find an address')).toBe('1111 N Sample Rd, Katy, TX 77449');
    expect(screen.queryByRole('list', { name: 'Suggested addresses' })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Check it is the right one before saving');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(suggests()).toHaveLength(1);
    expect(finds()).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('takes a suggestion with the arrow keys and Enter, and says when its ZIP code is still to type', async () => {
    sent.suggested = [
      { name: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' },
      { name: 'Sample Supply Co', street1: '200 Sample Blvd', city: 'Katy', state: 'TX', postalCode: '' },
    ];
    mount();
    type('Find an address', 'sample supply');
    await screen.findByRole('list', { name: 'Suggested addresses' });
    const box = screen.getByLabelText('Find an address');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(screen.getByRole('button', { name: /Sample Supply Co/ }).getAttribute('aria-current')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect([value('Property street 1'), value('Property city'), value('Property ZIP code')]).toEqual(['200 Sample Blvd', 'Katy', '']);
    expect(screen.getByRole('status').textContent).toContain('without a ZIP code');
    // Enter took the suggestion: it neither pressed Find nor saved.
    expect(finds()).toEqual([]);
    expect(posts()).toEqual([]);
  });

  // The office, 2026-12-29, of "18521" typed for a store at 18251 and found by nothing.
  it('says which numbers the street has when the one typed is on none of it, from the app’s own street list', async () => {
    sent.hint = 'No 18521 on that street in our street list. Nearest numbers: Gulf Fwy 18101–18399 in Webster 77598. Check the number.';
    mount();
    type('Find an address', '18521 gulf');
    expect(await screen.findByText(/Nearest numbers: Gulf Fwy 18101–18399 in Webster 77598/)).toBeTruthy();
    expect(screen.queryByText(/No suggestions for that/)).toBeNull();
    expect(suggests()).toHaveLength(1);
  });

  it('says so when the words typed find nothing, once they have been asked about, and not before', async () => {
    mount();
    type('Find an address', 'zzz nowhere');
    expect(screen.queryByText(/No suggestions for that/)).toBeNull();
    expect(await screen.findByText('No suggestions for that. Keep typing, or press Find for a whole address.')).toBeTruthy();
    expect(suggests()).toHaveLength(1);
    // An empty box says nothing.
    type('Find an address', '');
    expect(screen.queryByText(/No suggestions for that|Suggestions appear once/)).toBeNull();
  });

  // The office, 2026-12-18: "if we have address in propertyware we will use it not only openstreet okay ?"
  it('lists the addresses already here first, by a house number alone too, and takes one as the place: nothing is made', async () => {
    const home = {
      id: 'home-1',
      externalId: 'pw-1',
      name: '1111 Sample Ridge Dr',
      addressLine1: '1111 Sample Ridge Dr',
      addressLine2: null,
      city: 'Katy',
      state: 'TX',
      postalCode: '77449',
      sourceSystem: 'propertyware',
      appClientId: null,
      isActive: true,
    };
    sent.own = [home, { ...home, id: 'place-9', name: 'Sample Supply Co', addressLine1: '1111 Sample Store Rd', sourceSystem: 'client', externalId: 'client-address-9' }];
    sent.suggested = [{ name: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' }];
    mount();
    // A house number alone finds the homes here, and asks OpenStreetMap nothing.
    type('Find an address', '1111');
    const list = await screen.findByRole('list', { name: 'Suggested addresses' });
    expect(ownSearches()).toHaveLength(1);
    expect(ownSearches()[0]!.path).toContain('search=1111');
    expect(suggests()).toEqual([]);
    expect(list.textContent).toContain('1111 Sample Ridge Dr, Katy, TX 77449');
    expect(list.textContent).toContain('Already here: from Propertyware');
    expect(list.textContent).toContain('Sample Supply Co');
    expect(list.textContent).toContain('Already here: saved in this app');
    // None of this list is OpenStreetMap's, so it carries no credit.
    expect(screen.queryByText('© OpenStreetMap contributors')).toBeNull();

    // With a street begun, the homes here lead and OpenStreetMap's follow.
    type('Find an address', '1111 s');
    await waitFor(() => expect(suggests()).toHaveLength(1));
    const rows = () => Array.from(screen.getByRole('list', { name: 'Suggested addresses' }).querySelectorAll('button')).map((row) => row.textContent ?? '');
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[0]).toContain('1111 Sample Ridge Dr');
    expect(rows()[2]).toContain('1111 N Sample Rd');
    expect(screen.getByText('© OpenStreetMap contributors')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /1111 Sample Ridge Dr/ }));
    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0]![0]).toMatchObject({ id: 'home-1', sourceSystem: 'propertyware' });
    expect(closed).toHaveBeenCalled();
    expect(toasts.success).toEqual(['That address is already here']);
    // It was already a place: nothing was made, here or anywhere.
    expect(posts()).toEqual([]);
  });

  it('suggests nothing for what the window opened with, until it is changed', async () => {
    sent.suggested = [{ name: null, street1: '1111 N Sample Rd', city: 'Katy', state: 'TX', postalCode: '77449' }];
    mount('1111 n sample rd katy');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(sent.calls).toEqual([]);
    type('Find an address', '1111 n sample rd kat');
    await screen.findByRole('list', { name: 'Suggested addresses' });
    expect(suggests()).toHaveLength(1);
  });

  it('saves the client with the address when one is named', async () => {
    mount();
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Ms.' }));
    type('Company name', 'Sample Supply Co');
    type('Phone number', '555-010-0100');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()[0]!.body).toMatchObject({ title: 'Ms.', companyName: 'Sample Supply Co', phone: '555-010-0100', contacts: [], billingAddress: null });
    expect(toasts.success).toEqual(['Sample Supply Co is a client here']);
  });

  it('sends nothing until the address is whole, or while a client’s details have nobody to belong to', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Enter the street.');
    type('Property street 1', '100 Sample Store Rd');
    type('Property city', 'Katy');
    type('Property state', 'TX');
    expect(screen.getByRole('alert').textContent).toBe('Enter the ZIP code.');
    type('Property ZIP code', '77449');
    type('Phone number', '555-010-0100');
    expect(screen.getByRole('alert').textContent).toContain('Enter a first name, a last name or a company name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(posts()).toEqual([]);
  });

  it('"Show every client detail" adds other contacts and a billing address of its own', async () => {
    mount();
    expect(screen.queryByText('Additional contacts')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show every client detail' }));
    type('Company name', 'Sample Supply Co');
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    type('Contact 1 name', 'Front Desk');
    type('Contact 1 phone', '555-010-0101');
    // A row added and left empty is not a contact.
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Billing address is the same as property address' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Enter the billing street.');
    type('Billing street 1', '1 Billing Way');
    type('Billing city', 'Houston');
    type('Billing state', 'TX');
    type('Billing ZIP code', '77001');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toMatchObject({
      contacts: [{ name: 'Front Desk', phone: '555-010-0101', email: '' }],
      billingAddress: { street1: '1 Billing Way', city: 'Houston', state: 'TX', postalCode: '77001' },
    });
  });

  it('says so when the address could not be found for the map, and still gives the place back', async () => {
    sent.onMap = false;
    mount();
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(toasts.success).toEqual([]);
    expect(toasts.warning[0]).toContain('could not be found for the map yet');
  });

  it("says the server's reason when it refuses, and keeps what was typed", async () => {
    sent.refuse = 'That address is already here as “100 Sample Store Rd”. Search for it and choose it.';
    mount();
    type('Company name', 'Sample Supply Co');
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already here');
    expect(created).not.toHaveBeenCalled();
    expect(value('Company name')).toBe('Sample Supply Co');
  });

  it('adds the address typed to a client already here, chosen from the list', async () => {
    sent.clients = [
      { id: 'client-1', name: 'Sample Supply Co', phone: '555-010-0100', email: null, properties: [{ id: 'place-0', address: '1 First St, Katy, TX 77449' }] },
      { id: 'client-2', name: 'Other Client', phone: null, email: null, properties: [{ id: 'a', address: 'x' }, { id: 'b', address: 'y' }] },
    ];
    mount();
    address();
    fireEvent.click(screen.getByRole('button', { name: 'This address is for a client already here' }));
    expect(await screen.findByText('1 First St, Katy, TX 77449')).toBeTruthy();
    expect(screen.getByText('2 Properties')).toBeTruthy();
    fireEvent.click(screen.getByText('Sample Supply Co'));

    expect(screen.getByRole('heading', { name: 'New address for Sample Supply Co' })).toBeTruthy();
    // The address typed before the client was chosen is still there.
    expect(value('Property street 1')).toBe('100 Sample Store Rd');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients/client-1/properties');
    expect(posts()[0]!.body).toMatchObject({ address: { street1: '100 Sample Store Rd' } });
    expect(posts()[0]!.body).not.toHaveProperty('clientId');
    expect(toasts.success).toEqual(['The address was added to Sample Supply Co']);
  });

  // The office, 2026-12-18, with Jobber's search: an address picked there is "assigned to a client", one already here or a new one.
  const PICKED = { street1: '100 Sample Store Rd', city: 'Katy', state: 'TX', postalCode: '77449' };
  const mountPicked = () => wrap(<NewClientFlow onClose={closed} onCreated={created} open place={PICKED} />);

  it('opens on the clients for an address picked in the search, and adds it to the one chosen with nothing typed again', async () => {
    sent.clients = [{ id: 'client-1', name: 'Sample Supply Co', phone: null, email: null, properties: [{ id: 'place-0', address: '1 First St, Katy, TX 77449' }] }];
    mountPicked();
    expect(screen.getByRole('heading', { name: 'Select or create a client' })).toBeTruthy();
    expect(screen.getByText(/For 100 Sample Store Rd, Katy, TX 77449./)).toBeTruthy();
    fireEvent.click(await screen.findByText('Sample Supply Co'));

    expect(value('Property street 1')).toBe('100 Sample Store Rd');
    expect(value('Property ZIP code')).toBe('77449');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients/client-1/properties');
    expect(posts()[0]!.body).toMatchObject({ address: PICKED });
  });

  it('goes from those clients to "Create new client" with the picked address filled in, and asks nothing about it again', async () => {
    mountPicked();
    fireEvent.click(screen.getByRole('button', { name: 'Create new client' }));
    expect(screen.getByRole('heading', { name: 'New address or client' })).toBeTruthy();
    expect(value('Find an address')).toBe('100 Sample Store Rd, Katy, TX 77449');
    expect(value('Property street 1')).toBe('100 Sample Store Rd');
    expect(value('Property city')).toBe('Katy');
    type('Company name', 'Sample Supply Co');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients');
    expect(posts()[0]!.body).toMatchObject({ companyName: 'Sample Supply Co', address: PICKED });
    // The line the window opened with is not looked up: it was picked from a list already.
    expect(suggests()).toEqual([]);
    expect(finds()).toEqual([]);
  });
});

describe('+ Add client', () => {
  const PLACE = { id: 'place-1', addressLine1: '100 Sample Store Rd', addressLine2: null, city: 'Katy', state: 'TX', postalCode: '77449' };

  it('gives an address that has none its client, without asking for the address again', async () => {
    wrap(<AddClientDialog onAdded={created} onClose={closed} open property={PLACE} />);
    expect(screen.getByText(/For 100 Sample Store Rd, Katy, TX 77449/)).toBeTruthy();
    expect(screen.queryByLabelText('Property street 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Enter a first name, a last name or a company name.');
    expect(posts()).toEqual([]);

    type('Company name', 'Sample Supply Co');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.path).toBe('/api/v1/admin/properties/place-1/client');
    expect(posts()[0]!.body).toMatchObject({ companyName: 'Sample Supply Co' });
    expect(posts()[0]!.body).not.toHaveProperty('address');
    expect(posts()[0]!.body).not.toHaveProperty('propertyId');
    expect(created.mock.calls[0]![0]).toMatchObject({ id: 'place-1', appClientId: 'client-1' });
    expect(closed).toHaveBeenCalled();
  });
});
