import { JobberOutboundKind, JobberOutboundStatus, Prisma } from '@prisma/client';

import { businessClockTime, businessInstant } from '../src/common/business-day';
import type { PrismaService } from '../src/common/prisma.service';
import type { JobberClient } from '../src/integrations/jobber/jobber.client';
import { requestVisitPush } from '../src/integrations/jobber/jobber.outbound';
import type { JobberVisit } from '../src/integrations/jobber/jobber.schemas';
import { JobberOutboundWorker } from '../src/workers/jobber-sync/jobber-outbound.worker';
import {
  jobberChangedSince,
  JobberSyncWorker,
  type JobberSyncResult,
} from '../src/workers/jobber-sync/jobber-sync.worker';
import { rescheduleRequestDelegate } from './support/reschedule-request-mock';

/**
 * Edits made in the console to a visit Jobber already has: a new day, a new
 * technician, new Details, a cancellation. People and ids invented.
 */

const jobberEnvironment = {
  JOBBER_CLIENT_ID: 'client-id',
  JOBBER_CLIENT_SECRET: 'client-secret',
  JOBBER_API_VERSION: '2025-01-20',
  JOBBER_OAUTH_REDIRECT_URI: 'https://backend.example.com/api/v1/integrations/jobber/oauth/callback',
};

const withEnvironment = <T>(overrides: Record<string, string | undefined>, build: () => T): T => {
  const previous = { ...process.env };
  Object.assign(process.env, jobberEnvironment, overrides);
  try {
    return build();
  } finally {
    process.env = previous;
  }
};

/** Console edits reach Jobber, as they must for the two to stay in step. */
const PUSHES_ON = { JOBBER_PUSH_EDITS_ENABLED: 'true' };
const PUSHES_OFF = { JOBBER_PUSH_EDITS_ENABLED: 'false', JOBBER_BOOKING_ENABLED: 'false' };

const READ_AT = new Date('2026-09-15T12:00:00.000Z');

const editTask = (kind: JobberOutboundKind, overrides: Record<string, unknown> = {}) => ({
  id: 'task-1',
  inspectionId: 'inspection-1',
  kind,
  jobberVisitId: 'visit-9',
  jobberJobId: 'job-9',
  createdById: 'coordinator-1',
  servicesNoteSentAt: null,
  jobTitle: null,
  attempts: 0,
  nextAttemptAt: READ_AT,
  ...overrides,
});

