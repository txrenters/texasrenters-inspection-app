import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  NO_VISIT_REMINDER,
  VISIT_REMINDER_GRACE_MS,
  visitReminderDue,
  visitReminderInputSchema,
  type VisitReminder,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { BUSINESS_TIME_ZONE } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { UPCOMING_INSPECTION_STATUSES } from '../common/inspection-done';
import { PrismaService } from '../common/prisma.service';
import { MobilePushService } from '../realtime/mobile-push.service';

const DAY_MS = 24 * 60 * 60_000;

const clock = new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TIME_ZONE, hour: 'numeric', minute: '2-digit' });

/** What the phone is told: the visit by its title, and when it starts on the Texas clock. */
export const reminderWords = (title: string | null, startAt: Date, minutesBefore: number): string => {
  const name = title?.trim() || 'Your visit';
  return minutesBefore === 0 ? `${name} starts now.` : `${name} starts at ${clock.format(startAt)}.`;
};

/**
 * Jobber's "Team reminder", for a visit only this app has (the office,
 * 2026-12-22, of what Edit visit drew as "Coming next": "okay do it"): how
 * long before its start to remind whoever is on it, kept on the visit's own
 * row of extras, and the notification itself.
 *
 * Kept and sent here only. A visit Jobber has is refused: its reminder is
 * Jobber's. Nothing goes to Jobber and no billed provider is called: a
 * reminder is one push to the phone of the person on the visit, through the
 * sender every other notification of this app uses.
 */
@Injectable()
export class VisitReminderService {
  private readonly logger = new Logger(VisitReminderService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MobilePushService) private readonly push: MobilePushService,
  ) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<VisitReminder> {
    await this.visit(this.prisma, user.organizationId, inspectionId);
    return this.stored(this.prisma, user.organizationId, inspectionId);
  }

  async save(user: AuthenticatedUser, inspectionId: string, body: unknown): Promise<VisitReminder> {
    const parsed = visitReminderInputSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(400, 'VISIT_REMINDER_INVALID', parsed.error.issues[0]?.message ?? 'That is not valid.');
    const to = parsed.data.minutesBefore;
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const visit = await this.visit(tx, organizationId, inspectionId);
      if (visit.jobberVisitId)
        throw new ApplicationError(409, 'VISIT_REMINDER_JOBBER_VISIT', 'Jobber has this visit: its team reminder is set in Jobber.');
      const from = (await this.stored(tx, organizationId, inspectionId)).minutesBefore;
      if (from === to) return;
      // Another time is another reminder: what was sent for the old one does not hold this one back.
      const data = { reminderMinutes: to, reminderSentFor: null };
      await tx.visitExtras.upsert({ where: { inspectionId }, create: { inspectionId, organizationId, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'VISIT_REMINDER_CHANGED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: { from, to } as Prisma.InputJsonObject,
        },
      });
    });
    return this.read(user, inspectionId);
  }

  /**
   * Sends every reminder whose moment has come, once. Called once a minute,
   * under the system tenant: the rows are every organization's, each sent to
   * the person on its own visit.
   *
   * A visit is reminded of when it is still to come, has an hour (Anytime has
   * no moment to count back from), is this app's own, and somebody is on it.
   * The row is claimed before the push -- an update that only one caller can
   * win -- so two copies of this server running the same minute send one.
   */
  async sendDue(now = new Date()): Promise<number> {
    const rows = await this.prisma.visitExtras.findMany({
      where: {
        reminderMinutes: { not: null },
        inspection: {
          jobberVisitId: null,
          status: { in: UPCOMING_INSPECTION_STATUSES },
          // The furthest a reminder reaches ahead is a day; the nearest behind is its few minutes of grace.
          scheduledStartAt: { gte: new Date(now.getTime() - VISIT_REMINDER_GRACE_MS), lte: new Date(now.getTime() + DAY_MS + 60_000) },
          assignments: { some: { isCurrent: true } },
        },
      },
      select: {
        inspectionId: true,
        reminderMinutes: true,
        reminderSentFor: true,
        inspection: {
          select: {
            scheduledStartAt: true,
            jobberVisitTitle: true,
            assignments: { where: { isCurrent: true }, select: { technicianId: true }, take: 1 },
          },
        },
      },
    });
    let sent = 0;
    for (const row of rows) {
      const startAt = row.inspection.scheduledStartAt;
      const technicianId = row.inspection.assignments[0]?.technicianId;
      if (!startAt || !technicianId || row.reminderMinutes === null) continue;
      if (row.reminderSentFor?.getTime() === startAt.getTime()) continue;
      if (!visitReminderDue(startAt, row.reminderMinutes, now)) continue;
      const claimed = await this.prisma.visitExtras.updateMany({
        where: {
          inspectionId: row.inspectionId,
          reminderMinutes: row.reminderMinutes,
          OR: [{ reminderSentFor: null }, { reminderSentFor: { not: startAt } }],
        },
        data: { reminderSentFor: startAt },
      });
      if (claimed.count !== 1) continue;
      await this.push.send('VISIT_REMINDER', technicianId, row.inspectionId, reminderWords(row.inspection.jobberVisitTitle, startAt, row.reminderMinutes));
      sent += 1;
    }
    if (sent) this.logger.log({ event: 'visit_reminders_sent', count: sent });
    return sent;
  }

  /** The visit, of the caller's organization, or a 404: no other organization's is read or written. */
  private async visit(db: Pick<Prisma.TransactionClient, 'inspection'>, organizationId: string, inspectionId: string) {
    const visit = await db.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true, jobberVisitId: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return visit;
  }

  private async stored(db: Pick<Prisma.TransactionClient, 'visitExtras'>, organizationId: string, inspectionId: string): Promise<VisitReminder> {
    const row = await db.visitExtras.findFirst({ where: { inspectionId, organizationId }, select: { reminderMinutes: true, reminderSentFor: true } });
    if (!row) return NO_VISIT_REMINDER;
    return { minutesBefore: row.reminderMinutes, sentFor: row.reminderSentFor?.toISOString() ?? null };
  }
}
