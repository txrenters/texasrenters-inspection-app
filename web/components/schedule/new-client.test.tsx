import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NewClientFlow } from './new-client';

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
}));
const toasts = vi.hoisted(() => ({ success: [] as string[], warning: [] as string[] }));
vi.mock('@/lib/api', () => ({
  queryString: (query: Record<string, string>) => (query.search ? `?search=${query.search}` : ''),
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    sent.calls.push({ path, method: init.method ?? 'GET', body });
    if (!init.method) return sent.clients;
    if (sent.refuse) throw new Error(sent.refuse);
    return {
      client: { id: 'client-1', name: 'Sample Supply Co' },
      property: {
        id: 'place-1',
        externalId: 'client-address-x',
        name: 'Sample Supply Co',
        addressLine1: body.address.street1,
        addressLine2: null,
        city: body.address.city,
        state: body.address.state,
        postalCode: body.address.postalCode,
        sourceSystem: 'client',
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
const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewClientFlow onClose={closed} onCreated={created} open />
    </QueryClientProvider>,
  );
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const posts = () => sent.calls.filter((call) => call.method === 'POST');
const address = () => {
  type('Property street 1', '100 Sample Store Rd');
  type('Property city', 'Katy');
  type('Property state', 'TX');
  type('Property ZIP code', '77449');
};

beforeEach(() => {
  sent.calls = [];
  sent.clients = [];
  sent.onMap = true;
  sent.refuse = null;
  toasts.success = [];
  toasts.warning = [];
  created.mockReset();
  closed.mockReset();
});

describe('Create client or address', () => {
  it('opens on "Select or create a client", and "Create new client" saves the client with its address in one request', async () => {
    mount();
    expect(await screen.findByText('No client has been made here yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create new client' }));

    expect(screen.getByRole('heading', { name: 'New client' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ms.' }));
    type('Company name', 'Sample Supply Co');
    type('Phone number', '555-010-0100');
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients');
    expect(posts()[0]!.body).toMatchObject({
      title: 'Ms.',
      companyName: 'Sample Supply Co',
      phone: '555-010-0100',
      contacts: [],
      billingAddress: null,
      address: { street1: '100 Sample Store Rd', city: 'Katy', state: 'TX', postalCode: '77449', country: 'United States' },
    });
    // The place goes back to the window that asked, to book the job at.
    expect(created.mock.calls[0]![0]).toMatchObject({ id: 'place-1', sourceSystem: 'client', addressLine1: '100 Sample Store Rd' });
    expect(toasts.success).toEqual(['Sample Supply Co is a client here']);
    expect(closed).toHaveBeenCalled();
  });

  it('sends nothing until there is a name and a whole address, and says what is missing', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create new client' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Enter a first name, a last name or a company name.');

    type('First name', 'Sample');
    expect(screen.getByRole('alert').textContent).toBe('Enter the street.');
    type('Property street 1', '100 Sample Store Rd');
    type('Property city', 'Katy');
    type('Property state', 'TX');
    expect(screen.getByRole('alert').textContent).toBe('Enter the ZIP code.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(posts()).toEqual([]);
  });

  it('"Show every client detail" adds other contacts and a billing address of its own', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create new client' }));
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
    fireEvent.click(await screen.findByRole('button', { name: 'Create new client' }));
    type('Company name', 'Sample Supply Co');
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(toasts.success).toEqual([]);
    expect(toasts.warning[0]).toContain('could not be found for the map yet');
  });

  it("says the server's reason when it refuses, and keeps what was typed", async () => {
    sent.refuse = 'That address is already here as “100 Sample Store Rd”. Search for it and choose it.';
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create new client' }));
    type('Company name', 'Sample Supply Co');
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect((await screen.findByRole('alert')).textContent).toContain('already here');
    expect(created).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Company name') as HTMLInputElement).value).toBe('Sample Supply Co');
  });

  it('adds another address to a client already here, chosen from the list', async () => {
    sent.clients = [
      { id: 'client-1', name: 'Sample Supply Co', phone: '555-010-0100', email: null, properties: [{ id: 'place-0', address: '1 First St, Katy, TX 77449' }] },
      { id: 'client-2', name: 'Other Client', phone: null, email: null, properties: [{ id: 'a', address: 'x' }, { id: 'b', address: 'y' }] },
    ];
    mount();
    expect(await screen.findByText('1 First St, Katy, TX 77449')).toBeTruthy();
    expect(screen.getByText('2 Properties')).toBeTruthy();
    fireEvent.click(screen.getByText('Sample Supply Co'));

    expect(screen.getByRole('heading', { name: 'New address for Sample Supply Co' })).toBeTruthy();
    address();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(posts()[0]!.path).toBe('/api/v1/admin/clients/client-1/properties');
    expect(posts()[0]!.body).toMatchObject({ address: { street1: '100 Sample Store Rd' } });
    expect(posts()[0]!.body).not.toHaveProperty('clientId');
    expect(toasts.success).toEqual(['The address was added to Sample Supply Co']);
  });
});
