import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberVisitChangeMode, Prisma, UserRole, type ScheduleItem } from '@prisma/client';
import {
  scheduleItemCompleteSchema,
  scheduleItemCreateSchema,
  supplyStoreLine,
  type ScheduleAssignee,
  type ScheduleDayItem,
  type SupplyStoreOption,
} from '@texasrenters/shared';

import { z } from 'zod';

import type { AuthenticatedUser } from '../../common/auth';
import { businessInstant } from '../../common/business-day';
import { ApplicationError } from '../../common/errors';
import { PrismaService } from '../../common/prisma.service';
import { InspectionMediaStorageService } from '../../technician/inspection-media-storage.service';
import { getJobberConfig } from './jobber.config';

/** A task's photographs, oldest first, as the calendar and its popup read them. */
const WITH_PHOTOS = {
  photos: { select: { id: true, createdAt: true, takenById: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ScheduleItemInclude;

/**
 * Where a task or an event is dragged to on the Schedule (2026-12-23): another day, another time of day,
 * or -- a task only -- from one person to another. Each is said only when it changes; `from` is whose
 * column the card was picked up in, null for Unassigned's, so a task several people share loses only them.
 */
const scheduleItemMoveSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day as YYYY-MM-DD.').optional(),
    startTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM.')
      .nullable()
      .optional(),
    from: z.string().uuid().nullable().optional(),
    to: z.string().uuid().nullable().optional(),
  })
  .refine((move) => move.date !== undefined || move.startTime !== undefined || move.to !== undefined, 'Say where it goes.');

type ItemPhotos = { photos?: { id: string; createdAt: Date; takenById: string | null }[] };

/**
 * Tasks and events made on the Schedule (2026-12-01), as Jobber's calendar has
 * them. The app's own records, scoped to the organization: nothing here is a
 * Jobber visit, calls Jobber, or touches an inspection.
 *
 * A task reaches the phone of whoever it is for since 2026-12-08
 * (`TechnicianTasksService`): they start it when the office asked for its
 * time, photograph the work, and complete it. Every task made since needs that
 * photograph, and the office's own tick is held to it too. What is made here
 * and what the phone reads are the same rows.
 *
 * Made and read only under JOBBER_SCHEDULE_EDITS, and only in the mode it is
 * at: an item made while the office was testing is not read once the switch
 * is `live`, the same fresh start its test changes to visits get.
 */
@Injectable()
export class ScheduleItemService {
  private readonly logger = new Logger(ScheduleItemService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InspectionMediaStorageService) private readonly storage: InspectionMediaStorageService,
  ) {}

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
    // Or a store of this organization's own list (2026-12-29): its address and its place are read here, never sent by the browser.
    const store = input.supplyStoreId
      ? await this.prisma.supplyStore.findFirst({
          where: { id: input.supplyStoreId, organizationId: user.organizationId },
          select: { id: true, name: true, addressLine1: true, city: true, state: true, postalCode: true, latitude: true, longitude: true },
        })
      : null;
    if (input.supplyStoreId && !store) throw new ApplicationError(404, 'SUPPLY_STORE_NOT_FOUND', 'That store is not on your list.');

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
              address: place ? addressOf(place) : store ? supplyStoreLine(store) : null,
              supplyStoreId: store?.id ?? null,
              placeLatitude: store?.latitude ?? null,
              placeLongitude: store?.longitude ?? null,
              // A task is completed with a tick and needs no photograph (the office, 2026-12-29: "just add task
              // complete ... it is just a task"). From 2026-12-08 until then every task needed one. A photograph
              // can still be added on the phone; the column stays for the tasks completed under the old rule.
              photoRequired: false,
              trackTime: input.kind === 'TASK' && input.trackTime,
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
                supplyStoreId: made.supplyStoreId,
                photoRequired: made.photoRequired,
                trackTime: made.trackTime,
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

  /**
   * A task ticked done, or opened again.
   *
   * The office's tick is held to the photograph, as the phone's button is: a
   * task that needs one is not completed without it, by anybody. The clock is
   * the technician's own, so the office may close a tracked task nobody
   * started. A task already completed keeps the time it was completed at.
   */
  async complete(user: AuthenticatedUser, id: string, body: unknown) {
    const mode = this.requireMode();
    const parsed = scheduleItemCompleteSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApplicationError(400, 'SCHEDULE_ITEM_INVALID', 'Say whether it is completed.');
    const { completed } = parsed.data;
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.scheduleItem.findFirst({
        where: { id, organizationId: user.organizationId, mode },
        select: { photoRequired: true, completedAt: true, _count: { select: { photos: true } } },
      });
      if (!item) throw new ApplicationError(404, 'SCHEDULE_ITEM_NOT_FOUND', 'That task or event is not on the Schedule.');
      if (completed && item.completedAt) return { completed };
      if (completed && item.photoRequired && item._count.photos === 0)
        throw new ApplicationError(
          409,
          'SCHEDULE_ITEM_PHOTO_NEEDED',
          'This task needs a photo before it is completed. Whoever it is for adds one on their phone.',
        );
      const { count } = await tx.scheduleItem.updateMany({
        where: { id, organizationId: user.organizationId, mode },
        data: { completedAt: completed ? new Date() : null, completedById: completed ? user.id : null },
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

  /**
   * A task or an event dragged on the Schedule (the office, 2026-12-23: "why i cant drag task cards
   * here?" -- there was nothing to move one with). Its day, its time of day, and for a task who it is
   * for: dropped on another person's column it leaves the one it was picked up in and is theirs.
   *
   * Not once it is completed: a finished task is a record of a day and a person. An event has nobody on
   * it to change. Audited with what it was and what it became. This app's own row: nothing is sent to
   * Jobber, and no provider is asked anything.
   */
  async move(user: AuthenticatedUser, id: string, body: unknown) {
    const mode = this.requireMode();
    const parsed = scheduleItemMoveSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(400, 'SCHEDULE_ITEM_INVALID', parsed.error.issues[0]?.message ?? 'That is not valid.');
    const move = parsed.data;
    if (move.to) {
      const known = new Set((await this.assignees(user.organizationId)).map((person) => person.technicianId));
      if (!known.has(move.to))
        throw new ApplicationError(400, 'SCHEDULE_ITEM_PERSON_UNKNOWN', 'Somebody chosen is not an active technician here.');
    }
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.scheduleItem.findFirst({
        where: { id, organizationId: user.organizationId, mode },
        select: { kind: true, day: true, startTime: true, technicianIds: true, completedAt: true },
      });
      if (!item) throw new ApplicationError(404, 'SCHEDULE_ITEM_NOT_FOUND', 'That task or event is not on the Schedule.');
      if (item.completedAt)
        throw new ApplicationError(409, 'SCHEDULE_ITEM_COMPLETED', 'A completed task stays on its day and with its person.');
      if (move.to !== undefined && item.kind === 'EVENT')
        throw new ApplicationError(400, 'SCHEDULE_ITEM_INVALID', 'An event is for everyone: nobody is assigned to it.');

      const people =
        move.to === undefined
          ? item.technicianIds
          : [...item.technicianIds.filter((person) => person !== move.from && person !== move.to), ...(move.to ? [move.to] : [])];
      const before = { date: item.day.toISOString().slice(0, 10), startTime: item.startTime, technicianIds: item.technicianIds };
      const after = { date: move.date ?? before.date, startTime: move.startTime === undefined ? item.startTime : move.startTime, technicianIds: people };
      const same =
        after.date === before.date &&
        after.startTime === before.startTime &&
        after.technicianIds.length === before.technicianIds.length &&
        after.technicianIds.every((person) => before.technicianIds.includes(person));
      if (same) return { moved: false };

      const { count } = await tx.scheduleItem.updateMany({
        where: { id, organizationId: user.organizationId, mode, completedAt: null },
        data: { day: new Date(`${after.date}T00:00:00.000Z`), startTime: after.startTime, technicianIds: after.technicianIds },
      });
      if (!count) throw new ApplicationError(409, 'SCHEDULE_ITEM_COMPLETED', 'A completed task stays on its day and with its person.');
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'SCHEDULE_ITEM_MOVED',
          entityType: 'ScheduleItem',
          entityId: id,
          metadata: { mode, kind: item.kind, before, after },
        },
      });
      return { moved: true };
    });
  }

  async remove(user: AuthenticatedUser, id: string) {
    const mode = this.requireMode();
    const stored: string[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const item = await tx.scheduleItem.findFirst({
        where: { id, organizationId: user.organizationId, mode },
        select: { kind: true, title: true, day: true, photos: { select: { storageKey: true } } },
      });
      if (!item) throw new ApplicationError(404, 'SCHEDULE_ITEM_NOT_FOUND', 'That task or event is not on the Schedule.');
      stored.push(...(item.photos ?? []).map((photo) => photo.storageKey));
      await tx.scheduleItem.deleteMany({ where: { id, organizationId: user.organizationId, mode } });
      await tx.auditLog.create({
        data: {
          organizationId: user.organizationId,
          actorUserId: user.id,
          action: 'SCHEDULE_ITEM_DELETED',
          entityType: 'ScheduleItem',
          entityId: id,
          metadata: { mode, kind: item.kind, title: item.title, date: item.day.toISOString().slice(0, 10), photos: stored.length },
        },
      });
      return { deleted: true };
    });
    // Its photographs' rows went with it; the stored copies go too, once the delete has held.
    await Promise.all(
      stored.map((key) =>
        this.storage.delete(key).catch(() => this.logger.warn({ event: 'schedule_item_photo_not_deleted', itemId: id })),
      ),
    );
    return result;
  }

  /** A task's photograph, for the office reading the Schedule in the mode the switch is at. */
  async photoContent(user: AuthenticatedUser, id: string, photoId: string) {
    const mode = this.requireMode();
    const photo = await this.prisma.scheduleItemPhoto.findFirst({
      where: { id: photoId, scheduleItemId: id, organizationId: user.organizationId, item: { organizationId: user.organizationId, mode } },
      select: { id: true, storageKey: true, mimeType: true },
    });
    if (!photo) throw new ApplicationError(404, 'SCHEDULE_ITEM_PHOTO_NOT_FOUND', 'That photo is not on this task.');
    return { bytes: await this.storage.get(photo.storageKey), mimeType: photo.mimeType, fileName: `task-photo-${photo.id}` };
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
      include: WITH_PHOTOS,
      orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
    });
    if (!items.length) return [];
    // Somebody on a task who has since left still has a name on it, and so does whoever photographed it.
    const named = items.flatMap((item) => [
      ...item.technicianIds,
      ...(item.photos ?? []).flatMap((photo) => (photo.takenById ? [photo.takenById] : [])),
    ]);
    const missing = [...new Set(named)].filter((id) => !names.has(id));
    const others = missing.length
      ? await this.prisma.userProfile.findMany({
          where: { id: { in: missing }, memberships: { some: { organizationId } } },
          select: { id: true, displayName: true },
        })
      : [];
    const all = new Map([...names, ...others.map((person) => [person.id, person.displayName] as const)]);
    return items.map((item) => toDayItem(item, all));
  }

  /**
   * The stores a task can be at (2026-12-29), by city and street. One read of this app's own table: the list
   * was filled by its migration, and nothing is asked of any service.
   */
  async stores(organizationId: string): Promise<SupplyStoreOption[]> {
    const rows = await this.prisma.supplyStore.findMany({
      where: { organizationId },
      orderBy: [{ name: 'asc' }, { city: 'asc' }, { addressLine1: 'asc' }],
      take: MOST_STORES,
      select: { id: true, name: true, addressLine1: true, city: true, state: true, postalCode: true, phone: true, latitude: true, longitude: true },
    });
    return rows.map((row) => ({ ...row, latitude: Number(row.latitude), longitude: Number(row.longitude) }));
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

/** The most stores read for the picker: every Home Depot in Texas is under two hundred. */
const MOST_STORES = 1000;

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

function toDayItem(item: ScheduleItem & ItemPhotos, names: ReadonlyMap<string, string>): ScheduleDayItem {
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
    // A task at a store: where the store was when it was saved. A property is pinned as the property.
    place:
      !item.propertywareBuildingId && item.placeLatitude != null && item.placeLongitude != null
        ? { latitude: Number(item.placeLatitude), longitude: Number(item.placeLongitude) }
        : null,
    mode: item.mode === JobberVisitChangeMode.TEST ? 'test' : 'live',
    photoRequired: Boolean(item.photoRequired),
    trackTime: Boolean(item.trackTime),
    startedAt: item.startedAt?.toISOString() ?? null,
    completedAt: item.completedAt?.toISOString() ?? null,
    photos: (item.photos ?? []).map((photo) => ({
      id: photo.id,
      takenAt: photo.createdAt.toISOString(),
      takenBy: photo.takenById ? (names.get(photo.takenById) ?? null) : null,
    })),
  };
}
