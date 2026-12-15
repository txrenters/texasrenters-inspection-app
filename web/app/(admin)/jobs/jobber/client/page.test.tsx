import type { JobberClientDetails } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One Jobber client as a page of this app, laid out as Jobber's own client
 * page (the office, 2026-12-04: "when property is click, it will go to
 * property page ... create that one"). Read-only: one GET to this app and
 * nothing else. Everything invented.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const state = vi.hoisted(() => ({ id: 'client/7==' as string | null }));
const server = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string }>,
  client: null as unknown,
  refuse: null as string | null,
  /** One visit as Jobber has it, for the Visit details window. Invented. */
  details: null as unknown,
}));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => (key === 'id' ? state.id : null) }),
  useRouter: () => router,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string } = {}) => {
    server.calls.push({ path, method: init.method ?? 'GET' });
    if (server.refuse) throw new Error(server.refuse);
    if (path.endsWith('/details')) return server.details;
    return server.client;
  },
}));

const { default: JobberClientPage } = await import('./page');

const client = (over: Partial<JobberClientDetails> = {}): JobberClientDetails => ({
  jobberClientId: 'client/7==',
  name: '12 Sample St',
  companyName: null,
  archived: false,
  phones: [],
  emails: [{ address: 'office@example.test', description: null, primary: true }],
  billingAddress: null,
  url: 'https://secure.getjobber.com/clients/7',
  notes: [
    {
      message: 'Nobody came to the door',
      createdAt: '2026-09-25T21:59:00.000Z',
      author: 'Ben Sample',
      files: [{ name: 'drive.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/drive.jpg', createdAt: null }],
    },
  ],
  notesTotal: 1,
  noteFiles: [],
  properties: [
    { jobberPropertyId: 'property-1', address: '12 Sample St, Testville, TX 00000', buildingId: 'building-1' },
    { jobberPropertyId: 'property-2', address: '14 Sample St', buildingId: null },
    // A second linked one: a client that is one property here goes to that property's page instead.
    { jobberPropertyId: 'property-3', address: '16 Sample St', buildingId: 'building-3' },
  ],
  work: [
    { kind: 'JOB', jobberId: 'job/2==', number: '20992', title: 'Zone 2 - Move in inspection', status: null, standing: 'TODAY', date: '2026-12-04' },
    { kind: 'QUOTE', jobberId: 'quote-1', number: '301', title: 'New fence', status: 'awaiting_response', standing: null, date: '2026-11-01' },
    { kind: 'JOB', jobberId: 'job/3==', number: '20357', title: 'Tenant Benefit Package', status: null, standing: 'UNSCHEDULED', date: null },
  ],
  visits: [
    { jobberVisitId: 'v-1', title: '12 Sample St - Zone 2 - Move in inspection', instructions: 'Indicate in the notes', jobberJobId: 'job/2==', jobNumber: '20992', date: '2026-12-04', startAt: null, completed: false, team: ['Ada Lane'] },
    { jobberVisitId: 'v-2', title: 'Check for tenants', instructions: null, jobberJobId: null, jobNumber: null, date: null, startAt: null, completed: true, team: [] },
  ],
  invoices: [
    { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'AWAITING_PAYMENT', issuedOn: '2026-10-17', dueOn: '2020-01-15', total: 75, balance: 75, jobNumber: null },
    { id: 'invoice-0', number: '7447', subject: 'For Services Rendered', status: 'PAID', issuedOn: '2026-03-27', dueOn: '2026-04-26', total: 64.5, balance: 0, jobNumber: null },
  ],
  payments: [{ invoiceId: 'invoice-0', invoiceNumber: '7447', paidOn: '2026-03-31', amount: 64.5 }],
  lifetimeValue: 208.98,
  balance: 114.99,
  readAt: '2026-12-04T18:00:00.000Z',
  ...over,
});

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <JobberClientPage />
    </QueryClientProvider>,
  );

beforeEach(() => {
  state.id = 'client/7==';
  server.calls = [];
  server.client = client();
  server.refuse = null;
  router.replace.mockClear();
  server.details = {
    jobberVisitId: 'v-1',
    title: '12 Sample St - Zone 2 - Move in inspection',
    completed: false,
    startAt: null,
    date: '2026-12-04',
    addressLines: ['12 Sample St', 'Testville, Texas 00000'],
    instructions: 'Indicate in the notes which services were completed',
    job: { id: 'job/2==', number: '20992', title: 'Zone 2 - Move in inspection', url: 'https://secure.getjobber.com/work_orders/2' },
    team: ['Ada Lane'],
    client: { name: '12 Sample St', phones: ['(555) 010-0000'], emails: [], url: null },
    notes: [],
    notesTotal: 0,
    noteFiles: [],
    noteFilesTotal: 0,
    checklistsToDo: 1,
    lineItems: [{ name: 'Example Labor', description: null, quantity: 1, totalPrice: null }],
    readAt: '2026-12-04T18:00:00.000Z',
  };
});

