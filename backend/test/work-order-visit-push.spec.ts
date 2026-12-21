import { InspectionSource, InspectionStatus, JobberOutboundKind, JobberOutboundStatus } from '@prisma/client';

import type { PrismaService } from '../src/common/prisma.service';
import type { JobberClient } from '../src/integrations/jobber/jobber.client';
import { compareJobberDay, type DayInspection } from '../src/integrations/jobber/jobber-day';
import {
  WORK_ORDER_GUARDED,
  requestWorkOrderVisit,
  visitForWorkOrder,
} from '../src/integrations/jobber/work-order-visit-push';
import { JobberOutboundWorker } from '../src/workers/jobber-sync/jobber-outbound.worker';

/**
 * A work order given a technician and a day here is given them in Jobber too
 * (the office, 2026-12-18, shown one that read "Not booked in Jobber": "just
 * sync to jobber ... not booked in jobber should be not like that because we
 * are syncingn unless there is an sync error"). Everything here is invented.
 */

const LIVE = {
  JOBBER_CLIENT_ID: 'client-id',
  JOBBER_CLIENT_SECRET: 'client-secret',
  JOBBER_API_VERSION: '2025-01-20',
  JOBBER_OAUTH_REDIRECT_URI: 'https://backend.example.com/api/v1/integrations/jobber/oauth/callback',
  JOBBER_SYNC_ENABLED: 'true',
  JOBBER_BOOKING_ENABLED: 'true',
  JOBBER_SCHEDULE_EDITS: 'live',
  JOBBER_SCHEDULE_EDITS_LIVE_ONLY: '',
};

const withEnvironment = async <T>(overrides: Record<string, string | undefined>, run: () => T | Promise<T>): Promise<T> => {
  const previous = { ...process.env };
  Object.assign(process.env, LIVE, overrides);
  try {
    return await run();
  } finally {
    process.env = previous;
  }
};

describe('the visit of its Jobber job a work order goes on', () => {
  it('is the one with no day, before one on a day, and never a finished one', () => {
    const nodes = [
      { id: 'v-done', isComplete: true, startAt: '2026-12-01T15:00:00Z' },
      { id: 'v-dated', isComplete: false, startAt: '2026-12-20T15:00:00Z' },
      { id: 'v-noday', isComplete: false, startAt: null },
    ];
    expect(visitForWorkOrder(nodes, null)?.id).toBe('v-noday');
    expect(visitForWorkOrder(nodes.slice(0, 2), null)?.id).toBe('v-dated');
    expect(visitForWorkOrder(nodes.slice(0, 1), null)).toBeNull();
    expect(visitForWorkOrder([], null)).toBeNull();
  });

  it('is the one an earlier send used while that is still to do, else it chooses again', () => {
    const nodes = [
      { id: 'v-a', isComplete: false, startAt: null },
      { id: 'v-b', isComplete: false, startAt: '2026-12-18T06:00:00Z' },
    ];
    expect(visitForWorkOrder(nodes, 'v-b')?.id).toBe('v-b');
    expect(visitForWorkOrder([{ ...nodes[1]!, isComplete: true }, nodes[0]!], 'v-b')?.id).toBe('v-a');
    expect(visitForWorkOrder(nodes, 'v-gone')?.id).toBe('v-a');
  });

  it('takes the earliest of several on a day', () => {
    expect(
      visitForWorkOrder(
        [
          { id: 'v-late', isComplete: false, startAt: '2026-12-22T15:00:00Z' },
          { id: 'v-early', isComplete: false, startAt: '2026-12-19T15:00:00Z' },
        ],
        null,
      )?.id,
    ).toBe('v-early');
  });
});

