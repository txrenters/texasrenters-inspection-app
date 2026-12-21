import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberOutboundStatus, JobberVisitChangeMode, type JobberVisitChange } from '@prisma/client';
import { JOBBER_VISIT_CHANGE_SCHEMAS, type JobberVisitSchedule } from '@texasrenters/shared';

import { PrismaService } from '../../common/prisma.service';
import { JobberClient } from '../../integrations/jobber/jobber.client';
import { getJobberConfig } from '../../integrations/jobber/jobber.config';
import { JobberError } from '../../integrations/jobber/jobber.errors';
import { jobberVisitSchema, type JobberVisit } from '../../integrations/jobber/jobber.schemas';
import { guardedTeamOf, liveGuardProblem } from '../../integrations/jobber/jobber-visit-change';
import { readJobberPeople } from '../../integrations/jobber/jobber-visit-change.service';
import {
  VISIT_COMPLETE_MUTATION,
  VISIT_DELETE_MUTATION,
  VISIT_EDIT_ASSIGNED_USERS_MUTATION,
  VISIT_EDIT_MUTATION,
  VISIT_EDIT_SCHEDULE_MUTATION,
} from '../../integrations/jobber/jobber.queries';
import { JobberSyncWorker } from './jobber-sync.worker';

/** As the outbound queue: six failures, then a person is needed. */
const MAX_ATTEMPTS = 6;
const BATCH_SIZE = 25;

/** The zone a visit's day and time are sent in; the one the outbound worker books in. */
const VISIT_TIMEZONE = process.env.JOBBER_VISIT_TIMEZONE ?? 'America/Chicago';

/** Refusals another try cannot change. */
const PERMANENT_FAILURES = new Set(['JOBBER_VISIT_CHANGE_UNREADABLE', 'JOBBER_VISIT_STILL_SCHEDULED']);

const isLater = (change: JobberVisitChange) =>
  change.kind === 'SCHEDULE' && (change.value as { later?: unknown } | null)?.later === true;

interface JobberUserErrors {
  userErrors?: { message: string; path?: string[] }[];
}

export interface JobberVisitChangeResult {
  processed: number;
  sent: number;
  failed: number;
  abandoned: number;
}

/**
 * Sends Jobber the changes the office made in the Schedule's windows while the
 * switch is `live` (2026-12-01).
 *
 * Only ever a LIVE row. The query below names the mode, so a change made while
 * the office was testing is not selected whatever the switch says now: the
 * office starts fresh at go-live, and nothing from the test is sent. The
 * database refuses to record a TEST row as sent besides.
 *
 * One mutation a change, then that one visit is read again through the sync,
 * which applies it by its own rules -- exactly as if the office had made the
 * change in Jobber. Nothing here writes to an inspection.
 */
@Injectable()
export class JobberVisitChangeWorker {
  private readonly logger = new Logger(JobberVisitChangeWorker.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    @Inject(JobberSyncWorker) private readonly sync: JobberSyncWorker,
  ) {}

