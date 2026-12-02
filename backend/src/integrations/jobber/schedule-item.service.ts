import { Inject, Injectable } from '@nestjs/common';
import { JobberVisitChangeMode, Prisma, UserRole, type ScheduleItem } from '@prisma/client';
import {
  scheduleItemCompleteSchema,
  scheduleItemCreateSchema,
  type ScheduleAssignee,
  type ScheduleDayItem,
} from '@texasrenters/shared';

import type { AuthenticatedUser } from '../../common/auth';
import { businessInstant } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { getJobberConfig } from './jobber.config';

/**
 * Tasks and events made on the Schedule (2026-12-01), as Jobber's calendar has
 * them. The app's own records, scoped to the organization: nothing here is a
 * Jobber visit, calls Jobber, or touches an inspection, so nothing reaches a
 * technician's phone.
 *
 * Made and read only under JOBBER_SCHEDULE_EDITS, and only in the mode it is
 * at: an item made while the office was testing is not read once the switch
 * is `live`, the same fresh start its test changes to visits get.
 */
@Injectable()
export class ScheduleItemService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** One press of Save makes one item: the same `requestKey` again returns the one it made. */
  async create(user: AuthenticatedUser, body: unknown): Promise<ScheduleDayItem> {
    const mode = this.requireMode();
    const parsed = scheduleItemCreateSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(
        400,
        'SCHEDULE_ITEM_INVALID',
        parsed.error.issues[0]?.message ?? 'That is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      );
    const input = parsed.data;
    const assignees = await this.assignees(user.organizationId);
    const known = new Set(assignees.map((person) => person.technicianId));
    if (input.technicianIds.some((id) => !known.has(id)))
      throw new ApplicationError(400, 'SCHEDULE_ITEM_PERSON_UNKNOWN', 'Somebody chosen is not an active technician here.');
    // Where it is, read from this organization's own property: the browser names one, and never writes an address.
    const place = input.propertywareBuildingId
      ? await this.prisma.propertywareBuilding.findFirst({
          where: { id: input.propertywareBuildingId, organizationId: user.organizationId },
          select: { id: true, name: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true },
        })
      : null;
    if (input.propertywareBuildingId && !place) throw new ApplicationError(404, 'PROPERTY_NOT_FOUND', 'That property is not one of yours.');

    const existing = () =>
      this.prisma.scheduleItem.findFirst({ where: { organizationId: user.organizationId, requestKey: input.requestKey } });
    let item = await existing();
    if (!item) {
      try {
        item = await this.prisma.$transaction(async (tx) => {
          const made = await tx.scheduleItem.create({
            data: {
              organizationId: user.organizationId,
              kind: input.kind,
              mode,
              title: input.title,
              details: input.details,
              day: new Date(`${input.date}T00:00:00.000Z`),
              startTime: input.startTime,
              durationMinutes: Math.round(input.durationHours * 60),
              technicianIds: input.technicianIds,
              propertywareBuildingId: place?.id ?? null,
              address: place ? addressOf(place) : null,
              requestKey: input.requestKey,
              createdById: user.id,
            },
          });
          await tx.auditLog.create({
            data: {
              organizationId: user.organizationId,
              actorUserId: user.id,
              action: 'SCHEDULE_ITEM_CREATED',
              entityType: 'ScheduleItem',
              entityId: made.id,
              metadata: {
                kind: made.kind,
                mode,
                title: made.title,
                date: input.date,
                startTime: made.startTime,
                durationMinutes: made.durationMinutes,
                technicianIds: made.technicianIds,
                propertywareBuildingId: made.propertywareBuildingId,
              },
            },
          });
          return made;
        });
      } catch (error) {
        // Two presses of Save at once: the unique key let one through, and this is the other.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
        item = await existing();
        if (!item) throw error;
      }
    }
    return toDayItem(item, new Map(assignees.map((person) => [person.technicianId, person.name])));
  }

  /** A task ticked done, or opened again. */
  async complete(user: AuthenticatedUser, id: string, body: unknown) {
    const mode = this.requireMode();
    const parsed = scheduleItemCompleteSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApplicationError(400, 'SCHEDULE_ITEM_INVALID', 'Say whether it is completed.');
    const { completed } = parsed.data;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.scheduleItem.updateMany({
        where: { id, organizationId: user.organizationId, mode },
        data: { completedAt: completed ? new Date() : null },
      });
      if (!count) throw new ApplicationError(404, 'SCHEDULE_ITEM_NOT_FOUND', 'That task or event is not on the Schedule.');
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: completed ? 'SCHEDULE_ITEM_COMPLETED' : 'SCHEDULE_ITEM_REOPENED',
          entityType: 'ScheduleItem',
          entityId: id,
          metadata: { mode },
        },
      });
      return { completed };
    });
  }

  async remove(user: AuthenticatedUser, id: string) {
    const mode = this.requireMode();
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.scheduleItem.findFirst({
        where: { id, organizationId: user.organizationId, mode },
        select: { kind: true, title: true, day: true },
      });
      if (!item) throw new ApplicationError(404, 'SCHEDULE_ITEM_NOT_FOUND', 'That task or event is not on the Schedule.');
      await tx.scheduleItem.deleteMany({ where: { id, organizationId: user.organizationId, mode } });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'SCHEDULE_ITEM_DELETED',
          entityType: 'ScheduleItem',
          entityId: id,
          metadata: { mode, kind: item.kind, title: item.title, date: item.day.toISOString().slice(0, 10) },
        },
      });
      return { deleted: true };
    });
  }

  /** A Texas day's tasks and events, in the mode the switch is at. Nothing while it is off. */
  async forDay(
    organizationId: string,
    date: string,
    names: ReadonlyMap<string, string>,
  ): Promise<ScheduleDayItem[]> {
    const mode = this.mode();
    if (!mode) return [];
    const items = await this.prisma.scheduleItem.findMany({
      where: { organizationId, mode, day: new Date(`${date}T00:00:00.000Z`) },
      orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
    });
    if (!items.length) return [];
    // Somebody on a task who has since left still has a name on it.
    const missing = [...new Set(items.flatMap((item) => item.technicianIds))].filter((id) => !names.has(id));
    const others = missing.length
      ? await this.prisma.userProfile.findMany({
          where: { id: { in: missing }, memberships: { some: { organizationId } } },
          select: { id: true, displayName: true },
        })
      : [];
    const all = new Map([...names, ...others.map((person) => [person.id, person.displayName] as const)]);
    return items.map((item) => toDayItem(item, all));
  }

  /** Who a task can be given to: the organization's active technicians, by name. */
  async assignees(organizationId: string): Promise<ScheduleAssignee[]> {
    const people = await this.prisma.userProfile.findMany({
      where: { isActive: true, memberships: { some: { organizationId, role: UserRole.INSPECTION_TECHNICIAN } } },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
    });
    return people.map((person) => ({ technicianId: person.id, name: person.displayName }));
  }

  private mode(): JobberVisitChangeMode | null {
    const { scheduleEdits } = getJobberConfig();
    return scheduleEdits === 'test' ? JobberVisitChangeMode.TEST : scheduleEdits === 'live' ? JobberVisitChangeMode.LIVE : null;
  }

  private requireMode(): JobberVisitChangeMode {
    const mode = this.mode();
    if (!mode)
      throw new ApplicationError(
        409,
        'JOBBER_SCHEDULE_EDITS_OFF',
        'Making a task or an event on the Schedule is not switched on yet.',
      );
    return mode;
  }
}

/** A property's address on one line, as the console writes one; its name when it has no street. */
function addressOf(place: {
  name: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
}): string {
  const cityState = [place.city, place.state].filter(Boolean).join(', ');
  const locality = [cityState, place.postalCode].filter(Boolean).join(' ');
  return [place.addressLine1, place.addressLine2, locality].filter(Boolean).join(', ') || place.name;
}

function toDayItem(item: ScheduleItem, names: ReadonlyMap<string, string>): ScheduleDayItem {
  const date = item.day.toISOString().slice(0, 10);
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    details: item.details,
    date,
    startAt: item.startTime ? businessInstant(date, `${item.startTime}:00`).toISOString() : null,
    durationMinutes: item.durationMinutes,
    team: item.technicianIds.map((technicianId) => ({ technicianId, name: names.get(technicianId) ?? 'Technician' })),
    completed: Boolean(item.completedAt),
    address: item.address ?? null,
    buildingId: item.propertywareBuildingId ?? null,
    mode: item.mode === JobberVisitChangeMode.TEST ? 'test' : 'live',
  };
}
