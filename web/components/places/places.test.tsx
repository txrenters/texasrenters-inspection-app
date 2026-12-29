import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PropertiesPage from '@/app/(admin)/properties/page';
import type * as Api from '@/lib/api';

/**
 * "Stores, offices & others" (the office, 2026-12-30): the second list of
 * "Properties & addresses", and the window that adds to it "with auto detect
 * when we create them and auto suggest". Every address is invented.
 */

const sent = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: Record<string, unknown> | undefined }>,
  places: [] as Array<Record<string, unknown>>,
  suggested: [] as unknown[],
  own: [] as unknown[],
  refuse: null as string | null,
}));
const granted = vi.hoisted(() => ({ keys: new Set<string>() }));
const url = vi.hoisted(() => ({ search: 'type=places', replace: vi.fn(), push: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));

vi.mock('sonner', () => ({ toast: toasts }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => granted.keys.has(key) }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/properties',
  useRouter: () => ({ replace: url.replace, push: url.push }),
  useSearchParams: () => new URLSearchParams(url.search),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof Api>()),
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const query = new URLSearchParams(path.split('?')[1]);
    sent.calls.push({ path, method: init.method ?? 'GET', body });
    if (path.includes('/addresses/suggest')) return { suggestions: sent.suggested };
    if (init.method) {
      if (sent.refuse) throw new Error(sent.refuse);
      return {
        client: null,
        property: { id: 'place-9', name: body.placeName ?? body.name, addressLine1: '1 Sample Rd', sourceSystem: 'client', placeKind: body.placeKind },
        onMap: true,
      };
    }
    if (query.get('directory') !== 'PLACES') return { items: sent.own, total: sent.own.length, page: 1, pageSize: 5, totalPages: 1 };
    const rows = sent.places.filter((row) => !query.get('placeKind') || row.placeKind === query.get('placeKind'));
    return { items: rows, total: rows.length, page: 1, pageSize: 20, totalPages: 1 };
  },
}));

const place = (over: Record<string, unknown> = {}) => ({
  id: 'place-1',
  externalId: 'client-address-1',
  name: 'The Home Depot',
  addressLine1: '1 Sample Rd',
  city: 'Katy',
  state: 'TX',
  postalCode: '77449',
  sourceSystem: 'client',
  placeKind: 'STORE',
  appClientId: null,
  isActive: true,
  lastSyncedAt: '2026-12-30T00:00:00.000Z',
  portfolio: null,
  _count: { units: 0, inspections: 2 },
  ...over,
});

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PropertiesPage />
    </QueryClientProvider>,
  );
const writes = () => sent.calls.filter((call) => call.method !== 'GET');
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
/** The type pressed in the window. */
const chosen = () => within(screen.getByRole('group', { name: 'Type' })).getByRole('button', { pressed: true }).textContent;

beforeEach(() => {
  sent.calls = [];
  sent.places = [place(), place({ id: 'place-2', name: 'TexasRenters office', placeKind: 'OFFICE', addressLine1: '2 Sample Rd' })];
  sent.suggested = [];
  sent.own = [];
  sent.refuse = null;
  granted.keys = new Set(['properties:read', 'inspections:manage']);
  url.search = 'type=places';
  url.replace.mockReset();
  url.push.mockReset();
  Object.values(toasts).forEach((toast) => toast.mockReset());
});

describe('the list', () => {
  it('shows each address with its type, and how many there are of each', async () => {
    mount();
    expect(screen.getByRole('heading', { level: 1, name: 'Stores, offices & others' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Stores, offices and other addresses' });
    const row = within(table).getByRole('link', { name: /^The Home Depot/ }).closest('tr')!;
    expect(row.textContent).toContain('Store');
    expect(row.textContent).toContain('1 Sample Rd');
    expect(within(table).getByRole('link', { name: /^The Home Depot/ }).getAttribute('href')).toBe('/properties/place-1');
    await waitFor(() => expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All2', 'Stores1', 'Offices1', 'Others0']));
    // Only this list is read: none of these is a home.
    expect(sent.calls.every((call) => call.path.includes('directory=PLACES'))).toBe(true);
  });

  it('stays on this list when its filters are cleared', async () => {
    url.search = 'type=places&kind=OTHER&q=zzz';
    mount();
    expect(await screen.findByText('No matching addresses')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Clear/ })[0]!);
    expect(url.replace).toHaveBeenCalled();
    expect(url.replace.mock.calls.at(-1)![0]).toBe('/properties?type=places');
  });

  it('can only be read by somebody who may not make a job', async () => {
    granted.keys = new Set(['properties:read']);
    mount();
    await screen.findByRole('table', { name: 'Stores, offices and other addresses' });
    expect(screen.queryByRole('button', { name: 'Add address' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
  });
});

describe('adding one', () => {
  const open = async () => {
    mount();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Add address' }))[0]!);
  };

  it('fills the name, the type and the address from the suggestion picked, and saves them in one request', async () => {
    sent.suggested = [{ name: 'The Home Depot', kind: 'STORE', street1: '100 Sample Blvd', city: 'Katy', state: 'TX', postalCode: '77449' }];
    await open();
    type('Find an address', 'home depot');
    fireEvent.click(await screen.findByRole('button', { name: /100 Sample Blvd/ }));

    expect(value('Name')).toBe('The Home Depot');
    expect(chosen()).toBe('Store');
    expect(value('Property street 1')).toBe('100 Sample Blvd');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      path: '/api/v1/admin/clients',
      method: 'POST',
      body: { placeName: 'The Home Depot', placeKind: 'STORE', address: { street1: '100 Sample Blvd', postalCode: '77449' } },
    });
    expect(writes()[0]!.body!.requestKey).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('tells the type from a name typed by hand, until somebody chooses one', async () => {
    await open();
    expect(chosen()).toBe('Other');
    type('Name', 'Sample office');
    expect(chosen()).toBe('Office');
    type('Name', 'Sample Hardware');
    expect(chosen()).toBe('Store');
    expect(screen.getByText(/^Detected/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    type('Name', 'Sample Hardware Two');
    expect(chosen()).toBe('Other');
    expect(screen.queryByText(/^Detected/)).toBeNull();
  });

  it('opens the address already here instead of making it twice', async () => {
    sent.own = [place({ id: 'place-7', name: 'Sample Supply Co', addressLine1: '7 Sample Rd' })];
    await open();
    type('Find an address', 'sample supply');
    fireEvent.click(await screen.findByRole('button', { name: /7 Sample Rd/ }));
    expect(url.push).toHaveBeenCalledWith('/properties/place-7');
    expect(writes()).toEqual([]);
  });

  it('says what is missing, and what the server refused, keeping what was typed', async () => {
    await open();
    type('Name', 'Sample Hardware');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(writes()).toEqual([]);

    type('Property street 1', '1 Sample Rd');
    type('Property city', 'Katy');
    type('Property state', 'TX');
    type('Property ZIP code', '77449');
    sent.refuse = 'That address is already here: Sample Hardware.';
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That address is already here: Sample Hardware.')).toBeTruthy();
    expect(value('Name')).toBe('Sample Hardware');
  });
});

describe('editing one', () => {
  it('sends its name and type, and nothing of its address', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit The Home Depot' }));
    type('Name', 'Home Depot, Katy');
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(writes()).toEqual([{ path: '/api/v1/admin/properties/place-1/place', method: 'PATCH', body: { name: 'Home Depot, Katy', placeKind: 'OTHER' } }]);
  });
});
