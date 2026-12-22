import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { visitScheduleLaterInputSchema, type VisitScheduleLater } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/**
 * Jobber's "Schedule later", for a visit only this app has (the office,
 * 2026-12-22, with Jobber's Edit visit beside ours: "when i click unscheduled
 * later, it should not take off the assign technician").
 *
 * A visit here always has a day, so this is a mark on the visit's own row of
 * extras that says the day is not meant. Marked, the Schedule leaves it off
 * the calendar (`jobber-day.service.ts`) and lists it in Unscheduled
 * (`admin.service.ts`, `withScheduledLater`); whoever is on it stays on it,
 * and nothing else about the visit changes. Kept here only: a visit Jobber
 * has is refused, and nothing is sent to Jobber.
 */
@Injectable()
export class VisitScheduleLaterService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<VisitScheduleLater> {
    await this.visit(this.prisma, user.organizationId, inspectionId);
    return { later: await this.stored(this.prisma, user.organizationId, inspectionId) };
  }

  async save(user: AuthenticatedUser, inspectionId: string, body: unknown): Promise<VisitScheduleLater> {
    const parsed = visitScheduleLaterInputSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApplicationError(400, 'VISIT_SCHEDULE_LATER_INVALID', 'Say whether the visit is scheduled later.');
    const to = parsed.data.later;
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const visit = await this.visit(tx, organizationId, inspectionId);
      const from = await this.stored(tx, organizationId, inspectionId);
      // Nothing to take off a visit Jobber has: it is never marked.
      if (from === to) return;
      if (visit.jobberVisitId)
        throw new ApplicationError(409, 'VISIT_SCHEDULE_LATER_JOBBER_VISIT', 'Jobber has this visit: it is scheduled later in Jobber.');
      await tx.visitExtras.upsert({
        where: { inspectionId },
        create: { inspectionId, organizationId, scheduleLater: to },
        update: { scheduleLater: to },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'VISIT_SCHEDULE_LATER_CHANGED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: { from, to } as Prisma.InputJsonObject,
        },
      });
    });
    return { later: to };
  }

  /** The visit, of the caller's organization, or a 404: no other organization's is read or written. */
  private async visit(db: Pick<Prisma.TransactionClient, 'inspection'>, organizationId: string, inspectionId: string) {
    const visit = await db.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true, jobberVisitId: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return visit;
  }

  private async stored(db: Pick<Prisma.TransactionClient, 'visitExtras'>, organizationId: string, inspectionId: string): Promise<boolean> {
    const row = await db.visitExtras.findFirst({ where: { inspectionId, organizationId }, select: { scheduleLater: true } });
    return row?.scheduleLater === true;
  }
}
