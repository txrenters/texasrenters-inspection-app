import type { JobberJobDetails, JobberJobList } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Jobber's jobs as pages of this app (2026-12-02): the list, and one job laid
 * out as Jobber's own job page. Read-only -- each is one GET to this app and
 * nothing else. Everything invented.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const state = vi.hoisted(() => ({ id: 'Z2lkOi8vSm9iYmVyL0pvYi8x/w==' as string | null }));
const server = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body?: unknown }>,
  job: null as unknown,
  list: null as unknown,
  refuse: null as string | null,
  /** This app's own time and expenses for the job (2026-12-10): asked of this app, never of Jobber. */
  costs: null as unknown,
  costCalls: [] as Array<{ path: string; method: string; body?: unknown }>,
}));
const permissions = vi.hoisted(() => ({ granted: new Set<string>(['inspections:read']) }));
vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: (name: string) => permissions.granted.has(name) }),
  useAuth: () => ({ profile: { id: 'me' } }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useSearchParams: () => ({ get: (key: string) => (key === 'id' ? state.id : null) }) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    if (path.startsWith('/api/v1/admin/job-costs')) {
      server.costCalls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
      return init.method ? { id: 'saved-1' } : server.costs;
    }
    // The notes written on the page in this app (2026-12-28): this app's own, never Jobber's. Theirs to test is job-page-notes.test.tsx.
    if (path.startsWith('/api/v1/admin/job-page-notes')) return { jobberJobId: 'job-1', notes: [] };
    server.calls.push({ path, method: init.method ?? 'GET', ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    if (server.refuse) throw new Error(server.refuse);
    if (path.includes('/jobs/visits')) return { jobberJobId: 'job-1', jobberVisitIds: ['v-9', 'v-10'], sentToJobber: true };
    return path.includes('/jobs/details') ? server.job : server.list;
  },
}));

const { default: JobberJobPage } = await import('./page');
const { default: JobsPage } = await import('../page');

const job = (over: Partial<JobberJobDetails> = {}): JobberJobDetails => ({
  jobberJobId: 'job-1',
  number: '21089',
  title: 'Zone 1 - Move in Inspection',
  jobType: 'ONE_OFF',
  jobStatus: 'active',
  standing: 'LATE',
  startDate: '2026-11-28',
  endDate: '2026-11-28',
  completedAt: null,
  total: 114.99,
  instructions: null,
  client: 'Sample Client',
  addressLines: ['12 Sample St', 'Testville, TX 00000'],
  url: 'https://secure.getjobber.com/jobs/1',
  lineItems: [{ name: 'Move In Inspection', description: 'The whole home', quantity: 1, unitPrice: 75, totalPrice: 75 }],
  visits: [
    { jobberVisitId: 'v-1', title: 'First visit', date: '2026-11-28', startAt: null, completed: false, team: ['Ada Lane'] },
    { jobberVisitId: 'v-2', title: 'No day', date: null, startAt: null, completed: true, team: [] },
  ],
  notes: [{ message: 'Key under the mat', createdAt: '2026-11-27T15:00:00.000Z' }],
  notesTotal: 3,
  readAt: '2026-12-02T18:00:00.000Z',
  ...over,
});

const mount = (page: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>);

beforeEach(() => {
  state.id = 'Z2lkOi8vSm9iYmVyL0pvYi8x/w==';
  server.calls = [];
  server.job = job();
  server.refuse = null;
  server.costCalls = [];
  server.costs = { jobberJobId: 'job-1', timeEntries: [], expenses: [], laborCostCents: 0, expenseCents: 0, people: [{ id: 'p-ada', name: 'Ada Lane' }] };
  permissions.granted = new Set(['inspections:read']);
  server.list = {
    items: [
      {
        jobberJobId: 'Z2lkOi8vSm9iYmVyL0pvYi8x/w==',
        number: '21089',
        title: 'Zone 1 - Move in Inspection',
        client: 'Sample Client',
        address: '12 Sample St',
        standing: 'LATE',
        visits: 2,
        visitsCompleted: 1,
        firstDate: '2026-11-20',
        lastDate: '2026-11-28',
        team: ['Ada Lane', 'Ben Sample'],
      },
    ],
    page: 1,
    pageSize: 50,
    total: 61,
  } satisfies JobberJobList;
});

