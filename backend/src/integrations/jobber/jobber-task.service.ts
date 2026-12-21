import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ScheduleDayItem } from '@texasrenters/shared';

import { businessDate } from '../../common/business-day';
import { PrismaService } from '../../common/prisma.service';
import { JobberClient } from './jobber.client';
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
 * Jobber's own, read and shown: nothing here writes to Jobber, makes an
 * inspection, or reaches a technician's phone.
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

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberClient) private readonly client: JobberClient,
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
      select: { payload: true },
    });
    if (!rows.length) return [];
    const byEmail = new Map(
      technicians.filter((person) => person.email).map((person) => [person.email!.trim().toLowerCase(), person] as const),
    );
    return rows.flatMap((row) => {
      const parsed = jobberTaskSchema.safeParse(row.payload);
      const task = parsed.success ? parsed.data : null;
      return task?.startAt ? [toDayItem({ ...task, startAt: task.startAt }, byEmail)] : [];
    });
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

function addressOf(address: NonNullable<JobberTaskPayload['property']>['address']): string | null {
  if (!address) return null;
  const cityState = [address.city, address.province].filter(Boolean).join(', ');
  const locality = [cityState, address.postalCode].filter(Boolean).join(' ');
  return [address.street1, address.street2, locality].filter(Boolean).join(', ') || null;
}

function toDayItem(task: JobberTaskPayload & { startAt: string }, byEmail: ReadonlyMap<string, Person>): ScheduleDayItem {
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
    address: addressOf(task.property?.address),
    buildingId: null,
    mode: 'live',
    source: 'jobber',
    jobberTeam: [...new Set(people.map((person) => person.name).filter((name): name is string => Boolean(name)))],
    client: task.client?.name?.trim() || null,
  };
}
