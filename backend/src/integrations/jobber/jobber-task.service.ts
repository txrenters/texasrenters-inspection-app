import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ScheduleDayItem } from '@texasrenters/shared';
import { z } from 'zod';

import type { AuthenticatedUser } from '../../common/auth';
import { businessDate } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { JobberTaskPlaceService, taskAddressLine, type TaskPlace } from './jobber-task-place.service';
import { taskCompleteCall, type TaskCompleteAnswer, type TaskCompleteCall } from './jobber-task-complete';
import { liveGuardProblem } from './jobber-visit-change';
import { JobberClient } from './jobber.client';
import { getJobberConfig } from './jobber.config';
import { JobberError } from './jobber.errors';
import { TASKS_QUERY } from './jobber.queries';
import { jobberTaskSchema, jobberTasksPageSchema, type JobberTaskPayload } from './jobber.schemas';

/** Nodes a page. Jobber prices a page as this times the fields asked for. */
const PAGE_SIZE = 50;
/** 300 tasks a run at most; a run that stops here removes nothing. */
const MAX_PAGES = 6;
/** A task this long past is deleted here: its instructions can hold key and lockbox codes. */
const KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
/** How Jobber takes a tick is read from its schema once an hour at most, not on every tick. */
const CALL_KEEP_MS = 60 * 60_000;

const tickSchema = z.object({ jobberTaskId: z.string().min(1).max(200), completed: z.boolean() });

export interface JobberTaskSyncResult {
  seen: number;
  written: number;
  removed: number;
  truncated: boolean;
}

interface Person {
  id: string;
  displayName: string;
  email: string | null;
}

/**
 * The tasks on Jobber's calendar (2026-12-08): the office asked for "Key
 * information" on the Schedule ("can we also get the key information?").
 * Jobber's own, read and shown: nothing here makes an inspection or reaches a
 * technician's phone, and the one thing sent to Jobber is the office's tick of
 * Completed (`complete`, 2026-12-21), on a click.
 *
 * `sync` is the only thing that asks Jobber: once a scheduled run, after the
 * visits, one page of 50 unless there are more tasks than that in the window
 * (six pages at most). Jobber's API is rate-limited, not billed. `forDay` reads
 * only what `sync` stored, so opening or re-reading a day asks Jobber nothing.
 */
@Injectable()
export class JobberTaskService {
  private readonly logger = new Logger(JobberTaskService.name);

  /**
   * Jobber refused the query itself, or answered in another shape. Asking the
   * same thing again every five minutes cannot go differently, so it is not
   * asked again until the process restarts with a corrected query.
   */
  private refused = false;