describe('queueing a work order for Jobber', () => {
  const tx = (order: unknown) => ({
    inspection: { findFirst: jest.fn().mockResolvedValue(order) },
    jobberOutboundTask: { upsert: jest.fn().mockResolvedValue({ id: 'task-1' }) },
  });
  const ORDER = { source: InspectionSource.WORK_ORDER, status: InspectionStatus.SCHEDULED, jobberJobId: 'job-1', jobberVisitId: null };
  const ask = (client: ReturnType<typeof tx>) =>
    requestWorkOrderVisit(client as never, { organizationId: 'org-1', inspectionId: 'order-1', requestedById: 'user-1' });

  it('queues one task a work order, and arms it again on the next change', async () => {
    const client = tx(ORDER);
    await withEnvironment({}, async () => expect(await ask(client)).toEqual({ id: 'task-1' }));
    const sent = client.jobberOutboundTask.upsert.mock.calls[0]![0];
    expect(sent.where).toEqual({
      organizationId_inspectionId_kind: { organizationId: 'org-1', inspectionId: 'order-1', kind: JobberOutboundKind.WORK_ORDER_VISIT },
    });
    expect(sent.create).toMatchObject({ kind: JobberOutboundKind.WORK_ORDER_VISIT, jobberJobId: 'job-1', createdById: 'user-1' });
    expect(sent.update).toMatchObject({ status: JobberOutboundStatus.PENDING, attempts: 0, lastError: null, sentAt: null });
    // The visit an earlier send used stays on the task: the next send edits it.
    expect(sent.update).not.toHaveProperty('jobberVisitId');
  });

  it('queues nothing while sending from the Schedule is switched off, so nothing is sent late when it is switched on', async () => {
    for (const off of [{ JOBBER_SCHEDULE_EDITS: 'test' }, { JOBBER_SCHEDULE_EDITS: undefined }, { JOBBER_BOOKING_ENABLED: 'false' }, { JOBBER_SYNC_ENABLED: 'false' }]) {
      const client = tx(ORDER);
      await withEnvironment(off, async () => expect(await ask(client)).toBeNull());
      expect(client.jobberOutboundTask.upsert).not.toHaveBeenCalled();
      expect(client.inspection.findFirst).not.toHaveBeenCalled();
    }
  });

  // The office, 2026-12-21, of work order 45050: "why this one not on jobber?"
  it('queues a work order with no Jobber job too: the job is made as it is sent', async () => {
    const client = tx({ ...ORDER, jobberJobId: null });
    await withEnvironment({}, async () => expect(await ask(client)).toEqual({ id: 'task-1' }));
    expect(client.jobberOutboundTask.upsert.mock.calls[0]![0].create).toMatchObject({ jobberJobId: null });
  });

  it('queues nothing for anything but an open work order with no visit of its own', async () => {
    for (const not of [
      null,
      { ...ORDER, source: InspectionSource.JOBBER },
      { ...ORDER, source: InspectionSource.MANUAL },
      { ...ORDER, jobberVisitId: 'visit-own' },
      { ...ORDER, status: InspectionStatus.CANCELLED },
      { ...ORDER, status: InspectionStatus.TECHNICIAN_SUBMITTED },
      { ...ORDER, status: InspectionStatus.COMPLETED },
    ]) {
      const client = tx(not);
      await withEnvironment({}, async () => expect(await ask(client)).toBeNull());
      expect(client.jobberOutboundTask.upsert).not.toHaveBeenCalled();
    }
  });
});

