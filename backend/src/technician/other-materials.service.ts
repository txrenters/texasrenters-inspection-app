import { Inject, Injectable } from '@nestjs/common';
import { InspectionStatus, Prisma } from '@prisma/client';
import { MOST_OTHER_MATERIALS, otherMaterialInputSchema, type OtherMaterials } from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

const ENTITY = 'Inspection';

/**
 * What a technician used on a job that was not on the truck (the office,
 * 2026-12-29: "why technician cannot input any materials, why it needs to be
 * search, if the item is not ont truck at least they can record it").
 *
 * - **Theirs only.** A technician reads, adds and takes off items on a visit
 *   they are on now, in their own organization; any other is "not found", the
 *   same answer as one that does not exist. They take off only what they added.
 *   The office reads any visit of its organization and writes nothing here.
 * - **Any kind of visit.** An inspection can use a part as a work order can.
 *   Before, during and after the visit: a receipt is remembered at the truck.
 * - **Once.** The phone makes an item's id; the same one sent again -- an
 *   answer lost on a weak signal -- changes nothing.
 * - **Bounded.** A job holds at most MOST_OTHER_MATERIALS, counted under a
 *   lock so two sent at once cannot pass the limit together.
 * - **Not stock.** No truck's count is read or changed.
 *
 * This app's own rows: nothing is read from or sent to Jobber, and no billed
 * provider is called. Each add and removal is audited with the item's name
 * and amount, which name no person and no way into a home.
 */
@Injectable()
export class OtherMaterialsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async mine(user: AuthenticatedUser, inspectionId: string): Promise<OtherMaterials> {
    await this.assigned(user, inspectionId);
    return this.list(user.organizationId, inspectionId);
  }

  async forOffice(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<OtherMaterials> {
    const visit = await this.prisma.inspection.findFirst({ where: { id: inspectionId, organizationId: user.organizationId }, select: { id: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return this.list(user.organizationId, inspectionId);
  }

  /** One item, kept under the phone's own id. */
  async add(user: AuthenticatedUser, inspectionId: string, materialId: string, body: unknown): Promise<OtherMaterials> {
    const parsed = otherMaterialInputSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(400, 'OTHER_MATERIAL_INVALID', parsed.error.issues[0]?.message ?? 'That item is not valid.');
    await this.assigned(user, inspectionId);
    const organizationId = user.organizationId;
    const kept = () => this.prisma.jobOtherMaterial.findFirst({ where: { id: materialId, inspectionId, organizationId }, select: { id: true } });
    // A retry of an item whose answer was lost: it is already here, as first written.
    if (await kept()) return this.list(organizationId, inspectionId);
    try {
      await this.prisma.$transaction(async (tx) => {
        // One writer a job at a time, for the length of the transaction.
        await tx.$queryRaw`SELECT 1 FROM "Inspection" WHERE "id" = ${inspectionId}::uuid FOR UPDATE`;
        const held = await tx.jobOtherMaterial.count({ where: { inspectionId, organizationId } });
        if (held >= MOST_OTHER_MATERIALS)
          throw new ApplicationError(409, 'OTHER_MATERIALS_FULL', `A job holds at most ${MOST_OTHER_MATERIALS} items written by hand.`);
        await tx.jobOtherMaterial.create({
          data: {
            id: materialId,
            organizationId,
            inspectionId,
            technicianId: user.id,
            name: parsed.data.name,
            quantity: new Prisma.Decimal(parsed.data.quantity),
            note: parsed.data.note,
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            ...auditActor(user),
            action: 'JOB_OTHER_MATERIAL_ADDED',
            entityType: ENTITY,
            entityId: inspectionId,
            metadata: { materialId, name: parsed.data.name, quantity: parsed.data.quantity },
          },
        });
      });
    } catch (error) {
      // The same item sent twice at once: the id let one through, and this is the other.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (await kept()) return this.list(organizationId, inspectionId);
        throw new ApplicationError(409, 'OTHER_MATERIAL_ID_TAKEN', 'That item could not be kept. Add it again.');
      }
      throw error;
    }
    return this.list(organizationId, inspectionId);
  }

  /** Taken off by whoever added it. One already gone is gone: the answer is the list as it stands. */
  async remove(user: AuthenticatedUser, inspectionId: string, materialId: string): Promise<OtherMaterials> {
    await this.assigned(user, inspectionId);
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const item = await tx.jobOtherMaterial.findFirst({
        where: { id: materialId, inspectionId, organizationId },
        select: { id: true, technicianId: true, name: true, quantity: true },
      });
      if (!item) return;
      if (item.technicianId !== user.id)
        throw new ApplicationError(403, 'OTHER_MATERIAL_NOT_YOURS', 'Only whoever added an item takes it off.');
      await tx.jobOtherMaterial.deleteMany({ where: { id: item.id, organizationId } });
      await tx.auditLog.create({
        data: {
          organizationId,
          ...auditActor(user),
          action: 'JOB_OTHER_MATERIAL_REMOVED',
          entityType: ENTITY,
          entityId: inspectionId,
          metadata: { materialId, name: item.name, quantity: Number(item.quantity) },
        },
      });
    });
    return this.list(organizationId, inspectionId);
  }

  private async assigned(user: AuthenticatedUser, inspectionId: string): Promise<void> {
    const visit = await this.prisma.inspection.findFirst({
      where: {
        id: inspectionId,
        organizationId: user.organizationId,
        status: { not: InspectionStatus.CANCELLED },
        assignments: { some: { technicianId: user.id, isCurrent: true } },
      },
      select: { id: true },
    });
    if (!visit) throw new ApplicationError(404, 'ASSIGNED_INSPECTION_NOT_FOUND', 'Assigned inspection was not found.');
  }

  private async list(organizationId: string, inspectionId: string): Promise<OtherMaterials> {
    const rows = await this.prisma.jobOtherMaterial.findMany({
      where: { organizationId, inspectionId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MOST_OTHER_MATERIALS,
      select: { id: true, name: true, quantity: true, note: true, createdAt: true, technicianId: true },
    });
    const ids = [...new Set(rows.map((row) => row.technicianId))];
    const people = ids.length
      ? await this.prisma.userProfile.findMany({
          where: { id: { in: ids }, memberships: { some: { organizationId } } },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(people.map((person) => [person.id, person.displayName?.trim() || null]));
    return {
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        quantity: Number(row.quantity),
        note: row.note,
        addedAt: row.createdAt.toISOString(),
        by: names.get(row.technicianId) ?? null,
      })),
    };
  }
}
