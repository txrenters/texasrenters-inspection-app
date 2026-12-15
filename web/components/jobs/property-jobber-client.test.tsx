import type { JobberClientDetails, JobberPropertyClient } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A property's Jobber client on the property's own page (the office,
 * 2026-12-16: "can we integrate together? because we are removing jobber as
 * we speak"). Read-only: one GET for which client is linked, one for the
 * client, and nothing else. Everything invented.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const server = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string }>,
  linked: [] as unknown[],
  clients: {} as Record<string, unknown>,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string } = {}) => {
    server.calls.push({ path, method: init.method ?? 'GET' });
    if (path.includes('/clients/for-property/')) return server.linked;
    return server.clients[new URLSearchParams(path.split('?')[1]).get('id') ?? ''];
  },
}));

const { PropertyJobberClient } = await import('./property-jobber-client');

const client = (jobberClientId: string, name: string): JobberClientDetails => ({
  jobberClientId,
  name,
  companyName: null,
  archived: false,
  phones: [{ number: '(555) 010-0000', description: null, primary: true }],
  emails: [],
  billingAddress: null,
  url: 'https://secure.getjobber.com/clients/7',
  notes: [],
  notesTotal: 0,
  noteFiles: [],
  properties: [{ jobberPropertyId: 'property-1', address: '12 Sample St', buildingId: 'building-1' }],
  work: [],
  visits: [],
  invoices: [],
  payments: [],
  lifetimeValue: 0,
  balance: 0,
  readAt: '2026-12-16T18:00:00.000Z',
});

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PropertyJobberClient propertyId="building-1" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  server.calls = [];
  server.linked = [{ jobberClientId: 'client-1', name: '12 Sample St' }] satisfies JobberPropertyClient[];
  server.clients = { 'client-1': client('client-1', 'Sample Client'), 'client-2': client('client-2', 'Sample Landlord') };
});

describe("a property's Jobber client, on the property's page", () => {
  it("shows the linked client's page under the property, with no second page heading, from two reads that write nothing", async () => {
    mount();
    expect(await screen.findByText('Client in Jobber')).toBeTruthy();
    expect(screen.getByText('Sample Client')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Sample Client' })).toBeNull();
    for (const section of ['Work overview', 'Billing', 'Client schedule']) expect(screen.getByText(section)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open in Jobber' }).getAttribute('href')).toBe('https://secure.getjobber.com/clients/7');
    expect(server.calls).toEqual([
      { path: `${JOBBER}/clients/for-property/building-1`, method: 'GET' },
      { path: `${JOBBER}/clients/details?id=client-1`, method: 'GET' },
    ]);
  });

  it('says so, and reads no client, for a property nobody has linked', async () => {
    server.linked = [];
    mount();
    expect((await screen.findByRole('note')).textContent).toContain('No Jobber client is linked to this property');
    expect(server.calls).toHaveLength(1);
  });

  it('offers each client of a property linked to more than one, and reads the other only when it is chosen', async () => {
    server.linked = [
      { jobberClientId: 'client-1', name: '12 Sample St' },
      { jobberClientId: 'client-2', name: 'Sample Landlord' },
    ];
    mount();
    await screen.findByText('Client in Jobber');
    expect(server.calls).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Sample Landlord' }));
    await waitFor(() => expect(server.calls.at(-1)).toEqual({ path: `${JOBBER}/clients/details?id=client-2`, method: 'GET' }));
    expect(server.calls).toHaveLength(3);
  });
});
