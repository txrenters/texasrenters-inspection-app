import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, ScheduleJobberJobStatus } from '@prisma/client';
import { jobVisitDays, jobVisitSchedule, jobVisitsCreateSchema, type JobVisitsCreate, type JobVisitsCreated } from '@texasrenters/shared';

import type { AuthenticatedUser } from '../../common/auth';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { JobberSyncWorker } from '../../workers/jobber-sync/jobber-sync.worker';

import { JobberClient } from './jobber.client';
import { getJobberConfig } from './jobber.config';
import { JobberError } from './jobber.errors';
import { VISIT_CREATE_MUTATION } from './jobber.queries';
import { JobberJobService } from './jobber-job.service';
import { readJobberPeople } from './jobber-visit-change.service';
import { GUARD_NEEDS_PERSON, PERSON_NOT_IN_JOBBER, guardAllows, sendProblem } from './schedule-jobber-job.service';

const VISIT_TIMEZONE = process.env.JOBBER_VISIT_TIMEZONE ?? 'America/Chicago';
/** A press still marked as sending after this long died half way: the next press takes it over. */
const SENDING_STALE_MS = 2 * 60_000;
/** Read back at once, so the first of them are on the calendar now; the sync brings the rest. */
const READ_BACK_MOST = 5;

interface VisitCreated {
  visitCreate: { createdVisits?: { id: string }[] | null; userErrors?: { message: string }[] };
}

/**
 * Visits added to a Jobber job from its page here (the office, 2026-12-10,
 * with Jobber's "+ Add Single Visit / Add Multiple Visits": "the visit can
 * still sync with jobber ... so the visit mirror with jobber").
 *
 * Sent to Jobber at once, all of one Save in one `visitCreate` -- the input the
 * Schedule's New job already sends, checked against Jobber's live schema. A
 * press is claimed first in the same table New job uses (`requestKey` is
 * unique), so a second press makes nothing more and is answered as the first.
 * Jobber's refusal is said in the window and nothing is half made: one request
 * makes all of them or none.
 *
 * Every switch New job obeys: the Schedule's `live`, the sync and booking; and
 * while the first live test is for named people, everybody put on the visit
 * must be one of them. Nobody is notified by Jobber.
 *
 * Calls to Jobber a press: one mutation, then up to five reads of the new
 * visits through the sync. Jobber is not a billed provider.
 */
@Injectable()
export class JobberJobVisitsService {
  private readonly logger = new Logger(JobberJobVisitsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    @Inject(JobberSyncWorker) private readonly sync: JobberSyncWorker,
    @Inject(JobberJobService) private readonly jobs: JobberJobService,
  ) {}

