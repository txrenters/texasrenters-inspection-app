import { Prisma } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import * as clientCreate from '../src/integrations/jobber/jobber-client-create';
import * as booking from '../src/integrations/jobber/jobber.booking';
import { JOB_CREATE_MUTATION, PRODUCTS_AND_SERVICES_QUERY, VISIT_CREATE_MUTATION } from '../src/integrations/jobber/jobber.queries';
import { guardAllows, ScheduleJobberJobService } from '../src/integrations/jobber/schedule-jobber-job.service';

/**
 * A job made in Jobber from the Schedule's small window (2026-12-02): only
 * the client is required, the line items are Jobber's own with Jobber's own
 * prices, one press of Save is one job, and nothing is sent unless every
 * switch is on -- and, during the first live test, only for the person named.
 */

jest.mock('../src/integrations/jobber/jobber.booking');
jest.mock('../src/integrations/jobber/jobber-client-create');
const newHome = clientCreate.jobberPropertyForNewHome as jest.Mock;
const linked = booking.linkedJobberProperty as jest.Mock;
const jobberUser = booking.jobberUserIdForEmail as jest.Mock;

const ORG = '10000000-0000-4000-8000-000000000001';
const ADA = '30000000-0000-4000-8000-000000000001';
const KEY = '40000000-0000-4000-8000-000000000001';
const BUILDING = '60000000-0000-4000-8000-000000000001';
const ROW = '70000000-0000-4000-8000-000000000001';

function user(): AuthenticatedUser {
  return {
    id: '10000000-0000-4000-8000-000000000002',
    authUserId: 'auth-office',
    organizationId: ORG,
    displayName: 'Office',
    roles: [UserRole.PROPERTY_ADMIN],
    permissions: ['inspections:manage'],
    mustChangePassword: false,
    principalType: 'USER',
  } as AuthenticatedUser;
}