describe("one Jobber job's page", () => {
  it("is laid out as Jobber's: the title and standing, the property, the job's facts, and its sections", async () => {
    mount(<JobberJobPage />);
    expect(await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' })).toBeTruthy();
    expect(screen.getByText('Late')).toBeTruthy();
    expect(screen.getByText('Property Address')).toBeTruthy();
    expect(screen.getByText('Testville, TX 00000')).toBeTruthy();

    const facts = screen.getByLabelText('Job details');
    expect(within(facts).getByText('21089')).toBeTruthy();
    expect(within(facts).getByText('One-off job')).toBeTruthy();
    expect(facts.textContent).toContain('Started on');
    expect(facts.textContent).toContain('Ends on');

    for (const section of ['Product / Service', 'Labor', 'Expenses', 'Scheduled visits', 'Total price', 'Notes'])
      expect(screen.getByText(section)).toBeTruthy();
    expect(screen.getByText('Move In Inspection')).toBeTruthy();
    expect(screen.getByText('$114.99')).toBeTruthy();
    expect(screen.getByText('Key under the mat')).toBeTruthy();
    expect(screen.getByText(/1 of 3 notes shown/)).toBeTruthy();
  });

  it('reads the job with one request, its id sent whole as a query value, and writes nothing', async () => {
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    expect(server.calls).toEqual([{ path: `${JOBBER}/jobs/details?id=Z2lkOi8vSm9iYmVyL0pvYi8x%2Fw%3D%3D`, method: 'GET' }]);
  });

  it('links a visit to its day on the Schedule, and the job to Jobber', async () => {
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    const days = screen.getAllByRole('link').filter((link) => link.getAttribute('href')?.startsWith('/schedule'));
    expect(days.map((link) => link.getAttribute('href'))).toEqual(['/schedule?view=day&date=2026-11-28']);
    expect(screen.getByText('No day yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open in Jobber' }).getAttribute('href')).toBe('https://secure.getjobber.com/jobs/1');
    expect(screen.getByRole('note').textContent).toContain('only a visit added here is sent to Jobber');
  });

  it('says what could not be read, instead of showing it as none', async () => {
    server.job = job({ lineItems: null, visits: null, notes: [], notesTotal: 0, total: null });
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    const said = screen.getAllByRole('status').map((element) => element.textContent);
    expect(said.some((text) => text?.includes('line items could not be read'))).toBe(true);
    expect(said.some((text) => text?.includes('visits could not be read'))).toBe(true);
    expect(screen.getByText('No notes on this job.')).toBeTruthy();
  });

  /** The office, 2026-12-04: "make sure the notes are there, like complete copy, and full job details the same as jobber". */
  it("has the rest of Jobber's page: who wrote each note and its pictures, the time tracked, the expenses, the costs and the invoices", async () => {
    server.job = job({
      clientId: 'client/7==',
      notes: [
        {
          message: 'Key under the mat',
          createdAt: '2026-11-27T15:00:00.000Z',
          author: 'Ada Lane',
          files: [
            { name: 'door.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/door.jpg', createdAt: null },
            { name: 'meter.mp4', contentType: 'video/mp4', url: 'https://files.example.test/meter.mp4', createdAt: null },
          ],
        },
      ],
      notesTotal: 1,
      noteFiles: [],
      labor: [
        { person: 'Ada Lane', date: '2026-11-28', startAt: '2026-11-28T15:00:00.000Z', endAt: '2026-11-28T15:14:00.000Z', seconds: 840, note: null },
        { person: 'Ada Lane', date: '2026-12-02', startAt: '2026-12-02T15:44:00.000Z', endAt: null, seconds: null, note: null },
      ],
      expenses: [{ title: 'Lockbox', description: null, date: '2026-11-28', total: 20 }],
      costing: { revenue: 75, cost: 20, profit: 55, profitPercent: 73.33 },
      invoices: [
        { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'AWAITING_PAYMENT', issuedOn: '2026-10-17', dueOn: '2020-01-15', total: 75, balance: 75, jobNumber: '21089' },
      ],
    });
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });

    // The client's name opens the client's page here.
    expect(screen.getByRole('link', { name: 'Sample Client' }).getAttribute('href')).toBe('/jobs/jobber/client?id=client%2F7%3D%3D');

    const notes = screen.getByRole('list', { name: 'Notes' });
    expect(within(notes).getByText('Ada Lane')).toBeTruthy();
    // A picture opens Jobber's own file in a new tab; a video is not fetched until it is played.
    const picture = within(notes).getByRole('img', { name: 'door.jpg' });
    expect(picture.getAttribute('loading')).toBe('lazy');
    expect(picture.closest('a')!.getAttribute('href')).toBe('https://files.example.test/door.jpg');
    expect(within(notes).getByLabelText('meter.mp4').getAttribute('preload')).toBe('none');

    expect(screen.getByText('0h 14m')).toBeTruthy();
    expect(screen.getByText('On the clock')).toBeTruthy();
    expect(screen.getByText('Lockbox')).toBeTruthy();

    expect(screen.getByText('Total cost to date')).toBeTruthy();
    const costs = screen.getByLabelText('Costs');
    expect(costs.textContent).toContain('Revenue$75.00');
    expect(costs.textContent).toContain('Profit73% · $55.00');

    // The invoice is this app's own, and opens its page here.
    const invoice = screen.getByRole('link', { name: 'Invoice #8560' });
    expect(invoice.getAttribute('href')).toBe('/invoices/invoice-1');
    expect(invoice.closest('tr')!.textContent).toContain('Past due');
    // Still one request, and nothing written.
    expect(server.calls).toHaveLength(1);
  });

  it('says which of those could not be read from Jobber, instead of an empty box that reads as none', async () => {
    server.job = job({ labor: null, expenses: null, costing: null, noteFiles: null, invoices: [] });
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    const said = screen.getAllByRole('status').map((element) => element.textContent ?? '');
    expect(said.some((text) => text.includes('time tracked to this job could not be read'))).toBe(true);
    expect(said.some((text) => text.includes('expenses for this job could not be read'))).toBe(true);
    expect(said.some((text) => text.includes('pictures and files on these notes could not be read'))).toBe(true);
    expect(screen.getByText('Total price')).toBeTruthy();
    expect(screen.getByText('No invoice for this job here yet.')).toBeTruthy();
  });

  it('says so when no job is named, and asks the server nothing', () => {
    state.id = null;
    mount(<JobberJobPage />);
    expect(screen.getByText(/No job was named/)).toBeTruthy();
    expect(server.calls).toEqual([]);
  });

  it("shows the server's refusal", async () => {
    server.refuse = 'That job is not one the sync has from Jobber.';
    mount(<JobberJobPage />);
    expect(await screen.findByText('That job is not one the sync has from Jobber.')).toBeTruthy();
  });
});

