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
  calls: [] as Array<{ path: string; method: string }>,
  job: null as unknown,
  list: null as unknown,
  refuse: null as string | null,
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => ({ get: (key: string) => (key === 'id' ? state.id : null) }) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string } = {}) => {
    server.calls.push({ path, method: init.method ?? 'GET' });
    if (server.refuse) throw new Error(server.refuse);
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
    expect(screen.getByRole('note').textContent).toContain('changes nothing in Jobber');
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
