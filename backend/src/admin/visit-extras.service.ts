import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { NO_VISIT_EXTRAS, visitExtrasSchema, visitLineItemSchema, type VisitExtras } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22: "can we also add checklists and line items? this one is for in
 * app test only"). One row a visit, written whole by its Edit visit window.
 *
 * Kept here and nowhere else. A visit Jobber has is refused: its checklists
 * and line items are Jobber's, and a second copy here would say something
 * else. Nothing is sent to Jobber, no invoice reads it, and no provider is
 * asked anything: a read is two reads of this database, a save a transaction.
 */
@Injectable()
export class VisitExtrasService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<VisitExtras> {
    await this.visit(this.prisma, user.organizationId, inspectionId);
    const row = await this.prisma.visitExtras.findFirst({
      where: { inspectionId, organizationId: user.organizationId },
      select: { checklists: true, lineItems: true },
    });
    return row ? stored(row) : NO_VISIT_EXTRAS;
  }

  async save(user: AuthenticatedUser, inspectionId: string, body: unknown): Promise<VisitExtras> {
    const parsed = visitExtrasSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'VISIT_EXTRAS_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const to = parsed.data;
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const visit = await this.visit(tx, organizationId, inspectionId);
      if (visit.jobberVisitId)
        throw new ApplicationError(409, 'VISIT_EXTRAS_JOBBER_VISIT', 'Jobber has this visit: its checklists and line items are changed in Jobber.');
      const before = await tx.visitExtras.findFirst({ where: { inspectionId, organizationId }, select: { checklists: true, lineItems: true } });
      const from = before ? stored(before) : NO_VISIT_EXTRAS;
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const data = { checklists: to.checklists, lineItems: to.lineItems as Prisma.InputJsonValue };
      await tx.visitExtras.upsert({ where: { inspectionId }, create: { inspectionId, organizationId, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'VISIT_EXTRAS_CHANGED',
          entityType: 'Inspection',
          entityId: inspectionId,
          metadata: JSON.parse(JSON.stringify({ from, to })) as Prisma.InputJsonObject,
        },
      });
    });
    return this.read(user, inspectionId);
  }

  /** The visit, of the caller's organization, or a 404: no other organization's is read or written. */
  private async visit(db: Pick<Prisma.TransactionClient, 'inspection'>, organizationId: string, inspectionId: string) {
    const visit = await db.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true, jobberVisitId: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return visit;
  }
}

/** What is stored, read as it was validated going in; a line that no longer passes is left out, never guessed at. */
function stored(row: { checklists: string[]; lineItems: Prisma.JsonValue }): VisitExtras {
  const checklists = visitExtrasSchema.shape.checklists.safeParse(row.checklists);
  const lines = Array.isArray(row.lineItems) ? row.lineItems : [];
  return {
    checklists: checklists.success ? checklists.data : [],
    lineItems: lines.flatMap((line) => {
      const parsed = visitLineItemSchema.safeParse(line);
      return parsed.success ? [parsed.data] : [];
    }),
  };
}
