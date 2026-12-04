import { Inject, Injectable, Logger } from '@nestjs/common';
import type { JobberMismatch, JobberMismatchCheck as JobberMismatchCheckView } from '@texasrenters/shared';
import type { JobberMismatchCheck, Prisma } from '@prisma/client';

import { businessDate } from '../../common/business-day';
import { PrismaService } from '../../common/prisma.service';
import { JobberDayService } from './jobber-day.service';
import { mismatchesOf, shiftDay, type DayRead, type PreviousMismatch } from './jobber-mismatch';

/** The days read: the sync's own week back, and the fortnight ahead the office books into. */
export const MISMATCH_DAYS_BACK = 7;
export const MISMATCH_DAYS_AHEAD = 14;
/** A sync that has not finished a run for this long is not reading Jobber; it runs every five minutes. */
const SYNC_STALE_MS = 30 * 60_000;
/** Check now again within this long answers with the check just made. */
const RECHECK_AFTER_MS = 60_000;
const KEEP_DAYS = 60;

type Trigger = JobberMismatchCheckView['trigger'];

/**
 * The daily check that work here and in Jobber agree (2026-12-04).
 *
 * Reads the Day view (`JobberDayService.day`) for every day from a week back to
 * two weeks ahead, lists what is out of step once each, and keeps the list. It
 * reads only what the sync stored -- no call to Jobber, Mapbox, Google or any
 * AI, so nothing is billed -- and writes only its own row.
 */
@Injectable()
export class JobberMismatchCheckService {
  private readonly logger = new Logger(JobberMismatchCheckService.name);
  /** One run at a time for an organization: a second press waits for the first. */
  private readonly running = new Map<string, Promise<JobberMismatchCheckView>>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JobberDayService) private readonly days: JobberDayService,
  ) {}

  /** The last check, or null before the first. */
  async latest(organizationId: string): Promise<JobberMismatchCheckView | null> {
    const row = await this.lastRow(organizationId);
    return row ? viewOf(row) : null;
  }

  async run(organizationId: string, trigger: Trigger, now: Date = new Date()): Promise<JobberMismatchCheckView> {
    const inFlight = this.running.get(organizationId);
    if (inFlight) return inFlight;
    const work = this.check(organizationId, trigger, now).finally(() => this.running.delete(organizationId));
    this.running.set(organizationId, work);
    return work;
  }

  private async check(organizationId: string, trigger: Trigger, now: Date): Promise<JobberMismatchCheckView> {
    const last = await this.lastRow(organizationId);
    // Pressed twice: the answer of a minute ago is the answer.
    if (trigger === 'CONSOLE' && last && now.getTime() - last.checkedAt.getTime() < RECHECK_AFTER_MS) return viewOf(last);

    const today = businessDate(now);
    const from = shiftDay(today, -MISMATCH_DAYS_BACK);
    const to = shiftDay(today, MISMATCH_DAYS_AHEAD);
    const connection = await this.prisma.jobberConnection.findUnique({
      where: { organizationId },
      select: { lastSyncCompletedAt: true },
    });
    const syncCompletedAt = connection?.lastSyncCompletedAt ?? null;
    const syncStale = !syncCompletedAt || now.getTime() - syncCompletedAt.getTime() > SYNC_STALE_MS;

    // One day after another, not all at once: a run is a handful of reads a
    // day, and the console's own requests share the pool.
    const read: DayRead[] = [];
    for (let date = from; date <= to; date = shiftDay(date, 1))
      read.push({ date, comparison: await this.days.day(organizationId, date) });

    const previous = last ? (last.mismatches as unknown as PreviousMismatch[]) : [];
    const { mismatches, otherWork } = mismatchesOf(read, previous, today);

    const row = await this.prisma.jobberMismatchCheck.create({
      data: {
        organizationId,
        trigger,
        checkedAt: now,
        fromDate: new Date(`${from}T00:00:00.000Z`),
        toDate: new Date(`${to}T00:00:00.000Z`),
        syncCompletedAt,
        syncStale,
        mismatches: mismatches as unknown as Prisma.InputJsonValue,
        otherWork,
      },
    });
    await this.prisma.jobberMismatchCheck.deleteMany({
      where: { organizationId, checkedAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } },
    });

    const byState: Record<string, number> = {};
    for (const mismatch of mismatches) byState[mismatch.state] = (byState[mismatch.state] ?? 0) + 1;
    this.logger.log({
      event: 'jobber_mismatch_check',
      trigger,
      from,
      to,
      mismatches: mismatches.length,
      byState,
      otherWork,
      syncStale,
    });
    return viewOf(row);
  }

  private lastRow(organizationId: string) {
    return this.prisma.jobberMismatchCheck.findFirst({
      where: { organizationId },
      orderBy: { checkedAt: 'desc' },
    });
  }
}

function viewOf(row: JobberMismatchCheck): JobberMismatchCheckView {
  return {
    checkedAt: row.checkedAt.toISOString(),
    trigger: row.trigger === 'CONSOLE' ? 'CONSOLE' : 'SCHEDULE',
    from: row.fromDate.toISOString().slice(0, 10),
    to: row.toDate.toISOString().slice(0, 10),
    syncCompletedAt: row.syncCompletedAt?.toISOString() ?? null,
    syncStale: row.syncStale,
    mismatches: row.mismatches as unknown as JobberMismatch[],
    otherWork: row.otherWork,
  };
}