  async add(user: AuthenticatedUser, jobberJobId: string, body: unknown): Promise<JobVisitsCreated> {
    const off = sendProblem();
    if (off) throw new ApplicationError(409, 'JOBBER_JOB_VISITS_OFF', off.replace('Use More Options.', 'Add the visit in Jobber.'));
    const parsed = jobVisitsCreateSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'JOBBER_JOB_VISITS_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const input = parsed.data;
    const organizationId = user.organizationId;

    // Sent already by an earlier press: the same answer, and nothing asked of Jobber.
    const earlier = await this.prisma.scheduleJobberJob.findFirst({ where: { organizationId, requestKey: input.requestKey } });
    if (earlier?.status === ScheduleJobberJobStatus.SENT) return resultOf(earlier);

    // Everything that can refuse it, before anything is claimed or sent.
    await this.assertJob(organizationId, jobberJobId);
    const team = await this.teamOf(organizationId, input.teamJobberUserIds);
    const only = getJobberConfig().scheduleEditsLiveOnly;
    if (only.length && (!team.length || team.some((person) => !guardAllows(only, person))))
      throw new ApplicationError(409, 'JOBBER_SCHEDULE_EDITS_GUARDED', GUARD_NEEDS_PERSON);
    const days = jobVisitDays(input.startDate, input.repeat);

    const row = await this.claim(user, jobberJobId, input);
    try {
      const made = await this.client.request<VisitCreated>(organizationId, VISIT_CREATE_MUTATION, {
        jobId: jobberJobId,
        input: {
          visits: days.map((day) => ({
            title: input.title,
            ...(input.instructions.trim() ? { instructions: input.instructions } : {}),
            schedule: {
              ...jobVisitSchedule(input, day, VISIT_TIMEZONE),
              notifyTeam: false,
              ...(team.length ? { teamMemberIdsToAssign: team.map((person) => person.jobberUserId) } : {}),
            },
          })),
        },
      });
      const refused = made.visitCreate.userErrors?.[0];
      if (refused) throw new JobberError(`Jobber did not take the visit: ${refused.message.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
      const ids = (made.visitCreate.createdVisits ?? []).map((visit) => visit.id);
      if (!ids.length) throw new JobberError('Jobber made no visit.', 'JOBBER_VISIT_NOT_CREATED', 502);

      const [sent] = await this.prisma.$transaction([
        this.prisma.scheduleJobberJob.update({
          where: { id: row.id },
          data: { status: ScheduleJobberJobStatus.SENT, jobberVisitId: ids[0], lastError: null, request: { ...requestOf(jobberJobId, input), jobberVisitIds: ids } as Prisma.InputJsonValue },
        }),
        this.prisma.auditLog.create({
          data: {
            organizationId,
            actorUserId: user.id,
            action: 'JOBBER_JOB_VISITS_ADDED',
            entityType: 'JobberJob',
            entityId: jobberJobId,
            metadata: {
              jobberVisitIds: ids,
              title: input.title,
              days,
              anytime: input.anytime,
              startTime: input.startTime,
              endTime: input.endTime,
              teamJobberUserIds: input.teamJobberUserIds,
              repeat: input.repeat,
            },
          },
        }),
      ]);
      // The job's page reads Jobber again on its next open, with the new visits.
      this.jobs.forget(organizationId, jobberJobId);
      for (const id of ids.slice(0, READ_BACK_MOST)) await this.readBack(organizationId, id);
      return resultOf(sent);
    } catch (error) {
      const message = error instanceof ApplicationError ? error.message : 'Jobber could not be reached.';
      await this.prisma.scheduleJobberJob
        .update({ where: { id: row.id }, data: { status: ScheduleJobberJobStatus.FAILED, lastError: message.slice(0, 500) } })
        .catch(() => undefined);
      throw error;
    }
  }

  /** Only a job the sync has a visit of for this organization, as the job's page itself. */
  private async assertJob(organizationId: string, jobberJobId: string) {
    if (!jobberJobId || jobberJobId.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
    const known = await this.prisma.$queryRaw<Array<{ found: number }>>`
      SELECT 1 AS found
        FROM "JobberVisitImport" AS visit
       WHERE visit."organizationId" = ${organizationId}::uuid
         AND COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') = ${jobberJobId}
       LIMIT 1
    `;
    if (!known.length) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'That job is not one the sync has from Jobber.');
  }

  /**
   * The people chosen, as the Schedule's team picker lists them: everyone
   * Jobber has had on a visit lately, from what the sync stored. Anybody else
   * is refused, not sent. No call to Jobber.
   */
  private async teamOf(organizationId: string, jobberUserIds: readonly string[]) {
    const ids = [...new Set(jobberUserIds)];
    if (!ids.length) return [];
    const known = new Map((await readJobberPeople(this.prisma, organizationId)).map((person) => [person.jobberUserId, person]));
    return ids.map((id) => {
      const person = known.get(id);
      if (!person) throw new ApplicationError(422, 'JOBBER_JOB_VISITS_PERSON', PERSON_NOT_IN_JOBBER);
      return { email: person.email, jobberUserId: person.jobberUserId };
    });
  }

  /** This press of Save, and no other, sends; one that failed or died half way is taken over by one press. */
  private async claim(user: AuthenticatedUser, jobberJobId: string, input: JobVisitsCreate) {
    const where = { organizationId: user.organizationId, requestKey: input.requestKey };
    try {
      return await this.prisma.scheduleJobberJob.create({
        data: { ...where, jobberJobId, request: requestOf(jobberJobId, input) as Prisma.InputJsonValue, requestedById: user.id },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    }
    const { count } = await this.prisma.scheduleJobberJob.updateMany({
      where: {
        ...where,
        OR: [
          { status: ScheduleJobberJobStatus.FAILED },
          { status: ScheduleJobberJobStatus.SENDING, updatedAt: { lt: new Date(Date.now() - SENDING_STALE_MS) } },
        ],
      },
      data: { status: ScheduleJobberJobStatus.SENDING },
    });
    const row = await this.prisma.scheduleJobberJob.findFirst({ where });
    if (!count || !row) throw new ApplicationError(409, 'JOBBER_JOB_VISITS_SENDING', 'These visits are already being sent to Jobber. Give it a moment.');
    return row;
  }

  /** A new visit as Jobber has it, through the sync, so it is on the calendar at once. Never a reason to fail: it is in Jobber. */
  private async readBack(organizationId: string, visitId: string) {
    try {
      await this.sync.syncVisit(organizationId, visitId);
    } catch (error) {
      this.logger.warn(`Jobber visit ${visitId} was made but not read back: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}

/** What a press asked for, kept with it: marked as visits added to a job, apart from New job's presses in the same table. */
const requestOf = (jobberJobId: string, input: JobVisitsCreate) => ({ kind: 'ADD_VISITS', jobberJobId, ...input });

function resultOf(row: { jobberJobId: string | null; jobberVisitId: string | null; request: unknown }): JobVisitsCreated {
  const ids = (row.request as { jobberVisitIds?: unknown } | null)?.jobberVisitIds;
  return {
    jobberJobId: row.jobberJobId!,
    jobberVisitIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : row.jobberVisitId ? [row.jobberVisitId] : [],
    sentToJobber: true,
  };
}
