import { jobberJobStanding } from '@texasrenters/shared';

import { JOB_DAILY_CEILING, JobberJobService, UNREAD_REST_MS, toJobDetails } from '../src/integrations/jobber/jobber-job.service';

/**
 * Jobber's jobs as pages of this app (2026-12-02). Read-only: the list is this
 * app's own stored visits and never calls Jobber; a job's page reads Jobber
 * for a job this organization has a visit of, is kept five minutes, and is
 * held to a daily ceiling.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-02T18:00:00Z');

const JOB = {
  id: 'job-1',
  jobNumber: 21089,
  title: ' Zone 1 - Move in Inspection ',
  instructions: ' ',
  jobStatus: 'active',
  jobType: 'ONE_OFF',
  startAt: '2026-11-28T06:00:00Z',
  endAt: '2026-11-28T06:00:00Z',
  completedAt: null,
  total: 114.99,
  jobberWebUri: 'https://secure.getjobber.com/jobs/1',
  client: { id: 'client-1', name: 'Sample Client' },
  property: { address: { street1: '12 Sample St', street2: null, city: 'Testville', province: 'TX', postalCode: '00000' } },
  notes: { totalCount: 3, nodes: [{ id: 'note-1', message: ' Key under the mat ', createdAt: '2026-11-27T15:00:00Z' }, { id: 'note-2', message: ' ' }] },
};
const VISITS = [
  { id: 'v-2', title: 'Second', startAt: '2026-12-10T15:30:00Z', allDay: false, completedAt: null, assignedUsers: { nodes: [{ name: { full: 'Ada Lane' } }] } },
  { id: 'v-1', title: 'First', startAt: '2026-11-28T06:00:00Z', allDay: true, completedAt: null, assignedUsers: { nodes: [] } },
];
// One picture added with the note, one on its own a day later, and a link that is not HTTPS.
const FILES = {
  totalCount: 3,
  nodes: [
    { fileName: 'door.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/door.jpg', createdAt: '2026-11-27T15:00:40Z' },
    { fileName: 'meter.mp4', contentType: 'video/mp4', url: 'https://files.example.test/meter.mp4', createdAt: '2026-11-28T09:00:00Z' },
    { fileName: 'bad.jpg', contentType: 'image/jpeg', url: 'http://files.example.test/bad.jpg', createdAt: '2026-11-28T09:00:00Z' },
  ],
};
const LABOR = [
  { startAt: '2026-11-28T15:00:00Z', endAt: '2026-11-28T15:14:00Z', finalDuration: 840, note: ' ', user: { name: { full: 'Ada Lane' } } },
  { startAt: '2026-12-02T15:44:00Z', endAt: null, finalDuration: null, note: null, user: { name: { full: 'Ada Lane' } } },
];
const EXPENSES = [{ title: ' Lockbox ', description: null, date: '2026-11-28', total: 20 }];
const INVOICES = [
  {
    id: 'invoice-1',
    number: '8560',
    subject: 'For Services Rendered',
    status: 'AWAITING_PAYMENT',
    issuedOn: new Date('2026-10-17T00:00:00Z'),
    dueOn: new Date('2026-11-15T00:00:00Z'),
    totalCents: 7500,
    balanceCents: 7500,
    jobNumber: '21089',
  },
];
const LINES = [{ name: 'Move In Inspection', description: ' ', quantity: 1, unitPrice: 75, totalPrice: 75 }];

function setup({
  known = true,
  answers = {} as Record<string, unknown>,
  inspections = [] as Array<{ id: string; status: string; jobberVisitId: string }>,
} = {}) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(known ? [{ found: 1 }] : []),
    invoice: { findMany: jest.fn().mockResolvedValue(INVOICES) },
    inspection: { findMany: jest.fn().mockResolvedValue(inspections) },
  };
  const client = {
    request: jest.fn(async (...[, query]: [string, string, Record<string, unknown>?]) => {
      const name = /query (\w+)/.exec(query)![1]!;
      const answer = name in answers ? answers[name] : ({
        JobPage: { job: JOB },
        JobPageVisits: { job: { visits: { nodes: VISITS } } },
        JobPageLineItems: { job: { lineItems: { nodes: LINES } } },
        JobPageNoteFiles: { job: { noteAttachments: FILES } },
        JobPageNoteAuthors: { job: { notes: { nodes: [{ id: 'note-1', createdBy: { name: { full: ' Ada Lane ' } } }] } } },
        JobPageLabor: { job: { timeSheetEntries: { nodes: LABOR } } },
        JobPageExpenses: { job: { expenses: { nodes: EXPENSES } } },
        JobPageCosting: { job: { jobCosting: { totalRevenue: 75, totalCost: 20, profitAmount: 55, profitPercentage: 73.33 } } },
      } as Record<string, unknown>)[name];
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  return { service: new JobberJobService(prisma as never, client as never), prisma, client };
}

describe("a job's standing, by its visits", () => {
  const today = '2026-12-02';
  it.each([
    ['LATE', [{ date: '2026-11-28', completed: false }, { date: '2026-12-10', completed: false }]],
    ['TODAY', [{ date: '2026-12-02', completed: false }, { date: '2026-11-28', completed: true }]],
    ['UPCOMING', [{ date: '2026-12-10', completed: false }]],
    ['COMPLETED', [{ date: '2026-11-28', completed: true }]],
    ['UNSCHEDULED', [{ date: null, completed: false }]],
    ['UNSCHEDULED', []],
  ] as const)('is %s', (standing, visits) => {
    expect(jobberJobStanding(visits, today)).toBe(standing);
  });
});

describe("one job's page", () => {
  it("lays the job out as Jobber's page does, from eight reads of Jobber and one of this app's invoices", async () => {
    const { service, client } = setup();
    const job = await service.details(ORG, 'job-1', NOW);
    expect(client.request).toHaveBeenCalledTimes(8);
    expect(client.request.mock.calls.every((call) => call[0] === ORG && call[2]?.id === 'job-1')).toBe(true);
    expect(job).toMatchObject({
      jobberJobId: 'job-1',
      number: '21089',
      title: 'Zone 1 - Move in Inspection',
      jobType: 'ONE_OFF',
      standing: 'LATE',
      startDate: '2026-11-28',
      endDate: '2026-11-28',
      total: 114.99,
      instructions: null,
      client: 'Sample Client',
      addressLines: ['12 Sample St', 'Testville, TX 00000'],
      url: 'https://secure.getjobber.com/jobs/1',
      clientId: 'client-1',
      notesTotal: 3,
      noteFilesTotal: 3,
    });
    // Newest first. The picture made with the note is the note's; the video nobody wrote beside is a note of its own.
    expect(job.notes).toEqual([
      {
        message: '',
        createdAt: '2026-11-28T09:00:00Z',
        author: null,
        files: [{ name: 'meter.mp4', contentType: 'video/mp4', url: 'https://files.example.test/meter.mp4', createdAt: '2026-11-28T09:00:00Z' }],
      },
      {
        message: 'Key under the mat',
        createdAt: '2026-11-27T15:00:00Z',
        author: 'Ada Lane',
        files: [{ name: 'door.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/door.jpg', createdAt: '2026-11-27T15:00:40Z' }],
      },
    ]);
    // Newest first; a clock still running has no end and no length.
    expect(job.labor).toEqual([
      { person: 'Ada Lane', date: '2026-12-02', startAt: '2026-12-02T15:44:00.000Z', endAt: null, seconds: null, note: null },
      { person: 'Ada Lane', date: '2026-11-28', startAt: '2026-11-28T15:00:00.000Z', endAt: '2026-11-28T15:14:00.000Z', seconds: 840, note: null },
    ]);
    expect(job.expenses).toEqual([{ title: 'Lockbox', description: null, date: '2026-11-28', total: 20 }]);
    expect(job.costing).toEqual({ revenue: 75, cost: 20, profit: 55, profitPercent: 73.33 });
    // This app's own copy, in dollars, for this organization's job only.
    expect(job.invoices).toEqual([
      { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'AWAITING_PAYMENT', issuedOn: '2026-10-17', dueOn: '2026-11-15', total: 75, balance: 75, jobNumber: '21089' },
    ]);
    expect(job.lineItems).toEqual([{ name: 'Move In Inspection', description: null, quantity: 1, unitPrice: 75, totalPrice: 75 }]);
    // By day, earliest first; Anytime has no clock time.
    expect(job.visits).toEqual([
      { jobberVisitId: 'v-1', title: 'First', instructions: null, date: '2026-11-28', startAt: null, completed: false, team: [], inspection: null },
      { jobberVisitId: 'v-2', title: 'Second', instructions: null, date: '2026-12-10', startAt: '2026-12-10T15:30:00.000Z', completed: false, team: ['Ada Lane'], inspection: null },
    ]);
  });

  it('says which inspection here carries each visit, so the page can invoice it (2026-12-16)', async () => {
    const { service, prisma } = setup({ inspections: [{ id: 'inspection-1', status: 'COMPLETED', jobberVisitId: 'v-1' }] });
    const job = await service.details(ORG, 'job-1', NOW);

    expect(job.visits?.map((visit) => visit.inspection)).toEqual([{ id: 'inspection-1', status: 'COMPLETED' }, null]);
    // This organization's, for this job's visits only.
    expect(prisma.inspection.findMany.mock.calls[0]![0]).toMatchObject({
      where: { organizationId: ORG, jobberVisitId: { in: ['v-1', 'v-2'] } },
    });
  });

  it('reads the inspections again on every open, even while the page is kept from Jobber', async () => {
    // A property linked a minute ago makes its inspection at the next sync: the
    // page must show the way to invoice it then, not five minutes later.
    const { service, client, prisma } = setup();
    await service.details(ORG, 'job-1', NOW);
    prisma.inspection.findMany.mockResolvedValue([{ id: 'inspection-2', status: 'COMPLETED', jobberVisitId: 'v-2' }]);
    const again = await service.details(ORG, 'job-1', new Date(NOW.getTime() + 60_000));

    expect(client.request).toHaveBeenCalledTimes(8);
    expect(prisma.inspection.findMany).toHaveBeenCalledTimes(2);
    expect(again.visits?.[1]?.inspection).toEqual({ id: 'inspection-2', status: 'COMPLETED' });
  });

  it('reads no job this organization has no visit of, and asks Jobber nothing', async () => {
    const { service, client, prisma } = setup({ known: false });
    await expect(service.details(ORG, 'job-9', NOW)).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
    expect(client.request).not.toHaveBeenCalled();
    // The check names the organization and the job.
    expect(prisma.$queryRaw.mock.calls[0]!.slice(1)).toEqual([ORG, 'job-9']);
  });

  it('answers a second open within five minutes from its copy', async () => {
    const { service, client } = setup();
    await service.details(ORG, 'job-1', NOW);
    await service.details(ORG, 'job-1', new Date(NOW.getTime() + 4 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(8);
    await service.details(ORG, 'job-1', new Date(NOW.getTime() + 6 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(16);
  });

  it('stops reading Jobber at the daily ceiling, however many jobs are opened', async () => {
    const { service, client } = setup();
    for (let index = 0; index < JOB_DAILY_CEILING; index += 1) await service.details(ORG, `job-${index}`, NOW);
    await expect(service.details(ORG, 'job-one-more', NOW)).rejects.toMatchObject({ code: 'JOBBER_JOB_CEILING' });
    expect(client.request).toHaveBeenCalledTimes(JOB_DAILY_CEILING * 8);
    // A new Texas day starts the count again.
    await service.details(ORG, 'job-tomorrow', new Date('2026-12-03T18:00:00Z'));
    expect(client.request).toHaveBeenCalledTimes(JOB_DAILY_CEILING * 8 + 8);
  });

  /** None of these four names was checked against Jobber's schema when written (2026-12-04). */
  it('still shows the job when Jobber refuses a part of its page, says which, and leaves that part alone for a while', async () => {
    const refused = new Error("Field 'timeSheetEntries' doesn't exist on type 'Job'");
    const { service, client } = setup({
      answers: { JobPageLabor: refused, JobPageExpenses: refused, JobPageCosting: refused, JobPageNoteAuthors: refused, JobPageNoteFiles: refused },
    });
    const job = await service.details(ORG, 'job-1', NOW);
    expect(job).toMatchObject({ number: '21089', labor: null, expenses: null, costing: null, noteFiles: null });
    // The notes are still there, in words, with nobody named.
    expect(job.notes).toEqual([{ message: 'Key under the mat', createdAt: '2026-11-27T15:00:00Z', author: null, files: [] }]);
    expect(client.request).toHaveBeenCalledTimes(8);

    // Another job, a minute on: the four unchecked parts are not asked for again; the checked ones are.
    const next = await service.details(ORG, 'job-2', new Date(NOW.getTime() + 60_000));
    expect(client.request).toHaveBeenCalledTimes(12);
    expect(next.labor).toBeNull();
    // Why, in Jobber's own words -- on the job it refused and on the ones not asked while it rests (2026-12-15).
    const why = "Field 'timeSheetEntries' doesn't exist on type 'Job'";
    expect(job.unread).toEqual({ labor: why, expenses: why, costing: why });
    expect(next.unread).toEqual({ labor: why, expenses: why, costing: why });
    // After the rest they are tried again.
    await service.details(ORG, 'job-3', new Date(NOW.getTime() + UNREAD_REST_MS + 60_000));
    expect(client.request).toHaveBeenCalledTimes(20);
  });

  it("reads the job's invoices from this app, for this organization and this job only", async () => {
    const { service, prisma } = setup();
    await service.details(ORG, 'job-1', NOW);
    expect(prisma.invoice.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.invoice.findMany.mock.calls[0]![0]).toMatchObject({ where: { organizationId: ORG, jobberJobId: 'job-1', origin: 'CONSOLE' }, take: 50 });
  });

  it('still shows the job when its visits or line items cannot be read, and says which could not', async () => {
    const { service } = setup({ answers: { JobPageVisits: new Error('no'), JobPageLineItems: new Error('Cannot query field') } });
    const job = await service.details(ORG, 'job-1', NOW);
    expect(job.visits).toBeNull();
    expect(job.lineItems).toBeNull();
    // By the job's own dates then: it started on a day gone and is not done.
    expect(job.standing).toBe('LATE');
  });

  it('is not found when Jobber no longer has it', async () => {
    const { service } = setup({ answers: { JobPage: { job: null } } });
    await expect(service.details(ORG, 'job-1', NOW)).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
  });

  it('has no number, no price and no address for a job that carries none', () => {
    const bare = toJobDetails({ id: 'job-2' }, [], [], NOW);
    expect(bare).toMatchObject({ number: null, title: null, total: null, addressLines: [], client: null, standing: 'UNSCHEDULED', notes: [], notesTotal: 0 });
  });
});