function build({
  task,
  inspection = {},
  assignment = { technician: { email: 'tech@example.com' } },
  jobberUsers = [{ id: 'jobber-user-7' }],
  otherVisitsOnJob = 0,
  otherKindOnJob = 0,
  environment = { JOBBER_BOOKING_ENABLED: 'true' },
  response = {},
}: {
  task: ReturnType<typeof editTask>;
  inspection?: Record<string, unknown>;
  assignment?: { technician: { email: string } } | null;
  jobberUsers?: { id: string }[];
  otherVisitsOnJob?: number;
  /** Inspections here on the same Jobber job still of the other move kind. */
  otherKindOnJob?: number;
  environment?: Record<string, string | undefined>;
  response?: Record<string, unknown>;
}) {
  const prisma = {
    jobberOutboundTask: {
      findMany: jest.fn().mockResolvedValue([task]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    inspection: {
      findFirst: jest.fn().mockResolvedValue({
        scheduledAt: new Date('2026-09-22T00:00:00.000Z'),
        scheduledStartAt: null,
        scheduledEndAt: null,
        jobberVisitTitle: '100 Main St - Zone 3 - Move in Inspection',
        jobberVisitDetails: 'Completion Instruction',
        id: 'inspection-1',
        ...inspection,
      }),
      count: jest.fn().mockResolvedValue(otherKindOnJob),
    },
    inspectionAssignment: { findFirst: jest.fn().mockResolvedValue(assignment) },
    jobberVisitImport: { count: jest.fn().mockResolvedValue(otherVisitsOnJob) },
    $queryRaw: jest.fn().mockResolvedValue(jobberUsers),
  };
  const request = jest.fn().mockResolvedValue(response);
  const worker = withEnvironment(
    environment,
    () => new JobberOutboundWorker(prisma as unknown as PrismaService, { request } as unknown as JobberClient),
  );
  return { worker, prisma, request };
}

describe('pushing a console edit to Jobber', () => {
  it('moves a whole-day visit to the new day', async () => {
    const { worker, request } = build({
      task: editTask(JobberOutboundKind.VISIT_RESCHEDULE),
      response: { visitEditSchedule: { userErrors: [] } },
    });

    await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
    expect(request.mock.calls[0][2]).toEqual({
      id: 'visit-9',
      input: {
        startAt: { date: '2026-09-22', timezone: 'America/Chicago' },
        endAt: { date: '2026-09-22', timezone: 'America/Chicago' },
      },
    });
  });

  it('keeps the Texas clock time of a visit that had one', async () => {
    const { worker, request } = build({
      task: editTask(JobberOutboundKind.VISIT_RESCHEDULE),
      inspection: {
        // 9:00 to 10:30 in the morning in Texas (CDT), on the 22nd.
        scheduledStartAt: new Date('2026-09-22T14:00:00.000Z'),
        scheduledEndAt: new Date('2026-09-22T15:30:00.000Z'),
      },
      response: { visitEditSchedule: { userErrors: [] } },
    });

    await worker.run('org-1');
    expect(request.mock.calls[0][2].input).toEqual({
      startAt: { date: '2026-09-22', time: '09:00:00', timezone: 'America/Chicago' },
      endAt: { date: '2026-09-22', time: '10:30:00', timezone: 'America/Chicago' },
    });
  });

  it('puts the current technician on the visit by the Jobber id their email has', async () => {
    const { worker, request } = build({
      task: editTask(JobberOutboundKind.VISIT_ASSIGN),
      response: { visitEditAssignedUsers: { userErrors: [] } },
    });
    await worker.run('org-1');
    expect(request.mock.calls[0][2]).toEqual({ visitId: 'visit-9', input: { assignedUserIds: ['jobber-user-7'] } });
  });

  it('leaves the visit unassigned in Jobber when nobody, or nobody Jobber knows, is on it', async () => {
    const unknown = build({
      task: editTask(JobberOutboundKind.VISIT_ASSIGN),
      jobberUsers: [],
      response: { visitEditAssignedUsers: { userErrors: [] } },
    });
    await unknown.worker.run('org-1');
    expect(unknown.request.mock.calls[0][2].input).toEqual({ assignedUserIds: [] });

    const nobody = build({
      task: editTask(JobberOutboundKind.VISIT_ASSIGN),
      assignment: null,
      response: { visitEditAssignedUsers: { userErrors: [] } },
    });
    await nobody.worker.run('org-1');
    expect(nobody.request.mock.calls[0][2].input).toEqual({ assignedUserIds: [] });
    expect(nobody.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('writes the edited title and Details onto the visit', async () => {
    const { worker, request } = build({
      task: editTask(JobberOutboundKind.VISIT_EDIT),
      response: { visitEdit: { userErrors: [] } },
    });
    await worker.run('org-1');
    expect(request.mock.calls[0][2]).toEqual({
      id: 'visit-9',
      attributes: { title: '100 Main St - Zone 3 - Move in Inspection', instructions: 'Completion Instruction' },
    });
  });

  const jobVisits = (nodes: { id: string; isComplete: boolean }[], hasNextPage = false) => ({
    job: { visits: { nodes, pageInfo: { hasNextPage } } },
  });

  it("closes a cancelled inspection's job and removes its open visit, when it is the job's only open one", async () => {
    const { worker, request } = build({ task: editTask(JobberOutboundKind.VISIT_CANCEL) });
    request
      .mockResolvedValueOnce(jobVisits([{ id: 'visit-9', isComplete: false }, { id: 'visit-1', isComplete: true }]))
      .mockResolvedValueOnce({ jobClose: { userErrors: [] } });

    await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
    expect(request.mock.calls[0][2]).toEqual({ id: 'job-9' });
    expect(request.mock.calls[1][1]).toContain('jobClose');
    expect(request.mock.calls[1][2]).toEqual({ jobId: 'job-9', input: { modifyIncompleteVisitsBy: 'DESTROY_ALL' } });
  });

  it('deletes only the visit when Jobber shows other open visits on the job', async () => {
    const { worker, request } = build({ task: editTask(JobberOutboundKind.VISIT_CANCEL) });
    request
      .mockResolvedValueOnce(jobVisits([{ id: 'visit-9', isComplete: false }, { id: 'visit-10', isComplete: false }]))
      .mockResolvedValueOnce({ visitDelete: { userErrors: [] } });

    await worker.run('org-1');
    expect(request.mock.calls[1][1]).toContain('visitDelete');
    expect(request.mock.calls[1][2]).toEqual({ visitIds: ['visit-9'] });
  });

  it('takes the visit off Jobber after its inspection was deleted in the console', async () => {
    // Queued with no inspection, which the delete removed (2026-10-01).
    const { worker, request, prisma } = build({ task: editTask(JobberOutboundKind.VISIT_CANCEL, { inspectionId: null }) });
    request
      .mockResolvedValueOnce(jobVisits([{ id: 'visit-9', isComplete: false }]))
      .mockResolvedValueOnce({ jobClose: { userErrors: [] } });

    await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
    expect(request.mock.calls[1][2]).toEqual({ jobId: 'job-9', input: { modifyIncompleteVisitsBy: 'DESTROY_ALL' } });
    expect(prisma.inspection.findFirst).not.toHaveBeenCalled();
  });

  it('deletes only the visit when the job has more visits than one page shows', async () => {
    const { worker, request } = build({ task: editTask(JobberOutboundKind.VISIT_CANCEL) });
    request
      .mockResolvedValueOnce(jobVisits([{ id: 'visit-9', isComplete: false }], true))
      .mockResolvedValueOnce({ visitDelete: { userErrors: [] } });

    await worker.run('org-1');
    expect(request.mock.calls[1][1]).toContain('visitDelete');
  });

  describe('a benefit-package visit unpublished before Jobber had made it (2026-12-24)', () => {
    /** Its job is all there is: no visit was ever made on it. */
    const bareJob = editTask(JobberOutboundKind.VISIT_CANCEL, { inspectionId: null, jobberVisitId: null });

    it('closes the job made for it', async () => {
      const { worker, request } = build({ task: bareJob });
      request.mockResolvedValueOnce(jobVisits([])).mockResolvedValueOnce({ jobClose: { userErrors: [] } });

      await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
      expect(request.mock.calls[1][1]).toContain('jobClose');
      expect(request.mock.calls[1][2]).toEqual({ jobId: 'job-9', input: { modifyIncompleteVisitsBy: 'DESTROY_ALL' } });
    });

    it.each([
      ['has other work open on it', jobVisits([{ id: 'visit-of-somebody', isComplete: false }])],
      ['is not in Jobber any more', { job: null }],
    ])('leaves the job alone when it %s', async (_when, answer) => {
      const { worker, request } = build({ task: bareJob });
      request.mockResolvedValueOnce(answer);

      await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1, failed: 0 });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  it('does not ask for a visit Jobber no longer lists on a job with other work', async () => {
    const { worker, request } = build({ task: editTask(JobberOutboundKind.VISIT_CANCEL, { inspectionId: null }) });
    request.mockResolvedValueOnce(jobVisits([{ id: 'visit-10', isComplete: false }]));

    await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('goes on to the next change when one was taken back while the run was on its way to it', async () => {
    const taken = editTask(JobberOutboundKind.TBP_JOB_UNSCHEDULED, { id: 'task-taken', inspectionId: null, tbpStopId: null });
    const { worker, prisma, request } = build({ task: taken });
    prisma.jobberOutboundTask.findMany.mockResolvedValueOnce([
      taken,
      editTask(JobberOutboundKind.VISIT_CANCEL, { inspectionId: null }),
    ]);
    // Its row went with the unpublishing: there is nothing to write the outcome on.
    prisma.jobberOutboundTask.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('No record was found for an update.', { code: 'P2025', clientVersion: 'test' }),
    );
    request
      .mockResolvedValueOnce(jobVisits([{ id: 'visit-9', isComplete: false }]))
      .mockResolvedValueOnce({ jobClose: { userErrors: [] } });

    await expect(worker.run('org-1')).resolves.toMatchObject({ processed: 2, sent: 1 });
  });

  it('marks an edit sent only if the office has not edited again while it was going', async () => {
    const { worker, prisma } = build({
      task: editTask(JobberOutboundKind.VISIT_EDIT),
      response: { visitEdit: { userErrors: [] } },
    });
    // The re-arm moved attempts and nextAttemptAt, so nothing matches.
    prisma.jobberOutboundTask.updateMany.mockResolvedValue({ count: 0 });

    await worker.run('org-1');
    expect(prisma.jobberOutboundTask.update).not.toHaveBeenCalled();
    expect(prisma.jobberOutboundTask.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', attempts: 0, nextAttemptAt: READ_AT },
      data: expect.objectContaining({ status: JobberOutboundStatus.SENT }),
    });
  });

  it('fails and retries when Jobber refuses the change inside a 200', async () => {
    const { worker, prisma } = build({
      task: editTask(JobberOutboundKind.VISIT_RESCHEDULE),
      response: { visitEditSchedule: { userErrors: [{ message: 'Visit is complete', path: [] }] } },
    });
    await expect(worker.run('org-1')).resolves.toMatchObject({ failed: 1 });
    expect(prisma.jobberOutboundTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: JobberOutboundStatus.FAILED }) }),
    );
  });

  describe("the job's title after a change of type (2026-12-17)", () => {
    const encodedId = { kind: 'NON_NULL', name: null, ofType: { kind: 'SCALAR', name: 'EncodedId' } };
    /** What Jobber's schema answers about `jobEdit`, here as the mutation is believed to be. */
    const schemaWith = (inputFields: string[]) => [
      {
        __type: {
          fields: [
            { name: 'visitEdit', args: [], type: { kind: 'OBJECT', name: 'VisitEditPayload' } },
            {
              name: 'jobEdit',
              args: [
                { name: 'jobId', type: encodedId },
                { name: 'input', type: { kind: 'NON_NULL', name: null, ofType: { kind: 'INPUT_OBJECT', name: 'JobEditAttributes' } } },
              ],
              type: { kind: 'NON_NULL', name: null, ofType: { kind: 'OBJECT', name: 'JobEditPayload' } },
            },
          ],
        },
      },
      {
        input: { inputFields: inputFields.map((name) => ({ name })) },
        payload: { fields: [{ name: 'job' }, { name: 'userErrors' }] },
      },
    ];
    const moveOut = { inspection: { inspectionType: 'MOVE_OUT' } };

    it("reads the job's title from Jobber and swaps only the kind's words, with the mutation Jobber's schema describes", async () => {
      const { worker, request, prisma } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut });
      const [root, shape] = schemaWith(['title', 'instructions']);
      request
        .mockResolvedValueOnce({ job: { title: 'Zone 2 - Move in inspection' } })
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce(shape)
        .mockResolvedValueOnce({ jobEdit: { userErrors: [] } });

      await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
      expect(request.mock.calls[0][2]).toEqual({ id: 'job-9' });
      expect(request.mock.calls[2][1]).toContain('__type(name: "JobEditAttributes")');
      const [, mutation, variables] = request.mock.calls[3];
      expect(mutation).toContain('mutation EditJobTitle($jobId: EncodedId!, $input: JobEditAttributes!)');
      expect(mutation).toContain('jobEdit(jobId: $jobId, input: $input)');
      expect(variables).toEqual({ jobId: 'job-9', input: { title: 'Zone 2 - Move out inspection' } });
      // Only another move kind on the same job holds it back; cancelled ones do not count.
      expect(prisma.inspection.count.mock.calls[0][0].where).toEqual({
        organizationId: 'org-1',
        jobberJobId: 'job-9',
        id: { not: 'inspection-1' },
        status: { not: 'CANCELLED' },
        inspectionType: { in: ['MOVE_IN', 'MOVE_OUT'], not: 'MOVE_OUT' },
      });
    });

    it('sends nothing when the job already names the kind, or names neither', async () => {
      for (const title of ['Zone 2 - Move out inspection', 'Unit B walkthrough']) {
        const { worker, request } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut });
        request.mockResolvedValueOnce({ job: { title } });
        await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
        expect(request).toHaveBeenCalledTimes(1);
      }
    });

    it('leaves the title alone while another inspection here on the job is still the other kind', async () => {
      const { worker, request } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut, otherKindOnJob: 1 });
      await expect(worker.run('org-1')).resolves.toMatchObject({ sent: 1 });
      expect(request).not.toHaveBeenCalled();
    });

    it("never sends a guess: gives up at once, in words, when Jobber's jobEdit takes no title", async () => {
      const { worker, request, prisma } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut });
      const [root, shape] = schemaWith(['instructions']);
      request
        .mockResolvedValueOnce({ job: { title: 'Zone 2 - Move in inspection' } })
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce(shape);

      await expect(worker.run('org-1')).resolves.toMatchObject({ abandoned: 1, sent: 0 });
      expect(request).toHaveBeenCalledTimes(3);
      expect(prisma.jobberOutboundTask.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: JobberOutboundStatus.ABANDONED,
            lastError: "Jobber's job title could not be changed from here: JobEditAttributes has no title.",
          }),
        }),
      );
    });

    it("gives up the same way when Jobber's schema has no jobEdit", async () => {
      const { worker, request } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut });
      request
        .mockResolvedValueOnce({ job: { title: 'Zone 2 - Move in inspection' } })
        .mockResolvedValueOnce({ __type: { fields: [{ name: 'visitEdit', args: [], type: { kind: 'OBJECT', name: 'X' } }] } });
      await expect(worker.run('org-1')).resolves.toMatchObject({ abandoned: 1 });
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('retries when Jobber refuses the rename inside a 200', async () => {
      const { worker, request } = build({ task: editTask(JobberOutboundKind.JOB_TITLE_EDIT), ...moveOut });
      const [root, shape] = schemaWith(['title']);
      request
        .mockResolvedValueOnce({ job: { title: 'Zone 2 - Move in inspection' } })
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce(shape)
        .mockResolvedValueOnce({ jobEdit: { userErrors: [{ message: 'Job is closed', path: [] }] } });
      await expect(worker.run('org-1')).resolves.toMatchObject({ failed: 1 });
    });
  });

  it('holds every edit back while pushing edits is switched off', async () => {
    const { worker, prisma } = build({
      task: editTask(JobberOutboundKind.VISIT_EDIT),
      environment: { JOBBER_BOOKING_ENABLED: 'true', JOBBER_PUSH_EDITS_ENABLED: 'false' },
    });
    prisma.jobberOutboundTask.findMany.mockResolvedValue([]);
    await worker.run('org-1');
    expect(prisma.jobberOutboundTask.findMany.mock.calls[0][0].where.kind.notIn).toEqual(
      expect.arrayContaining([
        JobberOutboundKind.VISIT_RESCHEDULE,
        JobberOutboundKind.VISIT_ASSIGN,
        JobberOutboundKind.VISIT_EDIT,
        JobberOutboundKind.VISIT_CANCEL,
        JobberOutboundKind.JOB_TITLE_EDIT,
      ]),
    );
  });
});