  /** How Jobber takes a tick, per organization and direction, as its schema last said. */
  private readonly calls = new Map<string, { at: number; call: TaskCompleteCall }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
    /** Where a task's address is, for the map (2026-12-29). Optional so a test can read tasks alone. */
    @Optional() @Inject(JobberTaskPlaceService) private readonly places?: JobberTaskPlaceService,
  ) {}

  /**
   * Makes the stored tasks of the window what Jobber has in it now. Null when
   * Jobber has refused the query before.
   */
  async sync(
    organizationId: string,
    window: { startAfter: string; startBefore: string },
    correlationId?: string,
    now: Date = new Date(),
  ): Promise<JobberTaskSyncResult | null> {
    if (this.refused) return null;

    const tasks = new Map<string, JobberTaskPayload & { startAt: string }>();
    let truncated = false;
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let data: unknown;
      try {
        ({ data } = await this.client.requestDetailed<unknown>(
          organizationId,
          TASKS_QUERY,
          { first: PAGE_SIZE, after: cursor, ...window },
          correlationId,
        ));
      } catch (error) {
        // A throttle or an outage passes: the next run asks again. A query
        // Jobber will not take does not.
        if (error instanceof JobberError && error.code === 'JOBBER_GRAPHQL_ERROR') this.refuse(error.message);
        throw error;
      }
      const parsed = jobberTasksPageSchema.safeParse(data);
      if (!parsed.success) {
        this.refuse('Jobber returned tasks in an unexpected shape.');
        throw new JobberError('Jobber returned tasks in an unexpected shape.', 'JOBBER_TASK_SCHEMA_MISMATCH', 502);
      }
      for (const task of parsed.data.tasks.nodes) if (task.startAt) tasks.set(task.id, { ...task, startAt: task.startAt });
      const { hasNextPage, endCursor } = parsed.data.tasks.pageInfo;
      if (!hasNextPage || !endCursor) break;
      cursor = endCursor;
      if (page === MAX_PAGES - 1) truncated = true;
    }

    const from = new Date(window.startAfter);
    const to = new Date(window.startBefore);
    const stored = await this.prisma.jobberTask.findMany({
      where: {
        organizationId,
        OR: [{ startAt: { gte: from, lt: to } }, { jobberTaskId: { in: [...tasks.keys()] } }],
      },
      select: { id: true, jobberTaskId: true, payload: true },
    });
    const storedById = new Map(stored.map((row) => [row.jobberTaskId, row]));

    // Only what changed is written: a run every few minutes over the same
    // tasks is otherwise that many rows rewritten for nothing.
    let written = 0;
    for (const [jobberTaskId, task] of tasks) {
      const held = storedById.get(jobberTaskId);
      if (held && same(held.payload, task)) continue;
      const data = { startAt: new Date(task.startAt), payload: task };
      await this.prisma.jobberTask.upsert({
        where: { organizationId_jobberTaskId: { organizationId, jobberTaskId } },
        create: { organizationId, jobberTaskId, ...data },
        update: data,
      });
      written += 1;
    }

    // Stored in the window and no longer in Jobber's answer for it: deleted
    // there, or moved off these days. Not after a run that stopped early, which
    // did not see everything it would call gone.
    const gone = truncated ? [] : stored.filter((row) => !tasks.has(row.jobberTaskId)).map((row) => row.id);
    const { count: removed } = await this.prisma.jobberTask.deleteMany({
      where: {
        organizationId,
        OR: [{ id: { in: gone } }, { startAt: { lt: new Date(now.getTime() - KEEP_DAYS * DAY_MS) } }],
      },
    });

    if (truncated)
      this.logger.warn({ event: 'jobber_task_sync_truncated', correlationId, seen: tasks.size, pages: MAX_PAGES });
    // Where the tasks just stored are, for the map: a few free lookups a run at most, and only for an address
    // with no answer yet. Never fails the sync: a task with no place is a card with no pin, as before.
    await this.places?.placePending(organizationId, now).catch((error: unknown) =>
      this.logger.warn({ event: 'jobber_task_place_failed', correlationId, reason: error instanceof Error ? error.message : String(error) }),
    );
    return { seen: tasks.size, written, removed, truncated };
  }

  /** A Texas day's Jobber tasks, as the calendar draws a task. Reads what `sync` stored. */
  async forDay(
    organizationId: string,
    bounds: { start: Date; end: Date },
    technicians: readonly Person[],
  ): Promise<ScheduleDayItem[]> {
    const rows = await this.prisma.jobberTask.findMany({
      where: { organizationId, startAt: { gte: bounds.start, lt: bounds.end } },
      orderBy: [{ startAt: 'asc' }, { jobberTaskId: 'asc' }],
      select: { payload: true, placeAddress: true, placeLatitude: true, placeLongitude: true },
    });
    if (!rows.length) return [];
    const byEmail = new Map(
      technicians.filter((person) => person.email).map((person) => [person.email!.trim().toLowerCase(), person] as const),
    );
    return rows.flatMap((row) => {
      const parsed = jobberTaskSchema.safeParse(row.payload);
      const task = parsed.success ? parsed.data : null;
      if (!task?.startAt) return [];
      // Only the answer for the address the task has now: one changed in Jobber waits for the next lookup.
      const place =
        row.placeLatitude != null && row.placeLongitude != null && row.placeAddress === taskAddressLine(task.property?.address)
          ? { latitude: Number(row.placeLatitude), longitude: Number(row.placeLongitude) }
          : null;
      return [toDayItem({ ...task, startAt: task.startAt }, byEmail, place)];
    });
  }

  /**
   * The office's tick of Completed on one of Jobber's tasks, or its untick
   * (2026-12-21): sent to Jobber there and then, and this app's copy made to
   * say the same once Jobber has taken it. Nothing is kept here that Jobber
   * refused, so the Schedule never shows a tick Jobber does not have.
   *
   * Under the switches a visit's tick obeys: only while the Schedule's changes
   * are `live` and pushes are on, and only for a task the first live test's
   * people are alone on while that guard is set. Only a task the sync stored
   * for this organization is ever named to Jobber.
   *
   * Calls to Jobber: one mutation a click that changes something, none for a
   * task already as asked; and two reads of its schema an hour at most. Never
   * on a read, a poll or a refetch. Rate-limited, not billed.
   */
  async complete(user: AuthenticatedUser, body: unknown, now: Date = new Date()): Promise<{ completed: boolean; sent: boolean }> {
    const parsed = tickSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApplicationError(400, 'JOBBER_TASK_INVALID', 'Say which task, and whether it is completed.');
    const { jobberTaskId, completed } = parsed.data;
    const organizationId = user.organizationId;

    const config = getJobberConfig();
    if (config.scheduleEdits !== 'live')
      throw new ApplicationError(
        409,
        'JOBBER_SCHEDULE_EDITS_OFF',
        config.scheduleEdits === 'test'
          ? "This is one of Jobber's tasks, and nothing is sent to Jobber while the Schedule is in test. Tick it in Jobber."
          : 'Changing the Schedule from here is not switched on yet. Tick it in Jobber.',
      );
    if (!(config.syncEnabled && config.pushEditsEnabled))
      throw new ApplicationError(409, 'JOBBER_PUSHES_OFF', 'Sending changes to Jobber is switched off. Tick it in Jobber.');

    const row = await this.prisma.jobberTask.findFirst({
      where: { organizationId, jobberTaskId },
      select: { id: true, payload: true },
    });
    const stored = row ? jobberTaskSchema.safeParse(row.payload) : null;
    if (!row || !stored?.success) throw new ApplicationError(404, 'JOBBER_TASK_NOT_FOUND', 'The sync has not read this Jobber task.');
    const task = stored.data;

    const team = (task.assignedUsers?.nodes ?? []).map((node) => ({ id: node.id, email: node.email?.raw ?? null }));
    if (liveGuardProblem(config.scheduleEditsLiveOnly, 'COMPLETE', team, null))
      throw new ApplicationError(
        409,
        'JOBBER_SCHEDULE_EDITS_GUARDED',
        'Sending to Jobber is being tested on one person. Only a task that is theirs alone can be ticked here for now. Tick it in Jobber.',
      );

    if (Boolean(task.isComplete) === completed) return { completed, sent: false };

    const key = `${organizationId}:${completed}`;
    let held = this.calls.get(key);
    if (!held || now.getTime() - held.at >= CALL_KEEP_MS) {
      const call = await taskCompleteCall((query, variables) => this.client.request(organizationId, query, variables), completed);
      held = { at: now.getTime(), call };
      this.calls.set(key, held);
    }
    const { call } = held;
    let answer: TaskCompleteAnswer | null | undefined;
    try {
      const data = await this.client.request<Record<string, TaskCompleteAnswer | null>>(organizationId, call.mutation, call.variables(jobberTaskId));
      answer = data[call.field];
    } catch (error) {
      // What the schema said an hour ago may not be what it says now: it is read again on the next tick.
      this.calls.delete(key);
      throw error;
    }
    // Jobber's own sentence about the task: nothing of ours is echoed in it.
    const refusal = answer?.userErrors?.[0]?.message;
    if (refusal) throw new JobberError(`Jobber did not take it: ${refusal.slice(0, 200)}`, 'JOBBER_USER_ERROR', 422);
    if (call.readsTask && Boolean(answer?.task?.isComplete) !== completed)
      throw new JobberError(
        `Jobber answered, and the task is still ${completed ? 'not completed' : 'completed'} there. Tick it in Jobber.`,
        'JOBBER_TASK_UNCHANGED',
        502,
      );

    await this.prisma.$transaction([
      this.prisma.jobberTask.updateMany({
        where: { id: row.id, organizationId },
        data: { payload: { ...task, isComplete: completed } as Prisma.InputJsonValue },
      }),
      this.prisma.auditLog.create({
        data: {
          organizationId,
          actorUserId: user.id,
          action: completed ? 'JOBBER_TASK_COMPLETED' : 'JOBBER_TASK_REOPENED',
          entityType: 'JobberTask',
          entityId: jobberTaskId,
          metadata: { title: task.title?.trim() || null, sentWith: call.field },
        },
      }),
    ]);
    return { completed, sent: true };
  }

  private refuse(reason: string) {
    this.refused = true;
    this.logger.warn({
      event: 'jobber_task_query_refused',
      reason,
      consequence: "Jobber's tasks are not on the Schedule until the query is corrected and the app restarted.",
    });
  }
}