describe('the list of jobs', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'job-1',
    number: '21089',
    title: ' Move in ',
    client: 'Sample Client',
    address: '12 Sample St',
    visits: 2n,
    completed: 1n,
    first_at: new Date('2026-11-20T15:00:00Z'),
    last_at: new Date('2026-11-28T15:00:00Z'),
    days: [
      { at: '2026-11-20T15:00:00Z', done: true },
      { at: '2026-11-28T15:00:00Z', done: false },
    ],
    team: ['Ben Sample', 'Ada Lane'],
    total: 61n,
    ...over,
  });

  it("is this app's stored visits: one query, and no call to Jobber", async () => {
    const { service, prisma, client } = setup();
    prisma.$queryRaw.mockResolvedValue([row()]);
    const list = await service.list(ORG, { search: ' sample ', page: '2' }, NOW);
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(list).toMatchObject({ page: 2, pageSize: 50, total: 61 });
    expect(list.items[0]).toEqual({
      jobberJobId: 'job-1',
      number: '21089',
      title: 'Move in',
      client: 'Sample Client',
      address: '12 Sample St',
      standing: 'LATE',
      visits: 2,
      visitsCompleted: 1,
      firstDate: '2026-11-20',
      lastDate: '2026-11-28',
      team: ['Ada Lane', 'Ben Sample'],
    });
  });

  it('starts at the first page for a page that is not a number, and is empty with nothing stored', async () => {
    const { service, prisma } = setup();
    prisma.$queryRaw.mockResolvedValue([]);
    expect(await service.list(ORG, { page: 'x' }, NOW)).toEqual({ items: [], page: 1, pageSize: 50, total: 0 });
  });
});
