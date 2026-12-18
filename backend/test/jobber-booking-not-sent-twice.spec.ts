import { JobberOutboundKind, JobberOutboundStatus } from '@prisma/client';

import type { PrismaService } from '../src/common/prisma.service';
import type { JobberClient } from '../src/integrations/jobber/jobber.client';
import { JobberError } from '../src/integrations/jobber/jobber.errors';
import { JobberOutboundWorker } from '../src/workers/jobber-sync/jobber-outbound.worker';

/**
 * A booking whose "make a job" or "make a visit" Jobber never answered, sent
 * through the outbound worker as production sends it (the project review,
 * 2026-12-18). Before, every retry made another. People, addresses and ids
 * invented.
 */

const jobberEnvironment = {
  JOBBER_CLIENT_ID: 'client-id',
  JOBBER_CLIENT_SECRET: 'client-secret',
  JOBBER_API_VERSION: '2025-01-20',
  JOBBER_OAUTH_REDIRECT_URI: 'https://backend.example.com/api/v1/integrations/jobber/oauth/callback',
  JOBBER_BOOKING_ENABLED: 'true',
};

const JOB_TITLE = 'Zone 3 - Q4 2026 Tenant Benefit Package';
const VISIT_TITLE = '100 Main St - Zone 3 - Q4 2026 Tenant Benefit Package';

const field = (name: string, ...args: string[]) => ({ name, args: args.map((arg) => ({ name: arg })) });

interface Made {
  id: string;
  title: string;
  createdAt: string;
}

/**
 * Jobber, keeping what it makes. `silent` names the mutations it carries out
 * and then does not answer -- the request timing out on this side.
 */
function jobber(silent: ('jobCreate' | 'visitCreate')[], extra: { jobs?: Made[]; visits?: Made[] } = {}) {
  const jobs: Made[] = [...(extra.jobs ?? [])];
  const visits: Made[] = [...(extra.visits ?? [])];
  const quiet = [...silent];
  const sent = { jobCreate: 0, visitCreate: 0 };
  const noAnswer = () => new JobberError('Jobber could not be reached.', 'JOBBER_UNREACHABLE', 504, true);
  const page = (nodes: Made[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });

  const request = jest.fn(async (_organizationId: string, query: string, variables?: Record<string, unknown>) => {
    if (query.includes('__type'))
      return query.includes('"Property"')
        ? { root: { fields: [field('property', 'id')] }, parent: { fields: [field('jobs', 'first', 'after')] }, made: { fields: [{ name: 'title' }, { name: 'createdAt' }] } }
        : { root: { fields: [field('job', 'id')] }, parent: { fields: [field('visits', 'first', 'after')] }, made: { fields: [{ name: 'title' }, { name: 'createdAt' }] } };
    if (query.includes('MadeSince')) return query.includes('property(id') ? { property: { jobs: page(jobs) } } : { job: { visits: page(visits) } };
    if (query.includes('jobCreate(')) {
      sent.jobCreate += 1;
      const id = `job-${jobs.length + 1}`;
      jobs.push({ id, title: (variables?.input as { title: string }).title, createdAt: new Date().toISOString() });
      if (quiet[0] === 'jobCreate') {
        quiet.shift();
        throw noAnswer();
      }
      return { jobCreate: { userErrors: [], job: { id } } };
    }
    if (query.includes('visitCreate(')) {
      sent.visitCreate += 1;
      const id = `visit-${visits.length + 1}`;
      const [visit] = (variables?.input as { visits: { title: string }[] }).visits;
      visits.push({ id, title: visit!.title, createdAt: new Date().toISOString() });
      if (quiet[0] === 'visitCreate') {
        quiet.shift();
        throw noAnswer();
      }
      return { visitCreate: { userErrors: [], createdVisits: [{ id }] } };
    }
    throw new Error(`Jobber was asked something this test did not expect: ${query.slice(0, 60)}`);
  });
  return { request, jobs, visits, sent };
}

/** The database, as far as one booking task goes: its row is kept between runs. */
function database() {
  const row: Record<string, unknown> = {
    id: 'task-1',
    inspectionId: 'inspection-1',
    kind: JobberOutboundKind.VISIT_CREATE,
    status: JobberOutboundStatus.PENDING,
    jobberVisitId: null,
    jobberJobId: null,
    createdById: 'coordinator-1',
    servicesNoteSentAt: null,
    jobTitle: JOB_TITLE,
    attempts: 0,
    nextAttemptAt: new Date(0),
    jobCreateUnansweredAt: null,
    visitCreateUnansweredAt: null,
  };
  const update = jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(row, data));
  const nobodys = { findMany: jest.fn().mockResolvedValue([]) };
  const inspectionUpdate = jest.fn().mockResolvedValue({});
  const tx = {
    jobberOutboundTask: { update },
    inspection: { update: inspectionUpdate },
    jobberVisitImport: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    jobberOutboundTask: {
      // The due list while it is still to send; nothing for every other question asked of the table.
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        'nextAttemptAt' in where && [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED].includes(row.status as never) ? [{ ...row }] : [],
      ),
      update,
      findUnique: jest.fn(async () => ({ ...row })),
    },
    inspection: {
      findFirst: jest.fn().mockResolvedValue({
        status: 'SCHEDULED',
        scheduledAt: new Date('2026-10-06T00:00:00.000Z'),
        jobberVisitId: null,
        jobberVisitTitle: VISIT_TITLE,
        jobberVisitDetails: 'Occupied Inspection',
        propertywareBuildingId: 'building-1',
        propertywareUnitId: null,
        assignments: [],
      }),
      ...nobodys,
    },
    tbpQuarterPlanStop: nobodys,
    scheduleJobberJob: nobodys,
    jobberVisitImport: nobodys,
    $queryRaw: jest.fn((strings: TemplateStringsArray) =>
      Promise.resolve(
        strings.join(' ').includes('JobberPropertyLink')
          ? [{ jobberPropertyId: 'property-9', jobberAddress: '100 Main St', propertywareUnitId: null, lastUsedAt: null }]
          : [],
      ),
    ),
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  return { prisma, row, inspectionUpdate };
}