/** Whether the stored copy is what Jobber just sent, field for field. */
const same = (stored: unknown, task: JobberTaskPayload) => {
  const parsed = jobberTaskSchema.safeParse(stored);
  return parsed.success && JSON.stringify(parsed.data) === JSON.stringify(jobberTaskSchema.parse(task));
};

function toDayItem(
  task: JobberTaskPayload & { startAt: string },
  byEmail: ReadonlyMap<string, Person>,
  place: TaskPlace | null = null,
): ScheduleDayItem {
  const start = new Date(task.startAt);
  const minutes = task.endAt ? Math.round((new Date(task.endAt).getTime() - start.getTime()) / 60_000) : 0;
  const people = (task.assignedUsers?.nodes ?? []).map((node) => {
    const email = node.email?.raw?.trim().toLowerCase();
    const here = email ? byEmail.get(email) : undefined;
    return { here, name: here?.displayName ?? node.name?.full?.trim() ?? null };
  });
  const team = new Map(people.flatMap((person) => (person.here ? [[person.here.id, person.here.displayName] as const] : [])));
  return {
    id: `jobber-task:${task.id}`,
    kind: 'TASK',
    title: task.title?.trim() || 'Task',
    details: task.instructions ?? '',
    date: businessDate(start),
    // Jobber gives a whole-day task a start too; `allDay` is what says it has no time.
    startAt: task.allDay ? null : start.toISOString(),
    durationMinutes: minutes > 0 && minutes <= 1440 ? minutes : 60,
    team: [...team].map(([technicianId, name]) => ({ technicianId, name })),
    completed: Boolean(task.isComplete),
    address: taskAddressLine(task.property?.address),
    buildingId: null,
    place,
    mode: 'live',
    source: 'jobber',
    jobberTeam: [...new Set(people.map((person) => person.name).filter((name): name is string => Boolean(name)))],
    client: task.client?.name?.trim() || null,
  };
}