describe('sending a work order to Jobber', () => {
  const ROW = {
    id: 'task-1',
    organizationId: 'org-1',
    inspectionId: 'order-1',
    tbpStopId: null,
    kind: JobberOutboundKind.WORK_ORDER_VISIT,
    jobberVisitId: null as string | null,
    jobberJobId: 'job-1',
    createdById: 'user-1',
    attempts: 0,
    servicesNoteSentAt: null,
    jobTitle: null,
    rescheduleRequestId: null,
  };
  const ORDER = {
    source: InspectionSource.WORK_ORDER,
    status: InspectionStatus.SCHEDULED,
    scheduledAt: new Date('2026-12-18T00:00:00.000Z'),
    scheduledStartAt: null,
    scheduledEndAt: null,
    jobberJobId: 'job-1',
    assignments: [{ technician: { email: 'ada@example.com' } }],
  };
  const job = (...nodes: unknown[]) => ({ job: { title: 'General Maintenance - #900', visits: { nodes } } });

  const build = async (
    overrides: Record<string, string | undefined>,
    options: { row?: Partial<typeof ROW>; order?: unknown; jobberUsers?: string[]; links?: unknown[]; request: jest.Mock },
  ) => {
    const row = { ...ROW, ...options.row };
    const prisma = {
      inspection: {
        findFirst: jest.fn().mockResolvedValue(options.order === undefined ? ORDER : options.order),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      jobberOutboundTask: {
        // Only what the switches leave on is handed to the worker, as the query would.
        findMany: jest.fn(async ({ where }: { where: { kind: { notIn: JobberOutboundKind[] } } }) =>
          where.kind.notIn.includes(row.kind) ? [] : [row],
        ),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ jobCreateUnansweredAt: null, visitCreateUnansweredAt: null }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      // Two raw reads: the Jobber property the building is linked to, and the Jobber user of an email.
      $queryRaw: jest.fn(async (sql: readonly string[]) =>
        sql.join('').includes('JobberPropertyLink')
          ? (options.links ?? [])
          : (options.jobberUsers ?? ['jobber-ada']).map((id) => ({ id })),
      ),
    };
    const worker = await withEnvironment(
      overrides,
      () => new JobberOutboundWorker(prisma as unknown as PrismaService, { request: options.request } as unknown as JobberClient),
    );
    const result = await withEnvironment(overrides, () => worker.run('org-1'));
    const marks = [...prisma.jobberOutboundTask.update.mock.calls, ...prisma.jobberOutboundTask.updateMany.mock.calls].map(
      (call) => (call[0] as { data: Record<string, unknown> }).data,
    );
    return { prisma, result, marks };
  };
  const WHOLE_DAY = { date: '2026-12-18', timezone: 'America/Chicago' };

  it('puts the job’s visit with no day on the work order’s day, with its technician, and makes nothing', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-noday', isComplete: false, startAt: null }))
      .mockResolvedValueOnce({ visitEditSchedule: { userErrors: [] } })
      .mockResolvedValueOnce({ visitEditAssignedUsers: { userErrors: [] } });
    const { result, marks, prisma } = await build({}, { request });

    expect(result).toMatchObject({ processed: 1, sent: 1, failed: 0, abandoned: 0 });
    // One read of the job, then two edits: three calls to Jobber, and no create.
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[0]![2]).toEqual({ id: 'job-1' });
    expect(request.mock.calls[1]![1]).toContain('visitEditSchedule');
    expect(request.mock.calls[1]![2]).toEqual({ id: 'v-noday', input: { startAt: WHOLE_DAY, endAt: WHOLE_DAY } });
    expect(request.mock.calls[2]![1]).toContain('visitEditAssignedUsers');
    expect(request.mock.calls[2]![2]).toEqual({ visitId: 'v-noday', input: { assignedUserIds: ['jobber-ada'] } });
    // The visit is written on the task before it is edited, and the task ends sent.
    expect(marks[0]).toEqual({ jobberVisitId: 'v-noday', jobberJobId: 'job-1' });
    expect(marks).toContainEqual(expect.objectContaining({ status: JobberOutboundStatus.SENT }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'WORK_ORDER_SENT_TO_JOBBER',
        entityId: 'order-1',
        actorUserId: 'user-1',
        metadata: { jobberJobId: 'job-1', jobberVisitId: 'v-noday', madeVisit: false, madeJob: false, scheduledOn: '2026-12-18', jobberUserId: 'jobber-ada' },
      }),
    });
  });

  it('makes a visit, named as the job, when the job has none still to do, and notifies nobody', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-done', isComplete: true, startAt: '2026-12-01T15:00:00Z' }))
      .mockResolvedValueOnce({ visitCreate: { userErrors: [], createdVisits: [{ id: 'v-new' }] } });
    const { result, marks } = await build({}, { request });

    expect(result).toMatchObject({ sent: 1 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]![1]).toContain('visitCreate');
    expect(request.mock.calls[1]![2]).toEqual({
      jobId: 'job-1',
      input: {
        visits: [
          {
            title: 'General Maintenance - #900',
            schedule: { startAt: WHOLE_DAY, endAt: WHOLE_DAY, notifyTeam: false, teamMemberIdsToAssign: ['jobber-ada'] },
          },
        ],
      },
    });
    expect(marks).toContainEqual({ jobberVisitId: 'v-new', jobberJobId: 'job-1' });
  });

  // The office, 2026-12-21, of work order 45050 on a technician's day and "Not booked in Jobber":
  // "why this one not on jobber? when user try to create a job here, or edit and reassign".
  describe('for a work order the maintenance app made no Jobber job for', () => {
    const NO_JOB = {
      ...ORDER,
      jobberJobId: null,
      propertywareBuildingId: 'building-1',
      propertywareUnitId: null,
      propertywareBuilding: { name: '12 Sample St', addressLine1: '12 Sample St' },
      workOrderImports: [
        {
          payload: {
            idempotency_key: 'k',
            source_system: 'tx-maintenance',
            work_order: {
              id: 1,
              number: 90001,
              is_crystal_creek: false,
              is_emergency: false,
              category: 'General Maintenance',
              description: 'Kitchen sink drips under the cabinet',
              zone: 'Zone 4',
              jobber: { job_gid: null, web_uri: null },
            },
            property: { propertyware_building_id: 'pw-1' },
            tenants: [],
            vendors: [],
          },
        },
      ],
    };
    const LINK = [{ jobberPropertyId: 'property-1', jobberAddress: '12 Sample St', propertywareUnitId: null, lastUsedAt: null }];

    it('makes the job on the linked Jobber property, named as the maintenance app names its jobs, then its visit', async () => {
      const request = jest
        .fn()
        .mockResolvedValueOnce({ jobCreate: { userErrors: [], job: { id: 'job-new' } } })
        .mockResolvedValueOnce({ job: { title: '12 Sample St - Zone 4 - General Maintenance - #90001', visits: { nodes: [] } } })
        .mockResolvedValueOnce({ visitCreate: { userErrors: [], createdVisits: [{ id: 'v-new' }] } });
      const { result, marks, prisma } = await build({}, { request, order: NO_JOB, links: LINK, row: { jobberJobId: null as never } });

      expect(result).toMatchObject({ sent: 1, failed: 0 });
      // One job made, one read of it, one visit made: three calls to Jobber.
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[0]![1]).toContain('jobCreate');
      expect(request.mock.calls[0]![2]).toEqual({
        input: {
          propertyId: 'property-1',
          title: '12 Sample St - Zone 4 - General Maintenance - #90001',
          invoicing: { invoicingType: 'FIXED_PRICE', invoicingSchedule: 'ON_COMPLETION' },
        },
      });
      expect(request.mock.calls[2]![2]).toEqual({
        jobId: 'job-new',
        input: {
          visits: [
            {
              title: '12 Sample St - Zone 4 - General Maintenance - #90001',
              instructions: 'Kitchen sink drips under the cabinet',
              schedule: { startAt: WHOLE_DAY, endAt: WHOLE_DAY, notifyTeam: false, teamMemberIdsToAssign: ['jobber-ada'] },
            },
          ],
        },
      });
      // Marked before it is asked for, kept the moment Jobber answers, and named on the work order.
      expect(marks[0]).toEqual({ jobCreateUnansweredAt: expect.any(Date) });
      expect(marks).toContainEqual({ jobberJobId: 'job-new', jobCreateUnansweredAt: null });
      expect(prisma.inspection.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', organizationId: 'org-1', jobberJobId: null },
        data: { jobberJobId: 'job-new' },
      });
      const audits = prisma.auditLog.create.mock.calls.map((call) => (call[0] as { data: { action: string } }).data.action);
      expect(audits).toEqual(['WORK_ORDER_JOB_MADE_IN_JOBBER', 'WORK_ORDER_SENT_TO_JOBBER']);
    });

    it('makes nothing, and says why, when the property is not linked to one in Jobber', async () => {
      const request = jest.fn();
      const { result, marks } = await build({}, { request, order: NO_JOB, links: [], row: { jobberJobId: null as never } });

      expect(request).not.toHaveBeenCalled();
      expect(result.sent).toBe(0);
      expect(marks).toContainEqual(expect.objectContaining({ lastError: expect.stringContaining('not linked to a Jobber property') }));
    });

    it('makes no job for a work order nobody is on: there is nothing in Jobber to change', async () => {
      const request = jest.fn();
      const { result } = await build({}, { request, order: { ...NO_JOB, assignments: [] }, links: LINK, row: { jobberJobId: null as never } });

      expect(request).not.toHaveBeenCalled();
      expect(result).toMatchObject({ failed: 0, abandoned: 0 });
    });

    it('finishes on the job an earlier try made, and never makes a second', async () => {
      const request = jest
        .fn()
        .mockResolvedValueOnce({ job: { title: '12 Sample St - #90001', visits: { nodes: [] } } })
        .mockResolvedValueOnce({ visitCreate: { userErrors: [], createdVisits: [{ id: 'v-new' }] } });
      const { result, prisma } = await build({}, { request, order: NO_JOB, links: LINK, row: { jobberJobId: 'job-new' } });

      expect(result).toMatchObject({ sent: 1 });
      expect(request.mock.calls.map((call) => call[1] as string).some((query) => query.includes('jobCreate'))).toBe(false);
      expect(prisma.inspection.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { jobberJobId: 'job-new' } }));
    });
  });

  it('a try again after a failure half way edits the visit it made, and never makes a second', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-new', isComplete: false, startAt: '2026-12-18T06:00:00Z' }))
      .mockResolvedValueOnce({ visitEditSchedule: { userErrors: [] } })
      .mockResolvedValueOnce({ visitEditAssignedUsers: { userErrors: [] } });
    const { result } = await build({}, { request, row: { jobberVisitId: 'v-new', attempts: 1 } });

    expect(result).toMatchObject({ sent: 1 });
    expect(request.mock.calls.map((call) => call[1] as string).some((query) => query.includes('visitCreate'))).toBe(false);
    expect(request.mock.calls[1]![2]).toMatchObject({ id: 'v-new' });
  });

  it('sends the day with nobody on it when Jobber has no user with the technician’s email', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-noday', isComplete: false, startAt: null }))
      .mockResolvedValueOnce({ visitEditSchedule: { userErrors: [] } })
      .mockResolvedValueOnce({ visitEditAssignedUsers: { userErrors: [] } });
    const { result } = await build({}, { request, jobberUsers: [] });
    expect(result).toMatchObject({ sent: 1 });
    expect(request.mock.calls[2]![2]).toEqual({ visitId: 'v-noday', input: { assignedUserIds: [] } });
  });

  it('keeps Jobber’s own words when it refuses, and tries again later', async () => {
    const request = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-noday', isComplete: false, startAt: null }))
      .mockResolvedValueOnce({ visitEditSchedule: { userErrors: [{ message: 'Start must be before end' }] } });
    const { result, marks } = await build({}, { request });
    expect(result).toMatchObject({ sent: 0, failed: 1 });
    expect(marks).toContainEqual(
      expect.objectContaining({ status: JobberOutboundStatus.FAILED, lastError: 'Jobber refused it: Start must be before end' }),
    );
    // Not given a person once the day was refused.
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('while the live test names people, sends only their work and says why for anybody else, at once', async () => {
    const request = jest.fn();
    const refused = await build({ JOBBER_SCHEDULE_EDITS_LIVE_ONLY: 'jobber-zoe' }, { request });
    expect(refused.result).toMatchObject({ sent: 0, abandoned: 1 });
    expect(refused.marks).toContainEqual(expect.objectContaining({ status: JobberOutboundStatus.ABANDONED, lastError: WORK_ORDER_GUARDED }));
    expect(request).not.toHaveBeenCalled();

    const allowed = jest
      .fn()
      .mockResolvedValueOnce(job({ id: 'v-noday', isComplete: false, startAt: null }))
      .mockResolvedValueOnce({ visitEditSchedule: { userErrors: [] } })
      .mockResolvedValueOnce({ visitEditAssignedUsers: { userErrors: [] } });
    await expect(build({ JOBBER_SCHEDULE_EDITS_LIVE_ONLY: 'ada@example.com' }, { request: allowed })).resolves.toMatchObject({
      result: { sent: 1 },
    });
  });

  it('leaves the task waiting, and asks Jobber nothing, while sending from the Schedule is switched off', async () => {
    const request = jest.fn();
    for (const off of [{ JOBBER_SCHEDULE_EDITS: 'test' }, { JOBBER_BOOKING_ENABLED: 'false' }, { JOBBER_SYNC_ENABLED: 'false' }]) {
      const { result } = await build(off, { request });
      expect(result).toMatchObject({ processed: 0 });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('owes nothing for a work order finished or cancelled since, and gives up on one whose job Jobber no longer has', async () => {
    const request = jest.fn();
    for (const status of [InspectionStatus.CANCELLED, InspectionStatus.TECHNICIAN_SUBMITTED]) {
      const { result } = await build({}, { request, order: { ...ORDER, status } });
      expect(result).toMatchObject({ sent: 1 });
    }
    expect(request).not.toHaveBeenCalled();

    const gone = jest.fn().mockResolvedValueOnce({ job: null });
    const { result, marks } = await build({}, { request: gone });
    expect(result).toMatchObject({ abandoned: 1 });
    expect(marks).toContainEqual(expect.objectContaining({ lastError: "Jobber no longer has this work order's job." }));
    expect(gone).toHaveBeenCalledTimes(1);
  });
});

describe('how a work order with no Jobber visit reads on its day', () => {
  const NOW = new Date('2026-12-18T15:00:00.000Z');
  const order = (jobberSend: DayInspection['jobberSend'], more: Partial<DayInspection> = {}): DayInspection => ({
    id: 'order-1',
    status: 'SCHEDULED',
    inspectionType: 'MAINTENANCE',
    scheduledStartAt: null,
    jobberVisitId: null,
    property: '1 Sample Ln',
    technician: { id: 'tech-ada', displayName: 'Ada Lane', email: 'ada@example.com' },
    waitingKinds: [],
    hasJobberJob: true,
    jobberSend,
    ...more,
  });
  const read = (inspection: DayInspection) =>
    compareJobberDay({
      date: '2026-12-18',
      inspections: [inspection],
      visits: [],
      linkedElsewhere: new Map(),
      technicians: [{ id: 'tech-ada', displayName: 'Ada Lane', email: 'ada@example.com' }],
      connection: { connected: true, lastSyncCompletedAt: NOW, lastCompletedSyncStartedAt: NOW },
      pushesEnabled: true,
      now: NOW,
    } as Parameters<typeof compareJobberDay>[0]).rows[0]!;

  it('is on its way while queued, and just gone once sent: nothing is asked of anybody', () => {
    expect(read(order({ status: 'PENDING', lastError: null, sentAt: null }))).toMatchObject({
      state: 'SENDING_TO_JOBBER',
      differences: ['Being sent to Jobber'],
      canSendToJobber: false,
    });
    expect(read(order({ status: 'SENT', lastError: null, sentAt: new Date(NOW.getTime() - 5 * 60_000) }))).toMatchObject({
      state: 'SENDING_TO_JOBBER',
      canSendToJobber: false,
    });
    expect(read(order({ status: 'FAILED', lastError: 'Jobber refused it: busy', sentAt: null })).differences[0]).toContain(
      'being tried again: Jobber refused it: busy',
    );
  });

  it('says Jobber’s reason when the send was given up, and offers to send it again', () => {
    expect(read(order({ status: 'ABANDONED', lastError: 'Jobber refused it: no such user', sentAt: null }))).toMatchObject({
      state: 'NOT_SENT_TO_JOBBER',
      differences: ['Not sent to Jobber: Jobber refused it: no such user'],
      canSendToJobber: true,
    });
  });

  it('is "Not booked in Jobber", with the send offered, for one assigned before sends, or sent an hour ago and never read back', () => {
    expect(read(order(null))).toMatchObject({ state: 'NOT_IN_JOBBER', canSendToJobber: true });
    expect(read(order({ status: 'SENT', lastError: null, sentAt: new Date(NOW.getTime() - 61 * 60_000) }))).toMatchObject({
      state: 'NOT_IN_JOBBER',
      canSendToJobber: true,
    });
    // A job made in this app has no Jobber job: nothing to send, as before.
    expect(read(order(null, { hasJobberJob: false }))).toMatchObject({ state: 'NOT_IN_JOBBER', canSendToJobber: false });
  });
});