const saved = { ...process.env };
const switches = (edits = 'live', bookingOn = 'true') => {
  process.env.JOBBER_SCHEDULE_EDITS = edits;
  process.env.JOBBER_SYNC_ENABLED = 'true';
  process.env.JOBBER_BOOKING_ENABLED = bookingOn;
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

const CATALOG = {
  productOrServices: {
    nodes: [
      { id: 'svc-movein', name: 'Move In Inspection', description: ' ', defaultUnitCost: 75, category: 'SERVICE' },
      { id: 'svc-filter', name: 'Filter Change', description: 'One filter', defaultUnitCost: 39.99, category: 'SERVICE' },
    ],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
};

const body = (over: Record<string, unknown> = {}) => ({
  requestKey: KEY,
  propertywareBuildingId: BUILDING,
  date: '2026-12-05',
  ...over,
});

function setup({
  existing = null as Record<string, unknown> | null,
  jobber = {} as Record<string, unknown>,
  inspection = null as Record<string, unknown> | null,
} = {}) {
  let row: Record<string, unknown> | null = existing;
  const prisma = {
    scheduleJobberJob: {
      findFirst: jest.fn(async () => row),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (row) throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
        row = { id: ROW, status: 'SENDING', jobberJobId: null, jobberJobNumber: null, jobberVisitId: null, ...data };
        return row;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => (row = { ...row, ...data })),
      updateMany: jest.fn(async () => ({ count: row && row.status === 'FAILED' ? 1 : 0 })),
    },
    userProfile: { findFirst: jest.fn().mockResolvedValue({ email: 'ada@example.test' }) },
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue({ id: BUILDING }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    inspection: { findFirst: jest.fn().mockResolvedValue(inspection) },
    $transaction: jest.fn(async (steps: Array<Promise<unknown>>) => Promise.all(steps)),
  };
  const answers: Record<string, unknown> = {
    [PRODUCTS_AND_SERVICES_QUERY]: CATALOG,
    [JOB_CREATE_MUTATION]: { jobCreate: { job: { id: 'job-1', jobNumber: 501 }, userErrors: [] } },
    [VISIT_CREATE_MUTATION]: { visitCreate: { createdVisits: [{ id: 'visit-1' }], userErrors: [] } },
    ...jobber,
  };
  const client = {
    request: jest.fn(async (...[, query]: [string, string, Record<string, any>?]) => {
      const answer = answers[query];
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  const sync = { syncVisit: jest.fn().mockResolvedValue({}) };
  linked.mockResolvedValue({ status: 'LINKED', jobberPropertyId: 'prop-1' });
  jobberUser.mockResolvedValue('user-ada');
  const service = new ScheduleJobberJobService(prisma as never, client as never, sync as never);
  const sentTo = (query: string) => client.request.mock.calls.filter((call) => call[1] === query).map((call) => call[2] ?? {});
  return { service, prisma, client, sync, sentTo };
}

describe('a job for a home Jobber does not have yet (2026-12-17)', () => {
  it('is sent against the property found or made for it', async () => {
    switches();
    const { service, sentTo, prisma, client } = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    newHome.mockResolvedValue({ jobberPropertyId: 'prop-new', address: null });
    expect(await service.create(user(), body())).toMatchObject({ jobberJobId: 'job-1' });
    expect(newHome).toHaveBeenCalledWith(prisma, client, expect.objectContaining({ organizationId: ORG }), BUILDING);
    expect(sentTo(JOB_CREATE_MUTATION)[0]!.input.propertyId).toBe('prop-new');
  });

  it('is refused as before where nothing was found or made, and for a unit nothing is tried', async () => {
    switches();
    const { service, sentTo } = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    newHome.mockResolvedValue(null);
    await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_NOT_LINKED' });
    newHome.mockClear();
    await expect(service.create(user(), body({ propertywareUnitId: '60000000-0000-4000-8000-000000000009' }))).rejects.toMatchObject({
      code: 'JOBBER_PROPERTY_NOT_LINKED',
    });
    expect(newHome).not.toHaveBeenCalled();
    expect(sentTo(JOB_CREATE_MUTATION)).toHaveLength(0);
  });

  it('makes nothing in Jobber for a job a line item was going to refuse', async () => {
    switches();
    const { service } = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    await expect(service.create(user(), body({ lineItems: [{ productOrServiceId: 'svc-gone', quantity: 1 }] }))).rejects.toMatchObject({
      code: 'SCHEDULE_JOBBER_JOB_LINE',
    });
    expect(newHome).not.toHaveBeenCalled();
  });
});

describe('a job made in Jobber from the Schedule', () => {
  it('needs only the client: no title, no line item, nobody on it', async () => {
    switches();
    const { service, sentTo, sync, prisma } = setup();
    expect(await service.create(user(), body())).toEqual({ jobberJobId: 'job-1', jobberVisitId: 'visit-1', jobNumber: 501, inspection: null });

    const [job] = sentTo(JOB_CREATE_MUTATION);
    expect(job!.input).toEqual({ propertyId: 'prop-1', invoicing: { invoicingType: 'FIXED_PRICE', invoicingSchedule: 'ON_COMPLETION' } });
    const [visit] = sentTo(VISIT_CREATE_MUTATION);
    expect(visit!.jobId).toBe('job-1');
    expect(visit!.input.visits[0].schedule).toMatchObject({ startAt: { date: '2026-12-05' }, endAt: { date: '2026-12-05' }, notifyTeam: false });
    expect(visit!.input.visits[0].schedule.teamMemberIdsToAssign).toBeUndefined();
    // No catalog read for a job with no lines.
    expect(sentTo(PRODUCTS_AND_SERVICES_QUERY)).toHaveLength(0);
    expect(sync.syncVisit).toHaveBeenCalledWith(ORG, 'visit-1');
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'SCHEDULE_JOBBER_JOB_CREATED', entityId: 'visit-1' });
  });

  it("sends Jobber's own name and price for a line item, never the browser's, and names the visit by its lines", async () => {
    switches();
    const { service, sentTo } = setup();
    await service.create(
      user(),
      body({
        technicianId: ADA,
        instructions: 'Gate code on file',
        lineItems: [
          { productOrServiceId: 'svc-movein', quantity: 1, unitPrice: 1, name: 'Free' },
          { productOrServiceId: 'svc-filter', quantity: 2 },
        ],
      }),
    );
    const [job] = sentTo(JOB_CREATE_MUTATION);
    expect(job!.input.title).toBe('Move In Inspection + Filter Change');
    expect(job!.input.lineItems).toEqual([
      { name: 'Move In Inspection', quantity: 1, unitPrice: 75, productOrServiceId: 'svc-movein', saveToProductsAndServices: false },
      { name: 'Filter Change', description: 'One filter', quantity: 2, unitPrice: 39.99, productOrServiceId: 'svc-filter', saveToProductsAndServices: false },
    ]);
    const [visit] = sentTo(VISIT_CREATE_MUTATION);
    expect(visit!.input.visits[0]).toMatchObject({ title: 'Move In Inspection + Filter Change', instructions: 'Gate code on file' });
    expect(visit!.input.visits[0].schedule.teamMemberIdsToAssign).toEqual(['user-ada']);
  });

  /** The office, 2026-12-02: "the duration in hours, why it is not changeable?" */
  it('books a start time and the time its length ends at, on the next day when it runs past midnight', async () => {
    switches();
    const timed = setup();
    await timed.service.create(user(), body({ startTime: '09:00', durationHours: 2.5 }));
    expect(timed.sentTo(VISIT_CREATE_MUTATION)[0]!.input.visits[0].schedule).toMatchObject({
      startAt: { date: '2026-12-05', time: '09:00:00', timezone: 'America/Chicago' },
      endAt: { date: '2026-12-05', time: '11:30:00', timezone: 'America/Chicago' },
      notifyTeam: false,
    });
    expect(timed.prisma.auditLog.create.mock.calls[0][0].data.metadata).toMatchObject({ startTime: '09:00', durationHours: 2.5 });

    const late = setup();
    await late.service.create(user(), body({ startTime: '23:30', durationHours: 1 }));
    expect(late.sentTo(VISIT_CREATE_MUTATION)[0]!.input.visits[0].schedule).toMatchObject({
      startAt: { date: '2026-12-05', time: '23:30:00' },
      endAt: { date: '2026-12-06', time: '00:30:00' },
    });
  });

  it('sends no clock time for Anytime whatever length came with it, and refuses a length that is not one', async () => {
    switches();
    const anytime = setup();
    await anytime.service.create(user(), body({ startTime: null, durationHours: 8 }));
    const schedule = anytime.sentTo(VISIT_CREATE_MUTATION)[0]!.input.visits[0].schedule;
    expect(schedule.startAt).toEqual({ date: '2026-12-05', timezone: 'America/Chicago' });
    expect(schedule.endAt).toEqual({ date: '2026-12-05', timezone: 'America/Chicago' });

    for (const bad of [{ durationHours: 0 }, { durationHours: 25 }, { durationHours: 1.1 }, { startTime: '9am' }, { startTime: '24:00' }]) {
      const refused = setup();
      await expect(refused.service.create(user(), body({ startTime: '09:00', ...bad }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_INVALID' });
      expect(refused.client.request).not.toHaveBeenCalled();
    }
  });

  it('refuses a line item Jobber no longer has, before anything is sent', async () => {
    switches();
    const { service, sentTo, prisma } = setup();
    await expect(service.create(user(), body({ lineItems: [{ productOrServiceId: 'gone' }] }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_LINE' });
    expect(sentTo(JOB_CREATE_MUTATION)).toHaveLength(0);
    expect(prisma.scheduleJobberJob.create).not.toHaveBeenCalled();
  });

  it.each([
    ['test', 'true'],
    ['off', 'true'],
    ['live', 'false'],
  ])('sends nothing while the switches are %s / booking %s', async (edits, bookingOn) => {
    switches(edits, bookingOn);
    const { service, client, prisma } = setup();
    await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_OFF' });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.scheduleJobberJob.create).not.toHaveBeenCalled();
    expect((await service.catalog(ORG)).canSend).toBe(false);
  });

  it('refuses a property with no Jobber property, and one that is not this organization', async () => {
    switches();
    const unlinked = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    await expect(unlinked.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_NOT_LINKED' });
    expect(unlinked.client.request).not.toHaveBeenCalled();

    const foreign = setup();
    foreign.prisma.propertywareBuilding.findFirst.mockResolvedValue(null);
    await expect(foreign.service.create(user(), body())).rejects.toMatchObject({ code: 'PROPERTY_NOT_FOUND' });
    expect(foreign.prisma.propertywareBuilding.findFirst.mock.calls[0][0].where).toEqual({ id: BUILDING, organizationId: ORG });
    expect(foreign.client.request).not.toHaveBeenCalled();
  });

  it('refuses a person who is not a technician here, or whom Jobber does not know', async () => {
    switches();
    const stranger = setup();
    stranger.prisma.userProfile.findFirst.mockResolvedValue(null);
    await expect(stranger.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_PERSON' });

    const unknown = setup();
    jobberUser.mockResolvedValue(null);
    await expect(unknown.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_PERSON' });
    expect(unknown.client.request).not.toHaveBeenCalled();
  });

  describe('one press of Save is one job', () => {
    it('answers a second press from the row, asking Jobber nothing', async () => {
      switches();
      const { service, client } = setup({
        existing: { id: ROW, status: 'SENT', jobberJobId: 'job-1', jobberJobNumber: 501, jobberVisitId: 'visit-1' },
      });
      expect(await service.create(user(), body())).toEqual({ jobberJobId: 'job-1', jobberVisitId: 'visit-1', jobNumber: 501, inspection: null });
      expect(client.request).not.toHaveBeenCalled();
    });

    it('finishes a job whose visit failed on the job Jobber already made, not on a second one', async () => {
      switches();
      const { service, sentTo } = setup({
        existing: { id: ROW, status: 'FAILED', jobberJobId: 'job-1', jobberJobNumber: 501, jobberVisitId: null },
      });
      expect(await service.create(user(), body())).toMatchObject({ jobberJobId: 'job-1', jobberVisitId: 'visit-1' });
      expect(sentTo(JOB_CREATE_MUTATION)).toHaveLength(0);
      expect(sentTo(VISIT_CREATE_MUTATION)[0]!.jobId).toBe('job-1');
    });

    it('refuses a press while another is still sending', async () => {
      switches();
      const { service, client } = setup({ existing: { id: ROW, status: 'SENDING', jobberJobId: null, jobberVisitId: null } });
      await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_JOB_SENDING' });
      expect(client.request).not.toHaveBeenCalled();
    });

    it("keeps the job's id and marks the row failed when Jobber refuses the visit", async () => {
      switches();
      const { service, prisma } = setup({ jobber: { [VISIT_CREATE_MUTATION]: { visitCreate: { userErrors: [{ message: 'Start is invalid' }] } } } });
      await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_USER_ERROR' });
      const updates = prisma.scheduleJobberJob.update.mock.calls.map((call) => call[0].data);
      expect(updates[0]).toEqual({ jobberJobId: 'job-1', jobberJobNumber: 501 });
      expect(updates[1]).toMatchObject({ status: 'FAILED' });
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('during the first live test (JOBBER_SCHEDULE_EDITS_LIVE_ONLY)', () => {
    it('sends a job for the person named, and for nobody else -- nor for nobody', async () => {
      switches();
      process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'user-ada';
      const theirs = setup();
      expect(await theirs.service.create(user(), body({ technicianId: ADA }))).toMatchObject({ jobberVisitId: 'visit-1' });

      const unassigned = setup();
      await expect(unassigned.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
      expect(unassigned.client.request).not.toHaveBeenCalled();

      const other = setup();
      jobberUser.mockResolvedValue('user-ben');
      other.prisma.userProfile.findFirst.mockResolvedValue({ email: 'ben@example.test' });
      await expect(other.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
      expect(other.client.request).not.toHaveBeenCalled();
    });

    it('matches by Jobber id exactly, or by email without regard to case', () => {
      expect(guardAllows([], null)).toBe(true);
      expect(guardAllows(['user-ada'], { jobberUserId: 'user-ada', email: null })).toBe(true);
      expect(guardAllows(['Ada@Example.test'], { jobberUserId: null, email: 'ada@example.test' })).toBe(true);
      expect(guardAllows(['user-ada'], { jobberUserId: 'user-ben', email: 'ben@example.test' })).toBe(false);
      expect(guardAllows(['user-ada'], null)).toBe(false);
    });
  });

  /** The office, 2026-12-16: a job made here, "especially inspection, it should be search in inspection page at the same time sync to jobber". */
  describe("a job the office says is an inspection", () => {
    it("is sent to Jobber named as that inspection, and Save answers with the inspection it became here", async () => {
      switches();
      const { service, sentTo, prisma } = setup({ inspection: { id: "insp-1", inspectionType: "OCCUPIED" } });

      const result = await service.create(user(), body({ title: "Zone 2 - Q4 2026 Tenant Benefit Package", inspectionType: "OCCUPIED" }));

      const named = "Zone 2 - Q4 2026 Tenant Benefit Package - Occupied Inspection";
      expect(sentTo(JOB_CREATE_MUTATION)[0]!.input.title).toBe(named);
      expect(sentTo(VISIT_CREATE_MUTATION)[0]!.input.visits[0].title).toBe(named);
      expect(result.inspection).toEqual({ id: "insp-1", inspectionType: "OCCUPIED" });
      // Its own organization's, by the visit Jobber just gave.
      expect(prisma.inspection.findFirst.mock.calls[0][0].where).toEqual({ organizationId: ORG, jobberVisitId: "visit-1" });
      expect(prisma.auditLog.create.mock.calls[0][0].data.metadata).toMatchObject({ title: named, inspectionType: "OCCUPIED" });
    });

    it("leaves alone a name the sync already reads as that inspection: by its title, or by a benefit package's services line", async () => {
      switches();
      const first = setup();
      await first.service.create(user(), body({ title: "Move in inspeciton", inspectionType: "MOVE_IN" }));
      expect(first.sentTo(JOB_CREATE_MUTATION)[0]!.input.title).toBe("Move in inspeciton");

      const second = setup();
      await second.service.create(
        user(),
        body({
          title: "Zone 2 - Q4 2026 Tenant Benefit Package",
          instructions: "Filter Change: 20x30x1 + Pest Control + Occupied inspection",
          inspectionType: "OCCUPIED",
        }),
      );
      expect(second.sentTo(JOB_CREATE_MUTATION)[0]!.input.title).toBe("Zone 2 - Q4 2026 Tenant Benefit Package");
    });

    it("is named by the kind alone when nothing was typed", async () => {
      switches();
      const { service, sentTo } = setup();
      await service.create(user(), body({ inspectionType: "HVAC" }));
      expect(sentTo(JOB_CREATE_MUTATION)[0]!.input.title).toBe("HVAC Inspection");
    });

    it("refuses a title that names another kind, before Jobber is asked anything", async () => {
      switches();
      const { service, client, prisma } = setup();
      await expect(service.create(user(), body({ title: "Move out inspection", inspectionType: "OCCUPIED" }))).rejects.toMatchObject({
        code: "SCHEDULE_JOBBER_JOB_KIND_UNCLEAR",
      });
      expect(client.request).not.toHaveBeenCalled();
      expect(prisma.scheduleJobberJob.create).not.toHaveBeenCalled();
    });

    it("refuses a kind this window does not make", async () => {
      switches();
      const { service, client } = setup();
      await expect(service.create(user(), body({ inspectionType: "MAINTENANCE" }))).rejects.toMatchObject({ code: "SCHEDULE_JOBBER_JOB_INVALID" });
      expect(client.request).not.toHaveBeenCalled();
    });

    it("with no kind chosen is sent as typed, as before -- a work order's job stays other work", async () => {
      switches();
      const { service, sentTo } = setup();
      const result = await service.create(user(), body({ title: "12 Sample St - Zone 4 - General Maintenance - #90001" }));
      expect(sentTo(JOB_CREATE_MUTATION)[0]!.input.title).toBe("12 Sample St - Zone 4 - General Maintenance - #90001");
      expect(result.inspection).toBeNull();
    });
  });

  describe("Jobber's Products & Services", () => {
    it('is read once in ten minutes, however often the window is opened', async () => {
      switches();
      const { service, sentTo } = setup();
      const first = await service.catalog(ORG, 1_000);
      await service.catalog(ORG, 1_000 + 9 * 60_000);
      expect(sentTo(PRODUCTS_AND_SERVICES_QUERY)).toHaveLength(1);
      await service.catalog(ORG, 1_000 + 11 * 60_000);
      expect(sentTo(PRODUCTS_AND_SERVICES_QUERY)).toHaveLength(2);
      expect(first).toMatchObject({ canSend: true, reason: null });
      expect(first.items[0]).toEqual({ id: 'svc-movein', name: 'Move In Inspection', description: null, unitPrice: 75, category: 'SERVICE' });
    });

    it('is an empty list, not an error, when Jobber cannot be read', async () => {
      switches();
      const { service } = setup({ jobber: { [PRODUCTS_AND_SERVICES_QUERY]: new Error('Cannot query field') } });
      expect(await service.catalog(ORG)).toEqual({ items: [], canSend: true, reason: null });
    });
  });
});