describe('queueing a console edit', () => {
  const client = (visit: { jobberVisitId: string | null; jobberJobId: string | null } | null) => ({
    inspection: { findFirst: jest.fn().mockResolvedValue(visit) },
    jobberOutboundTask: { upsert: jest.fn().mockResolvedValue({ id: 'task-1' }) },
  });

  it('re-arms the one task of its kind, so the latest edit is what goes', async () => {
    const tx = client({ jobberVisitId: 'visit-9', jobberJobId: 'job-9' });
    await requestVisitPush(tx as never, {
      organizationId: 'org-1',
      inspectionId: 'inspection-1',
      kind: JobberOutboundKind.VISIT_RESCHEDULE,
      requestedById: 'coordinator-1',
    });

    const [[call]] = tx.jobberOutboundTask.upsert.mock.calls;
    expect(call.where).toEqual({
      organizationId_inspectionId_kind: {
        organizationId: 'org-1',
        inspectionId: 'inspection-1',
        kind: JobberOutboundKind.VISIT_RESCHEDULE,
      },
    });
    expect(call.update).toMatchObject({
      status: JobberOutboundStatus.PENDING,
      attempts: 0,
      lastError: null,
      sentAt: null,
      jobberVisitId: 'visit-9',
    });
  });

  it('queues nothing for an inspection with no Jobber visit', async () => {
    const tx = client({ jobberVisitId: null, jobberJobId: null });
    await expect(
      requestVisitPush(tx as never, {
        organizationId: 'org-1',
        inspectionId: 'inspection-1',
        kind: JobberOutboundKind.VISIT_EDIT,
        requestedById: 'coordinator-1',
      }),
    ).resolves.toBeNull();
    expect(tx.jobberOutboundTask.upsert).not.toHaveBeenCalled();
  });
});