describe('the list of jobs', () => {
  it('lists each job with where it stands, and opens its page', async () => {
    mount(<JobsPage />);
    const link = await screen.findByRole('link', { name: '#21089' });
    expect(link.getAttribute('href')).toBe('/jobs/jobber?id=Z2lkOi8vSm9iYmVyL0pvYi8x%2Fw%3D%3D');
    const row = link.closest('tr')!;
    expect(row.textContent).toContain('Zone 1 - Move in Inspection');
    expect(row.textContent).toContain('Sample Client');
    expect(row.textContent).toContain('Late');
    expect(row.textContent).toContain('1 of 2 done');
    expect(row.textContent).toContain('Ada Lane, Ben Sample');
    expect(screen.getByRole('status').textContent).toBe('61 jobs · page 1 of 2');
    expect(server.calls.every((call) => call.method === 'GET' && call.path.startsWith(`${JOBBER}/jobs?`))).toBe(true);
  });

  it('searches once typing stops, from the first page, and pages with one request each', async () => {
    mount(<JobsPage />);
    await screen.findByRole('link', { name: '#21089' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(server.calls.at(-1)!.path).toBe(`${JOBBER}/jobs?page=2`));

    const before = server.calls.length;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search jobs' }), { target: { value: 'sam' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search jobs' }), { target: { value: 'sample' } });
    await waitFor(() => expect(server.calls.at(-1)!.path).toBe(`${JOBBER}/jobs?search=sample&page=1`));
    // One request for the two keystrokes.
    expect(server.calls.length).toBe(before + 1);
  });

  it('says there is nothing, by name, for a search that matches nothing', async () => {
    server.list = { items: [], page: 1, pageSize: 50, total: 0 };
    mount(<JobsPage />);
    expect(await screen.findByText('No jobs')).toBeTruthy();
  });
});