describe("one Jobber client's page", () => {
  it("is laid out as Jobber's: the name and standing, its contacts, and its sections, from one request that writes nothing", async () => {
    mount();
    expect(await screen.findByRole('heading', { name: '12 Sample St' })).toBeTruthy();
    expect(screen.getByText('Active')).toBeTruthy();
    expect(within(screen.getByLabelText('Client details')).getByRole('link', { name: 'office@example.test' }).getAttribute('href')).toBe('mailto:office@example.test');
    for (const section of ['Properties', 'Work overview', 'Billing', 'Client schedule', 'Overview', 'Notes'])
      expect(screen.getByText(section)).toBeTruthy();
    expect(screen.getByText('$208.98')).toBeTruthy();
    expect(screen.getAllByText('$114.99')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Open in Jobber' }).getAttribute('href')).toBe('https://secure.getjobber.com/clients/7');
    expect(screen.getByRole('note').textContent).toContain('changes nothing in Jobber');
    expect(server.calls).toEqual([{ path: `${JOBBER}/clients/details?id=client%2F7%3D%3D`, method: 'GET' }]);
  });

  it('opens a linked property on its own page here, and names one that is not linked without a link', async () => {
    mount();
    const properties = await screen.findByRole('list', { name: 'Properties' });
    expect(within(properties).getByRole('link', { name: '12 Sample St, Testville, TX 00000' }).getAttribute('href')).toBe('/properties/building-1');
    expect(within(properties).queryByRole('link', { name: '14 Sample St' })).toBeNull();
    expect(within(properties).getByText('14 Sample St')).toBeTruthy();
  });

  it("opens a job's page from the work and from the schedule, and narrows the work to one kind", async () => {
    mount();
    await screen.findByRole('heading', { name: '12 Sample St' });
    const jobs = screen.getAllByRole('link', { name: 'Job #20992' });
    expect(jobs.map((link) => link.getAttribute('href'))).toEqual(['/jobs/jobber?id=job%2F2%3D%3D', '/jobs/jobber?id=job%2F2%3D%3D']);
    expect(screen.getByText('Today')).toBeTruthy();
    // Once as the job's standing, once as the visit with no day on the schedule.
    expect(screen.getAllByText('Unscheduled')).toHaveLength(2);
    expect(screen.getByText('Quote #301')).toBeTruthy();
    expect(screen.getByText('Awaiting response')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Quotes' }));
    expect(screen.getByText('Quote #301')).toBeTruthy();
    expect(screen.queryByText('Tenant Benefit Package')).toBeNull();
    // Narrowing is on the page: the server is not asked again.
    expect(server.calls).toHaveLength(1);
  });

  it("shows the billing as Jobber's: each invoice with where it stands, each payment against its invoice, and the balance", async () => {
    mount();
    const invoice = await screen.findByRole('link', { name: 'Invoice #8560' });
    expect(invoice.getAttribute('href')).toBe('/invoices/invoice-1');
    expect(invoice.closest('tr')!.textContent).toContain('Past due');
    const paid = screen.getAllByRole('link', { name: 'Invoice #7447' });
    expect(paid[0]!.closest('tr')!.textContent).toContain('Paid');
    // The payment row: applied to its invoice, and taken off.
    expect(paid[1]!.closest('tr')!.textContent).toContain('Payment');
    expect(paid[1]!.closest('tr')!.textContent).toContain('-$64.50');
  });

  it("shows the schedule's visits with their day's link, and the notes with who wrote them and their pictures", async () => {
    mount();
    await screen.findByRole('heading', { name: '12 Sample St' });
    expect(screen.getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/schedule')).map((link) => link.getAttribute('href'))).toEqual([
      '/schedule?view=day&date=2026-12-04',
    ]);
    expect(screen.getByText('Check for tenants').closest('tr')!.textContent).toContain('Completed');
    const notes = screen.getByRole('list', { name: 'Notes' });
    expect(within(notes).getByText('Ben Sample')).toBeTruthy();
    expect(within(notes).getByRole('img', { name: 'drive.jpg' }).closest('a')!.getAttribute('href')).toBe('https://files.example.test/drive.jpg');
  });

  it("opens Jobber's Visit details window from a row of the schedule, with one read of that visit, and changes nothing", async () => {
    mount();
    await screen.findByRole('heading', { name: '12 Sample St' });
    // Opening the page read the client and no visit.
    expect(server.calls).toHaveLength(1);

    fireEvent.click(screen.getByText('Indicate in the notes').closest('tr')!);
    const window = await screen.findByRole('dialog', { name: 'Visit details' });
    expect(await within(window).findByText('Indicate in the notes which services were completed')).toBeTruthy();
    expect(within(window).getByText('12 Sample St - Zone 2 - Move in inspection', { selector: 'p.text-heading' })).toBeTruthy();
    expect(within(window).getByText('Testville, Texas 00000')).toBeTruthy();
    expect(within(window).getByText('Ada Lane')).toBeTruthy();
    expect(within(window).getByText('Example Labor')).toBeTruthy();
    for (const tab of ['Info', 'Client', /Notes/, /Checklists/]) expect(within(window).getByRole('tab', { name: tab })).toBeTruthy();

    expect(server.calls.slice(1)).toEqual([{ path: `${JOBBER}/day/visits/v-1/details`, method: 'GET' }]);
    // Read-only on this page: Mark Complete says where to do it, and sends nothing.
    fireEvent.click(within(window).getByRole('button', { name: 'Mark Complete' }));
    expect(within(window).getByRole('status').textContent).toContain('Do it in Jobber for now');
    expect(server.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(server.calls).toHaveLength(2);
  });

  it("opens a visit from the keyboard by its title, and a row's own links do not open the window", async () => {
    mount();
    await screen.findByRole('heading', { name: '12 Sample St' });
    fireEvent.click(screen.getAllByRole('link').find((link) => link.getAttribute('href') === '/schedule?view=day&date=2026-12-04')!);
    fireEvent.click(within(screen.getByText('Indicate in the notes').closest('tr')!).getByRole('link', { name: 'Job #20992' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.calls).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Check for tenants' }));
    expect(await screen.findByRole('dialog', { name: 'Visit details' })).toBeTruthy();
    expect(server.calls[1]).toEqual({ path: `${JOBBER}/day/visits/v-2/details`, method: 'GET' });
  });

  it('says what is not here, in words, for a client with nothing yet', async () => {
    server.client = client({ properties: [], work: [], visits: [], invoices: [], payments: [], notes: [], notesTotal: 0, noteFiles: null, lifetimeValue: 0, balance: 0 });
    mount();
    await screen.findByRole('heading', { name: '12 Sample St' });
    expect(screen.getByText(/No property of this client is here yet/)).toBeTruthy();
    expect(screen.getByText('Nothing of this kind is here for this client.')).toBeTruthy();
    expect(screen.getByText('No invoice for this client here yet.')).toBeTruthy();
    expect(screen.getByText('No visit for this client is here yet.')).toBeTruthy();
    expect(screen.getByText('No notes on this client.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('could not be read from Jobber');
  });

  /** The office, 2026-12-16: "why there are two propert detail? ... can we integrate together?" */
  it("goes to the property's own page, on its Jobs & billing tab, for a client linked to one property here", async () => {
    server.client = {
      ...(server.client as JobberClientDetails),
      properties: [
        { jobberPropertyId: 'property-1', address: '12 Sample St, Testville, TX 00000', buildingId: 'building-1' },
        { jobberPropertyId: 'property-2', address: '14 Sample St', buildingId: null },
      ],
    };
    mount();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/properties/building-1?tab=jobs'));
    // The client's own page is not drawn on the way.
    expect(screen.queryByRole('heading', { name: '12 Sample St' })).toBeNull();
  });

  it('stays on the client page for a client linked to no property, or to several', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: '12 Sample St' })).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('says so when no client is named, and asks the server nothing', () => {
    state.id = null;
    mount();
    expect(screen.getByText(/No client was named/)).toBeTruthy();
    expect(server.calls).toEqual([]);
  });

  it("shows the server's refusal", async () => {
    server.refuse = 'That client is not one the sync has from Jobber.';
    mount();
    expect(await screen.findByText('That client is not one the sync has from Jobber.')).toBeTruthy();
  });
});
