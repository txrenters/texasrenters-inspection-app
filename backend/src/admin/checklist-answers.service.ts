import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  answerProblem,
  checklistAnswerSchema,
  checklistAnswersInputSchema,
  checklistItemSchema,
  standingAnswers,
  type ChecklistAnswer,
  type ChecklistItem,
  type VisitChecklistFill,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

type Db = Pick<Prisma.TransactionClient, 'inspection' | 'visitExtras' | 'checklist' | 'visitChecklistAnswers' | 'userProfile'>;

/** A checklist's stored lines, read as they were validated going in. */
export function storedItems(value: Prisma.JsonValue): ChecklistItem[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const parsed = checklistItemSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Stored answers, read as they were validated going in; one that no longer passes is left out. */
export function storedAnswers(value: Prisma.JsonValue): ChecklistAnswer[] {
  return (Array.isArray(value) ? value : []).flatMap((answer) => {
    const parsed = checklistAnswerSchema.safeParse(answer);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * A checklist filled in on a visit (the office, 2026-12-22: "okay do it make
 * sure it is done"). Read and saved one checklist a visit, for a checklist
 * that is on that visit; the answers are the visit's own.
 *
 * Every answer is held to the line it answers -- its kind, a dropdown's own
 * choices -- before anything is stored, and one refused refuses the whole
 * save, so half a form is never kept. What is stored is only what says
 * something: an emptied box takes its answer away. The audit row counts the
 * answers and never carries them: a technician's notes name people and ways in.
 *
 * This app's own rows: nothing is read from or sent to Jobber.
 */
@Injectable()
export class ChecklistAnswersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async read(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string, checklistId: string): Promise<VisitChecklistFill> {
    return this.fill(this.prisma, user.organizationId, inspectionId, checklistId);
  }

  async save(user: AuthenticatedUser, inspectionId: string, checklistId: string, body: unknown): Promise<VisitChecklistFill> {
    const parsed = checklistAnswersInputSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'CHECKLIST_ANSWERS_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const { items, answers: before } = await this.on(tx, organizationId, inspectionId, checklistId);
      for (const answer of parsed.data.answers) {
        const problem = answerProblem(items[answer.index], answer);
        if (problem) throw new ApplicationError(400, 'CHECKLIST_ANSWER_REFUSED', problem, [{ path: `answers.${answer.index}`, message: problem }]);
      }
      const to = standingAnswers(items, parsed.data.answers).sort((a, b) => a.index - b.index);
      const from = standingAnswers(items, before).sort((a, b) => a.index - b.index);
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      const data = { answers: to as Prisma.InputJsonValue, savedById: user.principalType === 'API_KEY' ? null : user.id };
      await tx.visitChecklistAnswers.upsert({
        where: { inspectionId_checklistId: { inspectionId, checklistId } },
        create: { inspectionId, checklistId, organizationId, ...data },
        update: data,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'VISIT_CHECKLIST_ANSWERED',
          entityType: 'Inspection',
          entityId: inspectionId,
          // How many, never what: an answer is free text about a home and the people in it.
          metadata: { checklistId, answeredBefore: from.length, answered: to.length },
        },
      });
    });
    return this.read(user, inspectionId, checklistId);
  }

  /** The checklist as it is on that visit, with what was stored: 404 for another organization's visit or checklist, or one not on the visit. */
  private async on(db: Pick<Db, 'inspection' | 'visitExtras' | 'checklist' | 'visitChecklistAnswers'>, organizationId: string, inspectionId: string, checklistId: string) {
    const visit = await db.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    const extras = await db.visitExtras.findFirst({ where: { inspectionId, organizationId }, select: { checklists: true } });
    const checklist = extras?.checklists.includes(checklistId)
      ? await db.checklist.findFirst({ where: { id: checklistId, organizationId }, select: { id: true, name: true, items: true } })
      : null;
    if (!checklist) throw new ApplicationError(404, 'CHECKLIST_NOT_ON_VISIT', 'That checklist is not on this visit.');
    const row = await db.visitChecklistAnswers.findFirst({
      where: { inspectionId, checklistId, organizationId },
      select: { answers: true, savedById: true, updatedAt: true },
    });
    return { checklist, items: storedItems(checklist.items), answers: row ? storedAnswers(row.answers) : [], row };
  }

  private async fill(db: Db, organizationId: string, inspectionId: string, checklistId: string): Promise<VisitChecklistFill> {
    const { checklist, items, answers, row } = await this.on(db, organizationId, inspectionId, checklistId);
    const savedBy = row?.savedById ? await db.userProfile.findFirst({ where: { id: row.savedById }, select: { displayName: true } }) : null;
    return {
      checklist: { id: checklist.id, name: checklist.name, items },
      answers: standingAnswers(items, answers),
      savedAt: row?.updatedAt.toISOString() ?? null,
      savedBy: savedBy?.displayName ?? null,
    };
  }
}
