import { Prisma } from '@prisma/client';
import { jobVisitDays, jobVisitSchedule, jobVisitsCreateSchema, UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import * as people from '../src/integrations/jobber/jobber-visit-change.service';
import { JobberJobVisitsService } from '../src/integrations/jobber/jobber-job-visits.service';
import { VISIT_CREATE_MUTATION } from '../src/integrations/jobber/jobber.queries';

/**
 * Visits added to a Jobber job from its page here (the office, 2026-12-10,
 * with Jobber's "+ Add Single Visit / Add Multiple Visits": "the visit can
 * still sync with jobber"). People, jobs and days invented; Jobber is a stub.
 */

jest.mock('../src/integrations/jobber/jobber-visit-change.service', () => ({ readJobberPeople: jest.fn() }));
const jobberPeople = people.readJobberPeople as jest.Mock;

const ORG = '10000000-0000-4000-8000-000000000001';
const KEY = '40000000-0000-4000-8000-000000000001';
const ROW = '70000000-0000-4000-8000-000000000001';
const JOB = 'Z2lkOi8vSm9iYmVyL0pvYi8xNjUxMDIzMzk=';

const office = {
  id: '10000000-0000-4000-8000-000000000002',
  authUserId: 'auth-office',
  organizationId: ORG,
  displayName: 'Office',
  roles: [UserRole.PROPERTY_ADMIN],
  permissions: ['inspections:manage'],
  mustChangePassword: false,
  principalType: 'USER',
} as AuthenticatedUser;

const saved = { ...process.env };
const switches = (edits = 'live') => {
  process.env.JOBBER_SCHEDULE_EDITS = edits;
  process.env.JOBBER_SYNC_ENABLED = 'true';
  process.env.JOBBER_BOOKING_ENABLED = 'true';
  process.env.JOBBER_CLIENT_ID = 'id';
  process.env.JOBBER_CLIENT_SECRET = 'secret';
  process.env.JOBBER_OAUTH_REDIRECT_URI = 'https://example.test/callback';
  process.env.JOBBER_API_VERSION = '2025-01-20';
  delete process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY;
};
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  jest.clearAllMocks();
});

const body = (over: Record<string, unknown> = {}) => ({
  requestKey: KEY,
  title: '4401 Sample St - Zone 2 - Winterization - #44938',
  instructions: '',
  startDate: '2026-12-14',
  endDate: '2026-12-14',
  anytime: true,
  teamJobberUserIds: ['jobber-user-ada'],
  ...over,
});

function setup({ existing = null as Record<string, unknown> | null, knownJob = true, jobber = {} as Record<string, unknown> } = {}) {
  let row: Record<string, unknown> | null = existing;
  const prisma = {
    $queryRaw: jest.fn(async () => (knownJob ? [{ found: 1 }] : [])),
    scheduleJobberJob: {
      findFirst: jest.fn(async () => row),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (row) throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
        row = { id: ROW, status: 'SENDING', jobberVisitId: null, ...data };
        return row;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => (row = { ...row, ...data })),
      updateMany: jest.fn(async () => ({ count: row && row.status === 'FAILED' ? 1 : 0 })),
    },
    auditLog: { create: jest.fn((args: unknown) => args) },
    $transaction: jest.fn(async (steps: unknown[]) => Promise.all(steps)),
  };
  const client = {
    request: jest.fn(async (_org: string, _query: string, variables: { input: { visits: unknown[] } }) =>
      jobber.visitCreate
        ? jobber
        : { visitCreate: { createdVisits: variables.input.visits.map((_, index) => ({ id: `visit-${index + 1}` })), userErrors: [] } },
    ),
  };
  const sync = { syncVisit: jest.fn(async () => undefined) };
  const jobs = { forget: jest.fn() };
  jobberPeople.mockResolvedValue([{ jobberUserId: 'jobber-user-ada', name: 'Ada Lane', email: 'ada@example.test' }]);
  const service = new JobberJobVisitsService(prisma as never, client as never, sync as never, jobs as never);
  return { service, prisma, client, sync, jobs, row: () => row };
}

