import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  NO_VISIT_EXTRAS,
  checklistItemSchema,
  checklistQuestionCount,
  standingAnswers,
  visitExtrasInputSchema,
  visitLineItemSchema,
  type VisitExtras,
  type VisitLineItem,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { storedAnswers } from './checklist-answers.service';

type Db = Pick<Prisma.TransactionClient, 'inspection' | 'visitExtras' | 'checklist' | 'visitChecklistAnswers'>;

/**
 * The checklists and line items of a visit only this app has (the office,
 * 2026-12-22: "can we also add checklists and line items? this one is for in
 * app test only"). One row a visit, written whole by its Edit visit window.
 * A checklist is one of the office's own (`checklists.service.ts`), held by
 * its id; one deleted since is left out on a read.
 *
 * Kept here and nowhere else. A visit Jobber has is refused: its checklists
 * and line items are Jobber's, and a second copy here would say something
 * else. Nothing is sent to Jobber, no invoice reads it, and no provider is
 * asked anything: a read is three reads of this database, a save a transaction.
 */
@Injectable()
export class VisitExtrasService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<VisitExtras> {
    await this.visit(this.prisma, user.organizationId, inspectionId);
    return this.stored(this.prisma, user.organizationId, inspectionId);
  }

  async save(user: AuthenticatedUser, inspectionId: string, body: unknown): Promise<VisitExtras> {
    const parsed = visitExtrasInputSchema.safeParse(body ?? {});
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
      // Only the organization's own checklists: an id of another's, or of none, is refused.
      const known = to.checklistIds.length
        ? await tx.checklist.count({ where: { organizationId, id: { in: to.checklistIds } } })
        : 0;
      if (known !== to.checklistIds.length)
        throw new ApplicationError(400, 'VISIT_EXTRAS_CHECKLIST_UNKNOWN', 'One of those checklists no longer exists. Open the window again.');
      const before = await this.stored(tx, organizationId, inspectionId);
      const from = { checklistIds: before.checklists.map((checklist) => checklist.id), lineItems: before.lineItems };
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const data = { checklists: to.checklistIds, lineItems: to.lineItems as Prisma.InputJsonValue };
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
  private async visit(db: Pick<Db, 'inspection'>, organizationId: string, inspectionId: string) {
    const visit = await db.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true, jobberVisitId: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return visit;
  }

  /** What is stored, in the order it was attached, each checklist by the name it has now. */
  private async stored(db: Pick<Db, 'visitExtras' | 'checklist' | 'visitChecklistAnswers'>, organizationId: string, inspectionId: string): Promise<VisitExtras> {
    const row = await db.visitExtras.findFirst({ where: { inspectionId, organizationId }, select: { checklists: true, lineItems: true } });
    if (!row) return NO_VISIT_EXTRAS;
    const found = row.checklists.length
      ? await db.checklist.findMany({ where: { organizationId, id: { in: row.checklists } }, select: { id: true, name: true, items: true } })
      : [];
    const byId = new Map(found.map((checklist) => [checklist.id, checklist] as const));
    // What has been answered on this visit (2026-12-22), counted against each checklist as it is now.
    const filled = row.checklists.length
      ? await db.visitChecklistAnswers.findMany({ where: { inspectionId, organizationId }, select: { checklistId: true, answers: true } })
      : [];
    const answersOf = new Map(filled.map((one) => [one.checklistId, storedAnswers(one.answers)] as const));
    return {
      checklists: row.checklists.flatMap((id) => {
        const checklist = byId.get(id);
        if (!checklist) return [];
        const items = (Array.isArray(checklist.items) ? checklist.items : []).flatMap((item) => {
          const parsed = checklistItemSchema.safeParse(item);
          return parsed.success ? [parsed.data] : [];
        });
        return [
          {
            id,
            name: checklist.name,
            questions: checklistQuestionCount(items),
            answered: standingAnswers(items, answersOf.get(id) ?? []).length,
          },
        ];
      }),
      lineItems: storedLines(row.lineItems),
    };
  }
}

/** A stored line that no longer passes is left out, never guessed at. */
function storedLines(value: Prisma.JsonValue): VisitLineItem[] {
  return (Array.isArray(value) ? value : []).flatMap((line) => {
    const parsed = visitLineItemSchema.safeParse(line);
    return parsed.success ? [parsed.data] : [];
  });
}