function build(silent: ('jobCreate' | 'visitCreate')[], extra: Parameters<typeof jobber>[1] = {}) {
  const there = jobber(silent, extra);
  const here = database();
  const previous = { ...process.env };
  Object.assign(process.env, jobberEnvironment);
  const worker = new JobberOutboundWorker(here.prisma as unknown as PrismaService, { request: there.request } as unknown as JobberClient);
  process.env = previous;
  /** The next attempt, as if its wait were over. */
  const attempt = () => {
    here.row.nextAttemptAt = new Date(0);
    return worker.run('org-1');
  };
  return { ...there, ...here, attempt };
}

describe('a booking Jobber did not answer', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('books as before when Jobber answers, and asks it nothing more', async () => {
    const { attempt, request, row, sent } = build([]);

    await expect(attempt()).resolves.toMatchObject({ sent: 1, failed: 0 });
    expect(sent).toEqual({ jobCreate: 1, visitCreate: 1 });
    // Two mutations and no look-up: an answered create costs Jobber nothing extra.
    expect(request).toHaveBeenCalledTimes(2);
    expect(row).toMatchObject({ status: 'SENT', jobberJobId: 'job-1', jobberVisitId: 'visit-1', jobCreateUnansweredAt: null, visitCreateUnansweredAt: null });
  });

  it('takes the job Jobber made the first time, and makes no second', async () => {
    const { attempt, jobs, visits, row, sent } = build(['jobCreate']);

    await expect(attempt()).resolves.toMatchObject({ sent: 0, failed: 1 });
    expect(row.jobCreateUnansweredAt).toBeInstanceOf(Date);
    expect(row.jobberJobId).toBeNull();

    await expect(attempt()).resolves.toMatchObject({ sent: 1, failed: 0 });
    // One job in Jobber, where there were two.
    expect(jobs).toHaveLength(1);
    expect(sent).toEqual({ jobCreate: 1, visitCreate: 1 });
    expect(visits).toHaveLength(1);
    expect(row).toMatchObject({ status: 'SENT', jobberJobId: 'job-1', jobberVisitId: 'visit-1', jobCreateUnansweredAt: null });
  });

  it('takes the visit Jobber made the first time, and claims it for the inspection', async () => {
    const { attempt, jobs, visits, row, sent, inspectionUpdate } = build(['visitCreate']);

    await expect(attempt()).resolves.toMatchObject({ failed: 1 });
    // The job was answered and is kept: it is not made again either.
    expect(row).toMatchObject({ jobberJobId: 'job-1', jobberVisitId: null });

    await expect(attempt()).resolves.toMatchObject({ sent: 1 });
    expect(sent).toEqual({ jobCreate: 1, visitCreate: 1 });
    expect([jobs.length, visits.length]).toEqual([1, 1]);
    expect(inspectionUpdate).toHaveBeenCalledWith({
      where: { id: 'inspection-1' },
      data: { jobberVisitId: 'visit-1', jobberJobId: 'job-1', source: 'JOBBER' },
    });
    expect(row).toMatchObject({ status: 'SENT', visitCreateUnansweredAt: null });
  });

  it('survives Jobber going quiet on both, one after the other', async () => {
    const { attempt, jobs, visits, sent, row } = build(['jobCreate', 'visitCreate']);

    await attempt();
    await attempt();
    await expect(attempt()).resolves.toMatchObject({ sent: 1 });
    expect(sent).toEqual({ jobCreate: 1, visitCreate: 1 });
    expect([jobs.length, visits.length]).toEqual([1, 1]);
    expect(row.status).toBe('SENT');
  });

  it('stops for a person, sending nothing, when Jobber has two jobs that could be it', async () => {
    // Somebody made the same job by hand in the same minutes.
    const { attempt, jobs, row, sent } = build(['jobCreate']);
    await attempt();
    jobs.push({ id: 'job-by-hand', title: JOB_TITLE, createdAt: new Date().toISOString() });

    await expect(attempt()).resolves.toMatchObject({ sent: 0, abandoned: 1 });
    expect(sent).toEqual({ jobCreate: 1, visitCreate: 0 });
    expect(row.status).toBe('ABANDONED');
    expect(row.lastError).toMatch(/Look for the job in Jobber before sending this again/);
  });
});