describe('jobVisitDays', () => {
  it('is the start date alone, or every so often up to and including the last day', () => {
    expect(jobVisitDays('2026-12-14', null)).toEqual(['2026-12-14']);
    expect(jobVisitDays('2026-12-14', { every: 1, unit: 'WEEK', until: '2027-01-04' })).toEqual(['2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04']);
    expect(jobVisitDays('2026-12-30', { every: 2, unit: 'DAY', until: '2027-01-03' })).toEqual(['2026-12-30', '2027-01-01', '2027-01-03']);
  });

  it('keeps a month on to the month’s last day', () => {
    expect(jobVisitDays('2027-01-31', { every: 1, unit: 'MONTH', until: '2027-04-30' })).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('refuses more than 52 at once, an end before the start, and a time that ends before it starts', () => {
    const daily = jobVisitsCreateSchema.safeParse(body({ repeat: { every: 1, unit: 'DAY', until: '2027-06-01' } }));
    expect(daily.success).toBe(false);
    expect(jobVisitsCreateSchema.safeParse(body({ endDate: '2026-12-13' })).success).toBe(false);
    expect(jobVisitsCreateSchema.safeParse(body({ anytime: false, startTime: '10:00', endTime: '09:00' })).success).toBe(false);
    expect(jobVisitsCreateSchema.safeParse(body({ anytime: false })).success).toBe(false);
  });

  it('gives each visit the first one’s length in days and its clock', () => {
    const input = { startDate: '2026-12-14', endDate: '2026-12-15', anytime: false, startTime: '09:00', endTime: '12:00' };
    expect(jobVisitSchedule(input, '2026-12-21', 'America/Chicago')).toEqual({
      startAt: { date: '2026-12-21', time: '09:00:00', timezone: 'America/Chicago' },
      endAt: { date: '2026-12-22', time: '12:00:00', timezone: 'America/Chicago' },
    });
    expect(jobVisitSchedule({ ...input, anytime: true }, '2026-12-21', 'America/Chicago')).toEqual({
      startAt: { date: '2026-12-21', timezone: 'America/Chicago' },
      endAt: { date: '2026-12-22', timezone: 'America/Chicago' },
    });
  });
});

describe('adding visits to a Jobber job', () => {
  it('sends every visit of one Save in one visitCreate, with the team as Jobber knows them, and audits it', async () => {
    switches();
    const { service, client, prisma, sync, jobs, row } = setup();
    const result = await service.add(office, JOB, body({ repeat: { every: 1, unit: 'WEEK', until: '2026-12-28' } }));
    expect(result).toEqual({ jobberJobId: JOB, jobberVisitIds: ['visit-1', 'visit-2', 'visit-3'], sentToJobber: true });
    expect(client.request).toHaveBeenCalledTimes(1);
    const [, query, variables] = client.request.mock.calls[0]!;
    expect(query).toBe(VISIT_CREATE_MUTATION);
    expect(variables).toEqual({
      jobId: JOB,
      input: {
        visits: ['2026-12-14', '2026-12-21', '2026-12-28'].map((date) => ({
          title: '4401 Sample St - Zone 2 - Winterization - #44938',
          schedule: {
            startAt: { date, timezone: 'America/Chicago' },
            endAt: { date, timezone: 'America/Chicago' },
            notifyTeam: false,
            teamMemberIdsToAssign: ['jobber-user-ada'],
          },
        })),
      },
    });
    expect(row()).toMatchObject({ status: 'SENT', jobberVisitId: 'visit-1' });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'JOBBER_JOB_VISITS_ADDED', entityType: 'JobberJob', entityId: JOB }) });
    expect(jobs.forget).toHaveBeenCalledWith(ORG, JOB);
    expect(sync.syncVisit).toHaveBeenCalledTimes(3);
  });

  it('answers a second press as the first, asking Jobber nothing', async () => {
    switches();
    const { service, client } = setup({
      existing: { id: ROW, status: 'SENT', jobberJobId: JOB, jobberVisitId: 'visit-1', request: { jobberVisitIds: ['visit-1', 'visit-2'] } },
    });
    expect(await service.add(office, JOB, body())).toEqual({ jobberJobId: JOB, jobberVisitIds: ['visit-1', 'visit-2'], sentToJobber: true });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('says Jobber’s refusal, and marks the press failed so the next one can try again', async () => {
    switches();
    const { service, row } = setup({ jobber: { visitCreate: { createdVisits: [], userErrors: [{ message: 'Team member is not available' }] } } });
    await expect(service.add(office, JOB, body())).rejects.toMatchObject({ message: expect.stringContaining('Team member is not available') });
    expect(row()).toMatchObject({ status: 'FAILED' });
  });

  it('sends nothing while sending to Jobber is switched off', async () => {
    switches('test');
    const { service, client } = setup();
    await expect(service.add(office, JOB, body())).rejects.toMatchObject({ code: 'JOBBER_JOB_VISITS_OFF' });
    expect(client.request).not.toHaveBeenCalled();
  });

  it('keeps the live test to the people it is for: nobody else, and not an empty team', async () => {
    switches();
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'someone-else@example.test';
    const { service, client } = setup();
    await expect(service.add(office, JOB, body())).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'ada@example.test';
    await expect(service.add(office, JOB, body({ teamJobberUserIds: [] }))).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
    expect(client.request).not.toHaveBeenCalled();
    await expect(service.add(office, JOB, body())).resolves.toMatchObject({ sentToJobber: true });
  });

  it('refuses somebody Jobber does not know, and a job the sync does not have', async () => {
    switches();
    const unknown = setup();
    jobberPeople.mockResolvedValue([]);
    await expect(unknown.service.add(office, JOB, body())).rejects.toMatchObject({ code: 'JOBBER_JOB_VISITS_PERSON' });
    const elsewhere = setup({ knownJob: false });
    await expect(elsewhere.service.add(office, JOB, body())).rejects.toMatchObject({ code: 'JOBBER_JOB_NOT_FOUND' });
    expect(unknown.client.request).not.toHaveBeenCalled();
    expect(elsewhere.client.request).not.toHaveBeenCalled();
  });
});
