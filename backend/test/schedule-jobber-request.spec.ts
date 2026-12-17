import { Prisma } from '@prisma/client';
import { UserRole } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../src/common/auth';
import * as clientCreate from '../src/integrations/jobber/jobber-client-create';
import * as booking from '../src/integrations/jobber/jobber.booking';
import { REQUEST_CREATE_MUTATION } from '../src/integrations/jobber/jobber.queries';
import { ScheduleJobberRequestService } from '../src/integrations/jobber/schedule-jobber-request.service';

/**
 * A request made in Jobber from the Schedule's small window (2026-12-02):
 * only the client is required, its assessment is on the day with the person
 * on it and nobody notified, one press of Save is one request, and nothing is
 * sent unless every switch is on -- and, during the first live test, only for
 * the person named.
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

const body = (over: Record<string, unknown> = {}) => ({
  requestKey: KEY,
  propertywareBuildingId: BUILDING,
  date: '2026-12-05',
  ...over,
});

function setup({ existing = null as Record<string, unknown> | null, jobber = undefined as unknown } = {}) {
  let row: Record<string, unknown> | null = existing;
  const prisma = {
    scheduleJobberRequest: {
      findFirst: jest.fn(async () => row),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (row) throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' });
        row = { id: ROW, status: 'SENDING', jobberRequestId: null, ...data };
        return row;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => (row = { ...row, ...data })),
      updateMany: jest.fn(async () => ({ count: row && row.status === 'FAILED' ? 1 : 0 })),
    },
    userProfile: { findFirst: jest.fn().mockResolvedValue({ email: 'ada@example.test' }) },
    propertywareBuilding: { findFirst: jest.fn().mockResolvedValue({ id: BUILDING }) },
    jobberPropertyLink: { findFirst: jest.fn().mockResolvedValue({ jobberClientId: 'client-1' }) },
    jobberRecord: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (steps: Array<Promise<unknown>>) => Promise.all(steps)),
  };
  const answer = jobber ?? { requestCreate: { request: { id: 'request-1' }, userErrors: [] } };
  const client = {
    request: jest.fn(async (...call: [string, string, Record<string, any>?]) => {
      if (call[1] !== REQUEST_CREATE_MUTATION) throw new Error('Not the request mutation.');
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  linked.mockResolvedValue({ status: 'LINKED', jobberPropertyId: 'prop-1' });
  jobberUser.mockResolvedValue('user-ada');
  const service = new ScheduleJobberRequestService(prisma as never, client as never);
  const sent = () => client.request.mock.calls.filter((call) => call[1] === REQUEST_CREATE_MUTATION).map((call) => call[2]!.input);
  return { service, prisma, client, sent };
}

describe('a request for a home Jobber does not have yet (2026-12-17)', () => {
  it('is sent against the property found or made for it, and its client', async () => {
    switches();
    const { service, sent, prisma, client } = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    newHome.mockResolvedValue({ jobberPropertyId: 'prop-new', address: null });
    expect(await service.create(user(), body())).toEqual({ jobberRequestId: 'request-1' });
    expect(newHome).toHaveBeenCalledWith(prisma, client, expect.objectContaining({ organizationId: ORG }), BUILDING);
    expect(sent()[0]).toMatchObject({ propertyId: 'prop-new', clientId: 'client-1' });
    expect(prisma.jobberPropertyLink.findFirst.mock.calls[0][0].where).toMatchObject({ jobberPropertyId: 'prop-new' });
  });

  it('is refused as before where nothing was found or made', async () => {
    switches();
    const { service, sent } = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    newHome.mockResolvedValue(null);
    await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_NOT_LINKED' });
    expect(sent()).toHaveLength(0);
  });
});

describe('a request made in Jobber from the Schedule', () => {
  it('needs only the client: no title, no instructions, nobody on it -- one call to Jobber', async () => {
    switches();
    const { service, sent, client, prisma } = setup();
    expect(await service.create(user(), body())).toEqual({ jobberRequestId: 'request-1' });

    expect(client.request).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([
      {
        clientId: 'client-1',
        propertyId: 'prop-1',
        assessment: {
          schedule: {
            startAt: { date: '2026-12-05', timezone: 'America/Chicago' },
            endAt: { date: '2026-12-05', timezone: 'America/Chicago' },
            notifyTeam: false,
          },
        },
      },
    ]);
    expect(prisma.scheduleJobberRequest.update.mock.calls[0][0].data).toMatchObject({ status: 'SENT', jobberRequestId: 'request-1' });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'SCHEDULE_JOBBER_REQUEST_CREATED',
      entityType: 'JobberRequest',
      entityId: 'request-1',
      actorUserId: user().id,
      organizationId: ORG,
    });
  });

  it('sends the title, the instructions and the person, and notifies nobody', async () => {
    switches();
    const { service, sent } = setup();
    await service.create(user(), body({ title: '  Leak under the sink ', instructions: 'Gate code on file', technicianId: ADA }));
    const [input] = sent();
    expect(input.title).toBe('Leak under the sink');
    expect(input.assessment.instructions).toBe('Gate code on file');
    expect(input.assessment.schedule).toMatchObject({ notifyTeam: false, teamMemberIdsToAssign: ['user-ada'] });
  });

  it('books the assessment at a start time, ending where its length does', async () => {
    switches();
    const { service, sent } = setup();
    await service.create(user(), body({ startTime: '14:00', durationHours: 0.5 }));
    expect(sent()[0].assessment.schedule).toEqual({
      startAt: { date: '2026-12-05', time: '14:00:00', timezone: 'America/Chicago' },
      endAt: { date: '2026-12-05', time: '14:30:00', timezone: 'America/Chicago' },
      notifyTeam: false,
    });
  });

  it("reads the client from the copy of Jobber's properties when the link does not hold it, and refuses when neither does", async () => {
    switches();
    const copied = setup();
    copied.prisma.jobberPropertyLink.findFirst.mockResolvedValue(null);
    copied.prisma.jobberRecord.findFirst.mockResolvedValue({ clientJobberId: 'client-2' });
    await copied.service.create(user(), body());
    expect(copied.sent()[0].clientId).toBe('client-2');
    // Both reads are this organization's, of this Jobber property.
    expect(copied.prisma.jobberPropertyLink.findFirst.mock.calls[0][0].where).toMatchObject({ organizationId: ORG, jobberPropertyId: 'prop-1' });
    expect(copied.prisma.jobberRecord.findFirst.mock.calls[0][0].where).toMatchObject({ organizationId: ORG, kind: 'PROPERTY', jobberId: 'prop-1' });

    const unknown = setup();
    unknown.prisma.jobberPropertyLink.findFirst.mockResolvedValue(null);
    await expect(unknown.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_CLIENT_NOT_KNOWN' });
    expect(unknown.client.request).not.toHaveBeenCalled();
    expect(unknown.prisma.scheduleJobberRequest.create).not.toHaveBeenCalled();
  });

  it.each([
    ['test', 'true'],
    ['off', 'true'],
    ['live', 'false'],
  ])('sends nothing while the switches are %s / booking %s', async (edits, bookingOn) => {
    switches(edits, bookingOn);
    const { service, client, prisma } = setup();
    await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_OFF' });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.scheduleJobberRequest.create).not.toHaveBeenCalled();
  });

  it('refuses what is not valid before anything is read or sent', async () => {
    switches();
    const { service, client, prisma } = setup();
    await expect(service.create(user(), body({ date: 'tomorrow' }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_INVALID' });
    await expect(service.create(user(), body({ propertywareBuildingId: 'x' }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_INVALID' });
    expect(client.request).not.toHaveBeenCalled();
    expect(prisma.scheduleJobberRequest.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a property with no Jobber property, one linked to several, and one that is not this organization', async () => {
    switches();
    const unlinked = setup();
    linked.mockResolvedValue({ status: 'NOT_LINKED' });
    await expect(unlinked.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_NOT_LINKED' });
    expect(unlinked.client.request).not.toHaveBeenCalled();

    const several = setup();
    linked.mockResolvedValue({ status: 'AMBIGUOUS' });
    await expect(several.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_PROPERTY_AMBIGUOUS' });
    expect(several.client.request).not.toHaveBeenCalled();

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
    await expect(stranger.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_PERSON' });

    const unknown = setup();
    jobberUser.mockResolvedValue(null);
    await expect(unknown.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_PERSON' });
    expect(unknown.client.request).not.toHaveBeenCalled();
  });

  describe('one press of Save is one request', () => {
    it('answers a second press from the row, asking Jobber nothing', async () => {
      switches();
      const { service, client } = setup({ existing: { id: ROW, status: 'SENT', jobberRequestId: 'request-1' } });
      expect(await service.create(user(), body())).toEqual({ jobberRequestId: 'request-1' });
      expect(client.request).not.toHaveBeenCalled();
    });

    it('sends again, once, after a press that failed', async () => {
      switches();
      const { service, sent } = setup({ existing: { id: ROW, status: 'FAILED', jobberRequestId: null } });
      expect(await service.create(user(), body())).toEqual({ jobberRequestId: 'request-1' });
      expect(sent()).toHaveLength(1);
    });

    it('refuses a press while another is still sending', async () => {
      switches();
      const { service, client } = setup({ existing: { id: ROW, status: 'SENDING', jobberRequestId: null } });
      await expect(service.create(user(), body())).rejects.toMatchObject({ code: 'SCHEDULE_JOBBER_REQUEST_SENDING' });
      expect(client.request).not.toHaveBeenCalled();
    });

    it('marks the row failed, and writes no audit event, when Jobber refuses it or makes nothing', async () => {
      switches();
      const refused = setup({ jobber: { requestCreate: { userErrors: [{ message: 'Client is archived' }] } } });
      await expect(refused.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_USER_ERROR' });
      expect(refused.prisma.scheduleJobberRequest.update.mock.calls[0][0].data).toMatchObject({ status: 'FAILED' });
      expect(refused.prisma.auditLog.create).not.toHaveBeenCalled();

      const nothing = setup({ jobber: { requestCreate: { request: null, userErrors: [] } } });
      await expect(nothing.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_REQUEST_NOT_CREATED' });
      expect(nothing.prisma.auditLog.create).not.toHaveBeenCalled();

      // A failure that is not Jobber's sentence is not echoed into the row.
      const down = setup({ jobber: new Error('socket hang up at 10.0.0.4') });
      await expect(down.service.create(user(), body())).rejects.toThrow();
      expect(down.prisma.scheduleJobberRequest.update.mock.calls[0][0].data).toEqual({ status: 'FAILED', lastError: 'Jobber could not be reached.' });
    });
  });

  it('during the first live test, sends a request for the person named, and for nobody else -- nor for nobody', async () => {
    switches();
    process.env.JOBBER_SCHEDULE_EDITS_LIVE_ONLY = 'user-ada';
    const theirs = setup();
    expect(await theirs.service.create(user(), body({ technicianId: ADA }))).toEqual({ jobberRequestId: 'request-1' });

    const unassigned = setup();
    await expect(unassigned.service.create(user(), body())).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
    expect(unassigned.client.request).not.toHaveBeenCalled();

    const other = setup();
    jobberUser.mockResolvedValue('user-ben');
    other.prisma.userProfile.findFirst.mockResolvedValue({ email: 'ben@example.test' });
    await expect(other.service.create(user(), body({ technicianId: ADA }))).rejects.toMatchObject({ code: 'JOBBER_SCHEDULE_EDITS_GUARDED' });
    expect(other.client.request).not.toHaveBeenCalled();
  });
});
