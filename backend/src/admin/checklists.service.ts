import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MAX_CHECKLISTS, checklistInputSchema, checklistItemSchema, type Checklist, type ChecklistInput } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

const SELECT = { id: true, name: true, autoAttachJobs: true, items: true, updatedAt: true } satisfies Prisma.ChecklistSelect;
type Row = Prisma.ChecklistGetPayload<{ select: typeof SELECT }>;

/** A stored checklist as it is read: a line that no longer passes is left out, never guessed at. */
export function checklistView(row: Row): Checklist {
  const items = Array.isArray(row.items) ? row.items : [];
  return {
    id: row.id,
    name: row.name,
    autoAttachJobs: row.autoAttachJobs,
    items: items.flatMap((item) => {
      const parsed = checklistItemSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The ids of the checklists that go on every new job made in this app, for
 * the transaction that makes one. One read of this database.
 */
export async function autoAttachedChecklistIds(db: Pick<Prisma.TransactionClient, 'checklist'>, organizationId: string): Promise<string[]> {
  const rows = await db.checklist.findMany({ where: { organizationId, autoAttachJobs: true }, orderBy: { name: 'asc' }, select: { id: true } });
  return rows.map((row) => row.id);
}

/**
 * The office's own checklists (the office, 2026-12-22, with Jobber's Settings
 * > Checklists on screen: "can we have this feature in our app?"): made,
 * changed and deleted here, each change on the audit log. This app's own rows
 * and nothing else: no provider is asked anything.
 */
@Injectable()
export class ChecklistsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(user: Pick<AuthenticatedUser, 'organizationId'>): Promise<Checklist[]> {
    const rows = await this.prisma.checklist.findMany({ where: { organizationId: user.organizationId }, orderBy: { name: 'asc' }, select: SELECT });
    return rows.map(checklistView);
  }

  async create(user: AuthenticatedUser, body: unknown): Promise<Checklist> {
    const input = this.parse(body);
    const organizationId = user.organizationId;
    return this.named(async () =>
      this.prisma.$transaction(async (tx) => {
        if ((await tx.checklist.count({ where: { organizationId } })) >= MAX_CHECKLISTS)
          throw new ApplicationError(409, 'CHECKLIST_LIMIT', `An account holds at most ${MAX_CHECKLISTS} checklists.`);
        const row = await tx.checklist.create({
          data: { organizationId, name: input.name, autoAttachJobs: input.autoAttachJobs, items: input.items as Prisma.InputJsonValue },
          select: SELECT,
        });
        await this.audit(tx, user, 'CHECKLIST_CREATED', row.id, { to: input });
        return checklistView(row);
      }),
    );
  }

  async update(user: AuthenticatedUser, id: string, body: unknown): Promise<Checklist> {
    const input = this.parse(body);
    const organizationId = user.organizationId;
    return this.named(async () =>
      this.prisma.$transaction(async (tx) => {
        const before = await tx.checklist.findFirst({ where: { id, organizationId }, select: SELECT });
        if (!before) throw new ApplicationError(404, 'CHECKLIST_NOT_FOUND', 'That checklist was not found.');
        const from = checklistView(before);
        const same = JSON.stringify({ name: from.name, autoAttachJobs: from.autoAttachJobs, items: from.items }) === JSON.stringify(input);
        if (same) return from;
        const row = await tx.checklist.update({
          where: { id },
          data: { name: input.name, autoAttachJobs: input.autoAttachJobs, items: input.items as Prisma.InputJsonValue },
          select: SELECT,
        });
        await this.audit(tx, user, 'CHECKLIST_CHANGED', id, {
          from: { name: from.name, autoAttachJobs: from.autoAttachJobs, items: from.items },
          to: input,
        });
        return checklistView(row);
      }),
    );
  }

  /** Deleted for good, as Jobber's is. A visit it was on simply no longer reads it. */
  async remove(user: AuthenticatedUser, id: string): Promise<{ id: string }> {
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.checklist.findFirst({ where: { id, organizationId }, select: SELECT });
      if (!before) throw new ApplicationError(404, 'CHECKLIST_NOT_FOUND', 'That checklist was not found.');
      await tx.checklist.delete({ where: { id } });
      await this.audit(tx, user, 'CHECKLIST_DELETED', id, { from: { name: before.name } });
    });
    return { id };
  }

  private parse(body: unknown): ChecklistInput {
    const parsed = checklistInputSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'CHECKLIST_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    return parsed.data;
  }

  /** The unique index on the name, said in words. */
  private async named<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ApplicationError(409, 'CHECKLIST_NAME_TAKEN', 'There is already a checklist by that name.');
      throw error;
    }
  }

  private async audit(db: Pick<Prisma.TransactionClient, 'auditLog'>, user: AuthenticatedUser, action: string, id: string, metadata: object) {
    await db.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action,
        entityType: 'Checklist',
        entityId: id,
        metadata: JSON.parse(JSON.stringify(metadata)) as Prisma.InputJsonObject,
      },
    });
  }
}