  /** Drains what is due for one organization. Nothing unless the switch is `live` and pushes are on. */
  async run(organizationId: string): Promise<JobberVisitChangeResult> {
    const result: JobberVisitChangeResult = { processed: 0, sent: 0, failed: 0, abandoned: 0 };
    const config = getJobberConfig();
    if (config.scheduleEdits !== 'live' || !config.syncEnabled || !config.pushEditsEnabled) return result;

    const due = await this.prisma.jobberVisitChange.findMany({
      where: {
        organizationId,
        mode: JobberVisitChangeMode.LIVE,
        // A place in the day's order is this app's own (2026-12-05): Jobber refused it, and it is never sent.
        kind: { not: 'ORDER' },
        status: { in: [JobberOutboundStatus.PENDING, JobberOutboundStatus.FAILED] },
        nextAttemptAt: { lte: new Date() },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: BATCH_SIZE,
    });

    for (const change of due) {
      result.processed += 1;
      try {
        await this.send(organizationId, change);
        // Schedule later is read back before it is called sent: only the visit says whether Jobber took its day off.
        const readBack = isLater(change) ? await this.assertOnNoDay(organizationId, change) : false;
        // Only if nobody edited it again while it was being sent: that newer
        // value is still owed, and stays PENDING for the next run.
        const marked = await this.prisma.jobberVisitChange.updateMany({
          where: { id: change.id, updatedAt: change.updatedAt },
          data: { status: JobberOutboundStatus.SENT, sentAt: new Date(), attempts: change.attempts + 1, lastError: null },
        });
        if (marked.count) await this.audit(change, 'SCHEDULE_VISIT_CHANGE_SENT');
        result.sent += 1;
        if (!readBack) await this.readAgain(organizationId, change);
      } catch (error) {
        const attempts = change.attempts + 1;
        const message = error instanceof JobberError ? error.message : 'The change could not be sent to Jobber.';
        const abandoned =
          attempts >= MAX_ATTEMPTS || (error instanceof JobberError && PERMANENT_FAILURES.has(error.code));
        const marked = await this.prisma.jobberVisitChange.updateMany({
          where: { id: change.id, updatedAt: change.updatedAt },
          data: {
            status: abandoned ? JobberOutboundStatus.ABANDONED : JobberOutboundStatus.FAILED,
            attempts,
            lastError: message,
            // Exponential, capped at an hour, as the outbound queue backs off.
            nextAttemptAt: new Date(Date.now() + Math.min(2 ** attempts, 60) * 60_000),
          },
        });
        if (abandoned && marked.count) await this.audit(change, 'SCHEDULE_VISIT_CHANGE_ABANDONED', message);
        if (abandoned) result.abandoned += 1;
        else result.failed += 1;
        this.logger.warn(`Schedule change ${change.kind} for Jobber visit ${change.jobberVisitId} failed: ${message}`);
      }
    }
    return result;
  }

  private async send(organizationId: string, change: JobberVisitChange) {
    // Belt and braces: the query selects LIVE only, and this is the line that
    // would send. A test change must never reach it.
    if (change.mode !== JobberVisitChangeMode.LIVE)
      throw new JobberError('A test change is never sent to Jobber.', 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
    const parsed = JOBBER_VISIT_CHANGE_SCHEMAS[change.kind].safeParse(change.value);
    if (!parsed.success)
      throw new JobberError('The saved change could not be read.', 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
    const visitId = change.jobberVisitId;
    await this.assertGuard(organizationId, change, parsed.data);

    switch (change.kind) {
      case 'TEAM': {
        const { jobberUserIds } = parsed.data as { jobberUserIds: string[] };
        const response = await this.client.request<{ visitEditAssignedUsers: JobberUserErrors }>(
          organizationId,
          VISIT_EDIT_ASSIGNED_USERS_MUTATION,
          { visitId, input: { assignedUserIds: jobberUserIds } },
        );
        return this.assertNoUserErrors(response.visitEditAssignedUsers);
      }
      case 'SCHEDULE': {
        const schedule = parsed.data as JobberVisitSchedule;
        const at = (date: string, time: string | null) =>
          time === null ? { date, timezone: VISIT_TIMEZONE } : { date, time: `${time}:00`, timezone: VISIT_TIMEZONE };
        /**
         * Schedule later (2026-12-21): no start and no end. Read from Jobber's
         * schema that day, not guessed: `VisitEditScheduleInput { startAt:
         * LocalDateTimeAttributes, endAt: LocalDateTimeAttributes }`, both
         * optional, and no mutation of its own for taking a visit off its day.
         * What a schema cannot say is whether a null clears the day or is left
         * alone, so `assertOnNoDay` reads the visit back.
         */
        if (schedule.later) {
          const response = await this.client.request<{ visitEditSchedule: JobberUserErrors }>(
            organizationId,
            VISIT_EDIT_SCHEDULE_MUTATION,
            { id: visitId, input: { startAt: null, endAt: null } },
          );
          return this.assertNoUserErrors(response.visitEditSchedule);
        }
        const response = await this.client.request<{ visitEditSchedule: JobberUserErrors }>(
          organizationId,
          VISIT_EDIT_SCHEDULE_MUTATION,
          {
            id: visitId,
            input: {
              startAt: at(schedule.startDate, schedule.startTime),
              endAt: at(schedule.endDate, schedule.endTime),
            },
          },
        );
        return this.assertNoUserErrors(response.visitEditSchedule);
      }
      case 'DETAILS': {
        const text = parsed.data as { title: string; instructions: string };
        const response = await this.client.request<{ visitEdit: JobberUserErrors }>(organizationId, VISIT_EDIT_MUTATION, {
          id: visitId,
          attributes: { title: text.title, instructions: text.instructions },
        });
        return this.assertNoUserErrors(response.visitEdit);
      }
      case 'COMPLETE': {
        const { completed } = parsed.data as { completed: boolean };
        // The service refuses to queue a reopening; one that got here anyway is not guessed at.
        if (!completed) throw new JobberError('Open a completed visit again in Jobber.', 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
        const response = await this.client.request<{ visitComplete: JobberUserErrors }>(
          organizationId,
          VISIT_COMPLETE_MUTATION,
          { visitId, input: { completedAt: change.updatedAt.toISOString() } },
        );
        return this.assertNoUserErrors(response.visitComplete);
      }
      case 'DELETE': {
        const response = await this.client.request<{ visitDelete: JobberUserErrors }>(organizationId, VISIT_DELETE_MUTATION, {
          visitIds: [visitId],
        });
        return this.assertNoUserErrors(response.visitDelete);
      }
      case 'ORDER':
        // The query above leaves these out; one handed here anyway is given up on, not sent.
        throw new JobberError('The order of a day is kept in this app and is not sent to Jobber.', 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
    }
  }

  /**
   * The guard on a first live test (JOBBER_SCHEDULE_EDITS_LIVE_ONLY), checked
   * again on the line that sends: whose visit it is as the sync last read it,
   * not as it was when the change was queued. A change it does not allow is
   * given up on, not retried -- waiting does not make the visit theirs.
   */
  private async assertGuard(organizationId: string, change: JobberVisitChange, value: unknown) {
    const only = getJobberConfig().scheduleEditsLiveOnly;
    if (!only.length) return;
    const stored = await this.prisma.jobberVisitImport.findFirst({
      where: { organizationId, jobberVisitId: change.jobberVisitId },
      select: { payload: true },
    });
    const visit = stored?.payload ? jobberVisitSchema.safeParse(stored.payload) : null;
    if (!visit?.success)
      throw new JobberError('The visit could not be read to check whose it is.', 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
    let nextTeam: Array<{ id: string; email: string | null }> | null = null;
    if (change.kind === 'TEAM') {
      const people = new Map((await readJobberPeople(this.prisma, organizationId)).map((person) => [person.jobberUserId, person]));
      nextTeam = (value as { jobberUserIds: string[] }).jobberUserIds.map((id) => ({ id, email: people.get(id)?.email ?? null }));
    }
    const problem = liveGuardProblem(only, change.kind, guardedTeamOf(visit.data as JobberVisit), nextTeam);
    if (problem) throw new JobberError(problem, 'JOBBER_VISIT_CHANGE_UNREADABLE', 422);
  }

  /**
   * After a Schedule later is sent: the visit as Jobber has it now. Still on a
   * day means Jobber took the change and did nothing with it; that is said to
   * the office and not sent again, since another try would be answered the
   * same. Returns whether the visit was read, so it is not read twice. A visit
   * that could not be read is not judged: the change has gone, and the next
   * sync shows where the visit is.
   */
  private async assertOnNoDay(organizationId: string, change: JobberVisitChange): Promise<boolean> {
    let seen = false;
    try {
      seen = (await this.sync.syncVisit(organizationId, change.jobberVisitId))?.visitsSeen === 1;
    } catch (error) {
      this.logger.warn(
        `Jobber visit ${change.jobberVisitId} was changed but not read back: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return true;
    }
    if (!seen) return true;
    const stored = await this.prisma.jobberVisitImport.findFirst({
      where: { organizationId, jobberVisitId: change.jobberVisitId },
      select: { payload: true },
    });
    const visit = stored?.payload ? jobberVisitSchema.safeParse(stored.payload) : null;
    if (visit?.success && visit.data.startAt)
      throw new JobberError(
        'Jobber took the change but kept the visit on its day. Tick Schedule later on the visit in Jobber.',
        'JOBBER_VISIT_STILL_SCHEDULED',
        422,
      );
    return true;
  }

  /**
   * The visit as Jobber has it now, through the sync. Never a reason to send
   * the change twice: it has gone, and the next scheduled sync reads the visit
   * anyway. A deleted visit is not read -- there is nothing there.
   */
  private async readAgain(organizationId: string, change: JobberVisitChange) {
    if (change.kind === 'DELETE') return;
    try {
      await this.sync.syncVisit(organizationId, change.jobberVisitId);
    } catch (error) {
      this.logger.warn(
        `Jobber visit ${change.jobberVisitId} was changed but not read back: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private audit(change: JobberVisitChange, action: string, error?: string) {
    return this.prisma.auditLog.create({
      data: {
        organizationId: change.organizationId,
        actorUserId: change.requestedById,
        action,
        entityType: 'JobberVisit',
        entityId: change.jobberVisitId,
        metadata: { kind: change.kind, ...(error ? { error } : {}) },
      },
    });
  }

  private assertNoUserErrors(payload: JobberUserErrors | null | undefined) {
    if (!payload?.userErrors?.length) return;
    throw new JobberError('Jobber rejected the change.', 'JOBBER_USER_ERROR', 422);
  }
}