describe('the sync while a console edit is on its way to Jobber', () => {
  const result = (): JobberSyncResult => ({
    correlationId: 'c1',
    visitsSeen: 1,
    imported: 0,
    rescheduled: 0,
    unmatched: 0,
    rejected: 0,
    alreadyComplete: 0,
    notSynced: 0,
    assigned: 0,
    completedFromJobber: 0,
    withdrawn: 0,
    skipped: 0,
    truncated: false,
  });

  function syncWith(waiting: JobberOutboundKind[], environment: Record<string, string | undefined> = PUSHES_ON) {
    const tx = {
      jobberOutboundTask: { deleteMany: jest.fn().mockResolvedValue({ count: waiting.length }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      rescheduleRequest: rescheduleRequestDelegate(),
      inspection: { update: jest.fn().mockResolvedValue({}) },
      tbpQuarterPlanStop: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const prisma = {
      jobberOutboundTask: {
        findMany: jest.fn().mockResolvedValue(waiting.map((kind, index) => ({ id: `task-${index}`, kind }))),
      },
      inspection: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'inspection-1',
          status: 'SCHEDULED',
          startedAt: null,
          // Moved to the 22nd in the console; Jobber still says the 16th.
          scheduledAt: new Date('2026-09-22T00:00:00Z'),
          scheduledStartAt: null,
          scheduledEndAt: null,
          jobberVisitTitle: 'Edited title',
          jobberVisitDetails: 'Edited details',
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    };
    const worker = withEnvironment(
      environment,
      () => new JobberSyncWorker(prisma as never, {} as never, {} as never),
    ) as unknown as {
      applyAssignment: jest.Mock;
      completeFromJobber: jest.Mock;
      applyChanges: (
        organizationId: string,
        visit: JobberVisit,
        inspectionId: string,
        result: JobberSyncResult,
        stored?: { payload?: unknown; failureCode?: string | null },
      ) => Promise<void>;
    };
    worker.applyAssignment = jest.fn().mockResolvedValue(undefined);
    worker.completeFromJobber = jest.fn().mockResolvedValue(undefined);
    return { worker, prisma, tx };
  }

  const jobberCopy = {
    id: 'visit-9',
    title: 'Old title',
    instructions: 'Old details',
    startAt: '2026-09-16T05:00:00Z',
    endAt: '2026-09-17T04:59:59Z',
    assignedUsers: { nodes: [{ id: 'jobber-user-7' }] },
  } as unknown as JobberVisit;
  /** What the last sync stored: the same copy, so nothing changed in Jobber since. */
  const unchanged = { payload: { ...jobberCopy } };

  it("keeps the console's day, technician and Details until they have gone", async () => {
    const { worker, prisma } = syncWith([
      JobberOutboundKind.VISIT_RESCHEDULE,
      JobberOutboundKind.VISIT_ASSIGN,
      JobberOutboundKind.VISIT_EDIT,
    ]);

    await worker.applyChanges('org-1', jobberCopy, 'inspection-1', result(), unchanged);

    expect(worker.applyAssignment).not.toHaveBeenCalled();
    expect(prisma.inspection.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.jobberOutboundTask.findMany.mock.calls[0][0].where.status).toEqual({
      in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED],
    });
  });

  it('keeps holding when there is no stored copy to tell a change in Jobber by', async () => {
    const { worker, prisma } = syncWith([JobberOutboundKind.VISIT_RESCHEDULE]);

    await worker.applyChanges('org-1', jobberCopy, 'inspection-1', result());

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("goes back to Jobber's copy once nothing is waiting", async () => {
    const { worker, prisma, tx } = syncWith([]);

    await worker.applyChanges('org-1', jobberCopy, 'inspection-1', result(), unchanged);

    expect(worker.applyAssignment).toHaveBeenCalled();
    expect(prisma.inspection.updateMany).toHaveBeenCalled();
    expect(tx.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scheduledAt: new Date('2026-09-16T00:00:00Z') }) }),
    );
  });

  it("lets Jobber's move win when the office moved the visit there after the console did", async () => {
    // Jobber had the 14th at the last sync and has the 16th now: that move is
    // newer than the console's, which is withdrawn so it can never be sent.
    const { worker, tx } = syncWith([JobberOutboundKind.VISIT_RESCHEDULE, JobberOutboundKind.VISIT_ASSIGN]);
    const before = { payload: { ...jobberCopy, startAt: '2026-09-14T05:00:00Z', endAt: '2026-09-15T04:59:59Z' } };
    const outcome = result();

    await worker.applyChanges('org-1', jobberCopy, 'inspection-1', outcome, before);

    expect(tx.jobberOutboundTask.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['task-0'] }, status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] } },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'JOBBER_CONSOLE_EDIT_WITHDRAWN',
          metadata: expect.objectContaining({ kinds: [JobberOutboundKind.VISIT_RESCHEDULE], reason: 'CHANGED_IN_JOBBER' }),
        }),
      }),
    );
    expect(tx.inspection.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scheduledAt: new Date('2026-09-16T00:00:00Z') }) }),
    );
    expect(outcome.rescheduled).toBe(1);
    // The technician was not changed in Jobber, so the console's still holds.
    expect(worker.applyAssignment).not.toHaveBeenCalled();
  });

  describe("a move-in made a move-out here, while Jobber's copy still says move in (2026-12-17)", () => {
    const sameDay = {
      id: 'inspection-1',
      // Still to walk, so nothing past the title is asked of the sync here.
      status: 'SCHEDULED',
      startedAt: null,
      scheduledAt: new Date('2026-09-16T00:00:00Z'),
      scheduledStartAt: null,
      scheduledEndAt: null,
      jobberVisitDetails: 'Old details',
      inspectionType: 'MOVE_OUT',
    };
    const stillMoveIn = { ...jobberCopy, title: 'Zone 2 - Move in inspection' } as unknown as JobberVisit;
    const titleWrites = (prisma: ReturnType<typeof syncWith>['prisma']) =>
      prisma.inspection.updateMany.mock.calls.map(([call]) => call.data).filter((data) => 'jobberVisitTitle' in data);

    it('keeps the title naming the move-out it is', async () => {
      const { worker, prisma } = syncWith([]);
      prisma.inspection.findFirst.mockResolvedValue({ ...sameDay, jobberVisitTitle: 'Zone 2 - Move out inspection' });

      await worker.applyChanges('org-1', stillMoveIn, 'inspection-1', result(), { payload: { ...stillMoveIn } });

      expect(titleWrites(prisma)).toEqual([]);
    });

    it("puts the move-out's words in a title stored from Jobber before the change", async () => {
      const { worker, prisma } = syncWith([]);
      prisma.inspection.findFirst.mockResolvedValue({ ...sameDay, jobberVisitTitle: 'Zone 2 - Move in inspection' });

      await worker.applyChanges('org-1', stillMoveIn, 'inspection-1', result(), { payload: { ...stillMoveIn } });

      expect(titleWrites(prisma)).toEqual([{ jobberVisitTitle: 'Zone 2 - Move out inspection' }]);
    });
  });

  it('holds nothing back while pushes are switched off, and withdraws what can never be sent', async () => {
    // A quarter rebuild queued these whatever the switch said, and they froze
    // three of Moses's October 1 stops on days Jobber no longer had (2026-10-01).
    const { worker, tx } = syncWith(
      [JobberOutboundKind.VISIT_RESCHEDULE, JobberOutboundKind.VISIT_ASSIGN],
      PUSHES_OFF,
    );
    const outcome = result();

    await worker.applyChanges('org-1', jobberCopy, 'inspection-1', outcome, unchanged);

    expect(tx.jobberOutboundTask.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ['task-0', 'task-1'] } }) }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ metadata: expect.objectContaining({ reason: 'PUSH_EDITS_OFF' }) }),
      }),
    );
    expect(worker.applyAssignment).toHaveBeenCalled();
    expect(outcome.rescheduled).toBe(1);
  });
});

