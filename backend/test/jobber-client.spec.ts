import { CLIENT_DAILY_CEILING, JobberClientService, toClientDetails } from '../src/integrations/jobber/jobber-client.service';
import { UNREAD_REST_MS } from '../src/integrations/jobber/jobber-job.service';

/**
 * One Jobber client as a page of this app (the office, 2026-12-04: "when
 * property is click, it will go to property page ... create that one").
 * Read-only. Its name, contacts and notes are read from Jobber -- kept five
 * minutes, held to a daily ceiling, and only for a client this organization
 * already holds something of; its properties, work, schedule and billing are
 * this app's own copies. Everything invented.
 */

const ORG = '10000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-04T18:00:00Z');

const CLIENT = {
  id: 'client-1',
  name: ' 12 Sample St ',
  companyName: null,
  isCompany: false,
  isArchived: false,
  jobberWebUri: 'https://secure.getjobber.com/clients/1',
  emails: [{ address: ' office@example.test ', description: 'MAIN', primary: true }, { address: ' ' }],
  phones: [{ number: '555-0100', description: null, primary: true }],
  billingAddress: { street1: '12 Sample St', street2: null, city: 'Testville', province: 'TX', postalCode: '00000' },
  notes: { totalCount: 1, nodes: [{ id: 'note-1', message: ' Nobody came to the door ', createdAt: '2026-09-25T21:59:00Z' }] },
};
const FILES = {
  totalCount: 1,
  nodes: [{ fileName: 'drive.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/drive.jpg', createdAt: '2026-09-25T21:59:30Z' }],
};
const visit = (id: string, job: string, number: number, startAt: string | null, done: boolean, over: Record<string, unknown> = {}) => ({
  jobberVisitId: id,
  jobberJobId: job,
  payload: {
    title: `12 Sample St - ${id}`,
    instructions: ' Change the filter ',
    startAt,
    allDay: true,
    completedAt: done ? '2026-10-28T20:00:00Z' : null,
    job: { id: job, jobNumber: number },
    property: { id: 'property-1', address: { street1: '12 Sample St', city: 'Testville', province: 'TX', postalCode: '00000' } },
    assignedUsers: { nodes: [{ name: { full: 'Ada Lane' } }] },
    ...over,
  },
});
const OWN = {
  visits: [
    visit('v-today', 'job-2', 20992, '2026-12-04T06:00:00Z', false),
    visit('v-old', 'job-1', 20166, '2026-10-28T14:45:00Z', true, { allDay: false }),
    visit('v-none', 'job-3', 20357, null, false, { property: { id: 'property-2', address: { street1: '14 Sample St' } } }),
  ],
  links: [{ jobberPropertyId: 'property-1', jobberAddress: '12 Sample St, Testville, TX 00000', status: 'LINKED', propertywareBuildingId: 'building-1' }],
  records: [{ kind: 'QUOTE', jobberId: 'quote-1', number: '301', title: 'New fence', status: 'awaiting_response', occursAt: new Date('2026-11-01T15:00:00Z') }],
  invoices: [
    { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'AWAITING_PAYMENT', issuedOn: new Date('2026-10-17'), dueOn: new Date('2026-11-15'), totalCents: 7500, balanceCents: 7500, jobNumber: '20166' },
  ],
  payments: [{ invoiceId: 'invoice-0', paidOn: new Date('2026-03-31'), amountCents: 6450, invoice: { number: '7447' } }],
};