/**
 * Time and expenses added on the job's page in this app (the office,
 * 2026-12-10, with Jobber's "Add Time Entry" and "Add Expense": "the other two
 * here on app in our database"). Asked of this app only: nothing to Jobber.
 */
describe("a job's time and expenses added in this app", () => {
  const withCosts = () => {
    server.job = job({ costing: { revenue: 200, cost: 50, profit: 150, profitPercent: 75 }, labor: [], expenses: [] });
    server.costs = {
      jobberJobId: 'job-1',
      timeEntries: [
        {
          id: 't-1',
          person: { id: 'p-ada', name: 'Ada Lane' },
          date: '2026-12-10',
          startTime: '09:00',
          endTime: '11:30',
          minutes: 150,
          costPerHourCents: 2000,
          totalCostCents: 5000,
          jobberVisitId: 'v-1',
          note: 'Replaced the filter',
          createdAt: '2026-12-10T18:00:00.000Z',
        },
      ],
      expenses: [
        {
          id: 'e-1',
          date: '2026-12-10',
          itemName: 'Furnace filter',
          description: null,
          totalCents: 2500,
          accountingCode: 'MAT-01',
          reimburseTo: { id: 'p-ada', name: 'Ada Lane' },
          receipt: { fileName: 'receipt.jpg', contentType: 'image/jpeg', sizeBytes: 10 },
          createdAt: '2026-12-10T18:00:00.000Z',
        },
      ],
      laborCostCents: 5000,
      expenseCents: 2500,
      people: [{ id: 'p-ada', name: 'Ada Lane' }],
    };
  };

  it('shows them beside Jobber’s, tagged as this app’s, and adds them to the cost, said apart', async () => {
    withCosts();
    mount(<JobberJobPage />);
    await screen.findByText('Replaced the filter');
    expect(screen.getAllByText('Added in this app')).toHaveLength(2);
    expect(screen.getByText('Furnace filter')).toBeTruthy();
    expect(screen.getByText('For First visit')).toBeTruthy();
    const costs = screen.getByLabelText('Costs');
    // Jobber's $50 and this app's $75.
    expect(costs.textContent).toContain('Cost$125.00');
    expect(costs.textContent).toContain('· in Jobber$50.00');
    expect(costs.textContent).toContain('· added in this app$75.00');
    expect(costs.textContent).toContain('Profit$75.00');
    // No "nothing tracked" over entries that are there.
    expect(screen.queryByText('No time tracked to this job.')).toBeNull();
    // Jobber is asked once, for the page; this app once, for its own.
    expect(server.calls).toHaveLength(1);
    expect(server.costCalls).toEqual([{ path: '/api/v1/admin/job-costs?jobberJobId=job-1', method: 'GET', body: undefined }]);
  });

  it('offers no Add, edit or delete to someone who may not manage inspections', async () => {
    withCosts();
    mount(<JobberJobPage />);
    await screen.findByText('Replaced the filter');
    expect(screen.queryByRole('button', { name: 'Add Time Entry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('adds a time entry, its hours from the start and end, to this app only', async () => {
    permissions.granted = new Set(['inspections:read', 'inspections:manage']);
    mount(<JobberJobPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Time Entry' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Employee cost per hour ($)'), { target: { value: '30' } });
    fireEvent.change(within(dialog).getByLabelText('Start time'), { target: { value: '08:00' } });
    fireEvent.change(within(dialog).getByLabelText('End time'), { target: { value: '09:30' } });
    expect((within(dialog).getByLabelText('Hours') as HTMLInputElement).value).toBe('1');
    expect((within(dialog).getByLabelText('Minutes') as HTMLInputElement).value).toBe('30');
    expect(dialog.textContent).toContain('Total cost: $45.00');

    // No employee yet: said, and nothing sent.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Choose the employee.');
    expect(server.costCalls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('adds an expense to this app only, and says what is missing first', async () => {
    permissions.granted = new Set(['inspections:read', 'inspections:manage']);
    mount(<JobberJobPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Expense' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save Expense' }));
    expect(within(sheet).getByRole('alert').textContent).toBe('Give the item name.');

    fireEvent.change(within(sheet).getByLabelText('Item name'), { target: { value: 'Furnace filter' } });
    fireEvent.change(within(sheet).getByLabelText('Total ($)'), { target: { value: '$45.99' } });
    fireEvent.change(within(sheet).getByLabelText('Accounting code'), { target: { value: 'MAT-01' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save Expense' }));
    await waitFor(() => expect(server.costCalls.some((call) => call.method === 'POST')).toBe(true));
    const sent = server.costCalls.find((call) => call.method === 'POST')!;
    expect(sent.path).toBe('/api/v1/admin/job-costs/expenses?jobberJobId=job-1');
    expect(sent.body).toMatchObject({ itemName: 'Furnace filter', totalCents: 4599, accountingCode: 'MAT-01', reimburseToId: null });
    // Nothing went to Jobber.
    expect(server.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

/**
 * Visits added to the job from its page (the office, 2026-12-10, with
 * Jobber's "+ Add Single Visit / Add Multiple Visits"): sent to Jobber.
 */
describe('adding visits to the job', () => {
  const openMenu = async () => {
    permissions.granted = new Set(['inspections:read', 'inspections:manage']);
    mount(<JobberJobPage />);
    const plus = await screen.findByRole('button', { name: 'Add visits' });
    fireEvent.pointerDown(plus, { button: 0, pointerId: 1, pointerType: 'mouse' });
  };

  it('is not offered to someone who may not manage inspections', async () => {
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    expect(screen.queryByRole('button', { name: 'Add visits' })).toBeNull();
  });

  it('adds a single Anytime visit with the latest visit’s title, sent to Jobber once', async () => {
    await openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add Single Visit' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('First visit');
    fireEvent.change(within(dialog).getByLabelText('Start date'), { target: { value: '2026-12-14' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST')).toBe(true));
    const sent = server.calls.filter((call) => call.method === 'POST');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe(`${JOBBER}/jobs/visits?id=job-1`);
    expect(sent[0]!.body).toMatchObject({
      title: 'First visit',
      startDate: '2026-12-14',
      endDate: '2026-12-14',
      anytime: true,
      startTime: null,
      endTime: null,
      teamJobberUserIds: [],
      repeat: null,
    });
  });

  it('says how many visits a repeat makes, and refuses more than 52 before asking Jobber', async () => {
    await openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add Multiple Visits' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Start date'), { target: { value: '2026-12-14' } });
    fireEvent.change(within(dialog).getByLabelText('Until'), { target: { value: '2027-01-04' } });
    expect(within(dialog).getByText('This makes 4 visits.')).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Until'), { target: { value: '2028-01-04' } });
    expect(within(dialog).getByText(/more than 52 visits/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('At most 52 visits at once.');
    expect(server.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});

describe('invoicing a job from its page (2026-12-16; any stage and under the total, 2026-12-17)', () => {
  // The office on a Jobber job: "it came from jobber ... we need to be able to generate an invoice";
  // then "jobs and work orders should be able to generate an invoice" -- "any job, any stage" -- "under the total cost card".
  const carried = (finished: number) =>
    job({
      visits: [
        { jobberVisitId: 'v-1', title: 'First visit', date: '2026-11-28', startAt: null, completed: true, team: ['Ada Lane'], inspection: { id: 'inspection-1', status: 'COMPLETED' } },
        {
          jobberVisitId: 'v-2',
          title: 'Second visit',
          date: '2026-12-10',
          startAt: null,
          completed: finished > 1,
          team: [],
          inspection: { id: 'inspection-2', status: finished > 1 ? 'TECHNICIAN_SUBMITTED' : 'SCHEDULED' },
        },
        // No inspection here carries it: nothing to make an invoice for by the visit.
        { jobberVisitId: 'v-3', title: 'Not here', date: '2026-12-11', startAt: null, completed: true, team: [], inspection: null },
      ],
      invoices: [],
    });
  const invoiceLinks = () => screen.queryAllByRole('link', { name: /^Generate (another )?invoice/ });

  it('opens the invoice form for every visit an inspection here carries, done or still to do, under the total', async () => {
    permissions.granted = new Set(['inspections:read', 'invoices:manage']);
    server.job = carried(1);
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    const links = invoiceLinks();
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/invoices/new?inspection=inspection-1',
      '/invoices/new?inspection=inspection-2',
    ]);
    for (const link of links) expect(link.textContent).toMatch(/^Generate invoice · /);
    // At the side, under the total: not in Billing at the foot of the page.
    const total = screen.getByText(/^Total (cost to date|price)$/).closest('[data-slot="card"]')!;
    const generate = screen.getByRole('region', { name: 'Generate invoice' });
    expect(total.compareDocumentPosition(generate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(generate.closest('aside')).toBeTruthy();
  });

  it('says Generate another invoice once the job has one here', async () => {
    permissions.granted = new Set(['inspections:read', 'invoices:manage']);
    const one = carried(1);
    server.job = {
      ...one,
      visits: one.visits!.slice(0, 1),
      invoices: [
        { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'DRAFT', issuedOn: '2026-11-28', dueOn: '2026-12-28', total: 75, balance: 75, jobNumber: '21089' },
      ],
    };
    mount(<JobberJobPage />);
    expect((await screen.findByRole('link', { name: 'Generate another invoice' })).getAttribute('href')).toBe(
      '/invoices/new?inspection=inspection-1',
    );
  });

  it('invoices a job none of whose visits is here to its property, chosen on the form', async () => {
    permissions.granted = new Set(['inspections:read', 'invoices:manage']);
    const one = carried(1);
    server.job = { ...one, visits: one.visits!.slice(2) };
    mount(<JobberJobPage />);
    expect((await screen.findByRole('link', { name: 'Generate invoice' })).getAttribute('href')).toBe('/invoices/new');
    expect(screen.getByText(/made out to its property/)).toBeTruthy();
  });

  it('is not offered to someone who may not make invoices', async () => {
    server.job = carried(2);
    mount(<JobberJobPage />);
    await screen.findByRole('heading', { name: 'Zone 1 - Move in Inspection' });
    expect(invoiceLinks()).toHaveLength(0);
  });
});