describe('what Jobber changed since the last sync', () => {
  const visit = {
    id: 'visit-9',
    title: 'Title',
    instructions: 'Details',
    startAt: '2026-09-16T05:00:00Z',
    endAt: '2026-09-17T04:59:59Z',
    allDay: true,
    assignedUsers: { nodes: [{ id: 'a' }, { id: 'b' }] },
  } as unknown as JobberVisit;

  it('is nothing without a stored copy', () => {
    expect(jobberChangedSince(JobberOutboundKind.VISIT_RESCHEDULE, null, visit)).toBe(false);
    expect(jobberChangedSince(JobberOutboundKind.VISIT_RESCHEDULE, {}, visit)).toBe(false);
  });

  it('sees a new day, and nothing when the day is the same', () => {
    expect(jobberChangedSince(JobberOutboundKind.VISIT_RESCHEDULE, { ...visit }, visit)).toBe(false);
    expect(
      jobberChangedSince(JobberOutboundKind.VISIT_RESCHEDULE, { ...visit, startAt: '2026-09-15T05:00:00Z' }, visit),
    ).toBe(true);
  });

  it('sees a different technician, in any order', () => {
    const reordered = { ...visit, assignedUsers: { nodes: [{ id: 'b' }, { id: 'a' }] } };
    expect(jobberChangedSince(JobberOutboundKind.VISIT_ASSIGN, reordered, visit)).toBe(false);
    expect(
      jobberChangedSince(JobberOutboundKind.VISIT_ASSIGN, { ...visit, assignedUsers: { nodes: [{ id: 'a' }] } }, visit),
    ).toBe(true);
  });

  it('sees edited Details', () => {
    expect(jobberChangedSince(JobberOutboundKind.VISIT_EDIT, { ...visit, instructions: 'Old' }, visit)).toBe(true);
  });

  it('never lets a move in Jobber overrule a cancellation made here', () => {
    expect(
      jobberChangedSince(JobberOutboundKind.VISIT_CANCEL, { ...visit, startAt: '2026-09-15T05:00:00Z' }, visit),
    ).toBe(false);
  });
});

describe('a Texas clock time on another day', () => {
  it('reads the wall-clock time an instant shows in Texas', () => {
    expect(businessClockTime(new Date('2026-09-22T14:00:00.000Z'))).toBe('09:00:00');
    expect(businessClockTime(new Date('2026-12-01T15:00:00.000Z'))).toBe('09:00:00');
  });

  it('keeps nine in the morning across a daylight-saving change', () => {
    // CDT in October, CST in November: the same wall time is an hour apart in UTC.
    expect(businessInstant('2026-10-30', '09:00:00').toISOString()).toBe('2026-10-30T14:00:00.000Z');
    expect(businessInstant('2026-11-02', '09:00:00').toISOString()).toBe('2026-11-02T15:00:00.000Z');
  });
});