function setup({ own = OWN as Partial<typeof OWN>, answers = {} as Record<string, unknown> } = {}) {
  const held = { ...OWN, ...own };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(held.visits),
    jobberPropertyLink: { findMany: jest.fn().mockResolvedValue(held.links) },
    jobberRecord: { findMany: jest.fn().mockResolvedValue(held.records) },
    invoice: {
      findMany: jest.fn().mockResolvedValue(held.invoices),
      aggregate: jest.fn().mockResolvedValue({ _sum: { balanceCents: 11499 } }),
    },
    invoicePayment: {
      findMany: jest.fn().mockResolvedValue(held.payments),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 20898 } }),
    },
  };
  const client = {
    request: jest.fn(async (...[, query]: [string, string, Record<string, unknown>?]) => {
      const name = /query (\w+)/.exec(query)![1]!;
      const answer =
        name in answers
          ? answers[name]
          : ({
              ClientPage: { client: CLIENT },
              ClientPageNoteFiles: { client: { noteAttachments: FILES } },
              ClientPageNoteAuthors: { client: { notes: { nodes: [{ id: 'note-1', createdBy: { name: { full: 'Ben Sample' } } }] } } },
            } as Record<string, unknown>)[name];
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  return { service: new JobberClientService(prisma as never, client as never), prisma, client };
}

describe("one client's page", () => {
  it("lays the client out as Jobber's page does: three reads of Jobber, the rest this app's own", async () => {
    const { service, client, prisma } = setup();
    const page = await service.details(ORG, 'client-1', NOW);
    expect(client.request).toHaveBeenCalledTimes(3);
    expect(client.request.mock.calls.every((call) => call[0] === ORG && call[2]?.id === 'client-1')).toBe(true);

    expect(page).toMatchObject({
      jobberClientId: 'client-1',
      name: '12 Sample St',
      archived: false,
      phones: [{ number: '555-0100', description: null, primary: true }],
      emails: [{ address: 'office@example.test', description: 'MAIN', primary: true }],
      billingAddress: '12 Sample St, Testville, TX 00000',
      url: 'https://secure.getjobber.com/clients/1',
      notesTotal: 1,
      // Everything paid, and everything still owed, of every invoice -- not only the rows listed.
      lifetimeValue: 208.98,
      balance: 114.99,
    });
    // The note with who wrote it and the picture added with it.
    expect(page.notes).toEqual([
      {
        message: 'Nobody came to the door',
        createdAt: '2026-09-25T21:59:00Z',
        author: 'Ben Sample',
        files: [{ name: 'drive.jpg', contentType: 'image/jpeg', url: 'https://files.example.test/drive.jpg', createdAt: '2026-09-25T21:59:30Z' }],
      },
    ]);
    // A linked property opens its building here; one only a visit names has no page to open.
    expect(page.properties).toEqual([
      { jobberPropertyId: 'property-1', address: '12 Sample St, Testville, TX 00000', buildingId: 'building-1' },
      { jobberPropertyId: 'property-2', address: '14 Sample St', buildingId: null },
    ]);
    // A job stands where its visits do; no day yet sorts first, then the newest.
    expect(page.work).toEqual([
      { kind: 'JOB', jobberId: 'job-3', number: '20357', title: '12 Sample St - v-none', status: null, standing: 'UNSCHEDULED', date: null },
      { kind: 'JOB', jobberId: 'job-2', number: '20992', title: '12 Sample St - v-today', status: null, standing: 'TODAY', date: '2026-12-04' },
      { kind: 'QUOTE', jobberId: 'quote-1', number: '301', title: 'New fence', status: 'awaiting_response', standing: null, date: '2026-11-01' },
      { kind: 'JOB', jobberId: 'job-1', number: '20166', title: '12 Sample St - v-old', status: null, standing: 'COMPLETED', date: '2026-10-28' },
    ]);
    expect(page.visits[1]).toEqual({
      jobberVisitId: 'v-old',
      title: '12 Sample St - v-old',
      instructions: 'Change the filter',
      jobberJobId: 'job-1',
      jobNumber: '20166',
      date: '2026-10-28',
      startAt: '2026-10-28T14:45:00.000Z',
      completed: true,
      team: ['Ada Lane'],
    });
    expect(page.invoices).toEqual([
      { id: 'invoice-1', number: '8560', subject: 'For Services Rendered', status: 'AWAITING_PAYMENT', issuedOn: '2026-10-17', dueOn: '2026-11-15', total: 75, balance: 75, jobNumber: '20166' },
    ]);
    expect(page.payments).toEqual([{ invoiceId: 'invoice-0', invoiceNumber: '7447', paidOn: '2026-03-31', amount: 64.5 }]);

    // Every read of this app's own is for this organization and this client.
    expect(prisma.$queryRaw.mock.calls[0]!.slice(1, 3)).toEqual([ORG, 'client-1']);
    expect(prisma.jobberPropertyLink.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, jobberClientId: 'client-1' });
    expect(prisma.jobberRecord.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: ORG, clientJobberId: 'client-1' });
    // Only the invoices made in this app (2026-12-16): Jobber's and Xero's copies stay out of sight.
    expect(prisma.invoice.findMany.mock.calls[0]![0].where).toEqual({ organizationId: ORG, jobberClientId: 'client-1', origin: 'CONSOLE' });
    expect(prisma.invoicePayment.findMany.mock.calls[0]![0].where).toEqual({
      organizationId: ORG,
      invoice: { organizationId: ORG, jobberClientId: 'client-1', origin: 'CONSOLE' },
    });
    expect(prisma.invoice.aggregate.mock.calls[0]![0].where).toMatchObject({
      organizationId: ORG,
      jobberClientId: 'client-1',
      origin: 'CONSOLE',
      status: 'AWAITING_PAYMENT',
    });
  });

  it('reads no client this organization holds nothing of, and asks Jobber nothing', async () => {
    const { service, client } = setup({ own: { visits: [], links: [], invoices: [] } });
    await expect(service.details(ORG, 'client-of-another', NOW)).rejects.toMatchObject({ code: 'JOBBER_CLIENT_NOT_FOUND' });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('answers a second open within five minutes from its copy, without reading anything again', async () => {
    const { service, client, prisma } = setup();
    await service.details(ORG, 'client-1', NOW);
    await service.details(ORG, 'client-1', new Date(NOW.getTime() + 4 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(3);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    await service.details(ORG, 'client-1', new Date(NOW.getTime() + 6 * 60_000));
    expect(client.request).toHaveBeenCalledTimes(6);
  });

  it('stops reading Jobber at the daily ceiling, however many clients are opened', async () => {
    const { service, client } = setup();
    for (let index = 0; index < CLIENT_DAILY_CEILING; index += 1) await service.details(ORG, `client-${index}`, NOW);
    await expect(service.details(ORG, 'client-one-more', NOW)).rejects.toMatchObject({ code: 'JOBBER_CLIENT_CEILING' });
    expect(client.request).toHaveBeenCalledTimes(CLIENT_DAILY_CEILING * 3);
    // A new Texas day starts the count again.
    await service.details(ORG, 'client-tomorrow', new Date('2026-12-05T18:00:00Z'));
    expect(client.request).toHaveBeenCalledTimes(CLIENT_DAILY_CEILING * 3 + 3);
  });

  it("still shows the client when the notes' files or their writers cannot be read, and does not ask for the writers again for a while", async () => {
    const { service, client } = setup({
      answers: { ClientPageNoteFiles: new Error('no'), ClientPageNoteAuthors: new Error("Field 'createdBy' doesn't exist") },
    });
    const page = await service.details(ORG, 'client-1', NOW);
    expect(page.noteFiles).toBeNull();
    expect(page.notes).toEqual([{ message: 'Nobody came to the door', createdAt: '2026-09-25T21:59:00Z', author: null, files: [] }]);
    await service.details(ORG, 'client-2', new Date(NOW.getTime() + 60_000));
    expect(client.request).toHaveBeenCalledTimes(5);
    await service.details(ORG, 'client-3', new Date(NOW.getTime() + UNREAD_REST_MS + 60_000));
    expect(client.request).toHaveBeenCalledTimes(8);
  });

  it('is not found when Jobber no longer has the client', async () => {
    const { service } = setup({ answers: { ClientPage: { client: null } } });
    await expect(service.details(ORG, 'client-1', NOW)).rejects.toMatchObject({ code: 'JOBBER_CLIENT_NOT_FOUND' });
  });

  it('is an empty page, not an error, for a client with a name and nothing else', () => {
    const bare = toClientDetails(
      { id: 'client-9' },
      { visits: [], links: [], records: [], invoices: [], payments: [], paidCents: 0, owedCents: 0 },
      NOW,
      [],
    );
    expect(bare).toMatchObject({ name: null, phones: [], emails: [], notes: [], properties: [], work: [], visits: [], invoices: [], payments: [], lifetimeValue: 0, balance: 0 });
  });
});

/** The office, 2026-12-16: "can we integrate together? because we are removing jobber as we speak". */
describe("a property's clients, for its own page", () => {
  const BUILDING = '20000000-0000-4000-8000-000000000001';

  it('lists each linked client once, from this app alone', async () => {
    const { service, prisma, client } = setup();
    prisma.jobberPropertyLink.findMany.mockResolvedValueOnce([
      { jobberClientId: 'client-1', jobberClientName: ' 12 Sample St ' },
      { jobberClientId: 'client-1', jobberClientName: '12 Sample St' },
      { jobberClientId: 'client-2', jobberClientName: null },
    ]);
    await expect(service.forProperty(ORG, BUILDING)).resolves.toEqual([
      { jobberClientId: 'client-1', name: '12 Sample St' },
      { jobberClientId: 'client-2', name: null },
    ]);
    expect(prisma.jobberPropertyLink.findMany.mock.calls[0]![0].where).toEqual({
      organizationId: ORG,
      propertywareBuildingId: BUILDING,
      status: 'LINKED',
      jobberClientId: { not: null },
    });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('is an empty list for a property nobody has linked', async () => {
    const { service, prisma } = setup();
    prisma.jobberPropertyLink.findMany.mockResolvedValueOnce([]);
    await expect(service.forProperty(ORG, BUILDING)).resolves.toEqual([]);
  });
});
