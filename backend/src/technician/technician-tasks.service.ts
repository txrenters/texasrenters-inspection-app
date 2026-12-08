import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobberVisitChangeMode, Prisma, ScheduleItemKind } from '@prisma/client';
import {
  MOST_TASK_PHOTOS,
  TASK_BLOCKER_WORDS,
  taskBlocker,
  taskClockSchema,
  taskClockTime,
  taskTrackedMinutes,
  type TechnicianTask,
  type TechnicianTasks,
} from '@texasrenters/shared';

import { auditActor, type AuthenticatedUser } from '../common/auth';
import { businessDate, businessInstant } from '../common/business-day';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { getJobberConfig } from '../integrations/jobber/jobber.config';
import { InspectionMediaStorageService } from './inspection-media-storage.service';

/** The file multer spooled to disk for one photograph. */
export interface UploadedTaskPhoto {
  path: string;
  mimetype: string;
  size: number;
  originalname: string;
}

const PHOTO_TYPES: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heic',
};

const WITH_PHOTOS = {
  photos: { select: { id: true, createdAt: true, takenById: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ScheduleItemInclude;

type TaskRecord = Prisma.ScheduleItemGetPayload<{ include: typeof WITH_PHOTOS }>;

const ENTITY = 'ScheduleItem';

/**
 * The Schedule's tasks on the phone of whoever they are for (2026-12-08).
 *
 * A task made on the Schedule reached nobody: it was a note on the office's
 * calendar. Here the technician it is assigned to reads it, starts it when the
 * office asked for its time, photographs the work, and completes it.
 *
 * - **Theirs only.** Every read and write asks for a task in the caller's
 *   organization with the caller among `technicianIds`; anything else is "not
 *   one of yours", the same answer as a task that does not exist.
 * - **In the mode the Schedule is in.** The office sees a task under
 *   JOBBER_SCHEDULE_EDITS `test` or `live`; the phone sees the same ones, and
 *   none while the switch is off.
 * - **Each step once.** Start keeps the first time it was given. A photograph
 *   is stored under the phone's own key, so a retried upload returns the one
 *   already kept. Completed twice is completed once.
 * - **Audited.** Started, photographed and completed each write a row.
 *
 * Nothing billed is called: one storage write a photograph, and the database.
 */
@Injectable()
export class TechnicianTasksService {
  private readonly logger = new Logger(TechnicianTasksService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InspectionMediaStorageService) private readonly storage: InspectionMediaStorageService,
  ) {}

  /** The caller's tasks on a Texas day; today when none is named. */
  async mine(user: AuthenticatedUser, date?: string): Promise<TechnicianTasks> {
    const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : businessDate();
    const mode = this.mode();
    if (!mode) return { date: day, tasks: [] };
    const items = await this.prisma.scheduleItem.findMany({
      where: { ...this.theirs(user, mode), day: new Date(`${day}T00:00:00.000Z`) },
      include: WITH_PHOTOS,
      orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
    });
    const names = await this.names(user.organizationId, items);
    return { date: day, tasks: items.map((item) => toTask(item, names)) };
  }

  async one(user: AuthenticatedUser, id: string): Promise<TechnicianTask> {
    const item = await this.taskOf(user, id);
    return toTask(item, await this.names(user.organizationId, [item]));
  }

  /** The clock starts: once, at the first time given. */
  async start(user: AuthenticatedUser, id: string, body: unknown): Promise<TechnicianTask> {
    const said = this.clock(body);
    const item = await this.taskOf(user, id);
    if (!item.trackTime)
      throw new ApplicationError(409, 'TASK_TIME_NOT_TRACKED', 'The time of this task is not tracked, so there is nothing to start.');
    if (item.completedAt) throw new ApplicationError(409, 'TASK_COMPLETED', 'This task is already completed.');
    if (!item.startedAt) {
      const at = taskClockTime(said, new Date());
      await this.prisma.$transaction(async (tx) => {
        // Only the first start writes: two phones on one task, or a retry, change nothing.
        const { count } = await tx.scheduleItem.updateMany({
          where: { id: item.id, organizationId: user.organizationId, startedAt: null },
          data: { startedAt: at, startedById: user.id },
        });
        if (!count) return;
        await this.audit(tx, user, 'SCHEDULE_TASK_STARTED', item.id, { startedAt: at.toISOString(), phoneSaid: said ?? null });
      });
    }
    return this.one(user, id);
  }

  /** One photograph of the work, kept once under the phone's own key. */
  async addPhoto(
    user: AuthenticatedUser,
    id: string,
    body: Record<string, unknown> | undefined,
    file: UploadedTaskPhoto | undefined,
  ): Promise<TechnicianTask> {
    try {
      if (!file?.path) throw new ApplicationError(400, 'TASK_PHOTO_REQUIRED', 'A photo file is required.');
      const extension = PHOTO_TYPES[file.mimetype];
      if (!extension)
        throw new ApplicationError(415, 'TASK_PHOTO_TYPE_UNSUPPORTED', 'Only photos (jpeg, png, webp, heic) can be added.');
      const idempotencyKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      if (idempotencyKey.length < 8 || idempotencyKey.length > 100)
        throw new ApplicationError(400, 'TASK_PHOTO_KEY_REQUIRED', 'The photo was sent without its key. Update the app and try again.');

      const item = await this.taskOf(user, id);
      const kept = () =>
        this.prisma.scheduleItemPhoto.findFirst({
          where: { scheduleItemId: item.id, organizationId: user.organizationId, idempotencyKey },
          select: { id: true },
        });
      // A retry of an upload whose answer was lost: the photograph is already here.
      if (await kept()) return this.one(user, id);
      if (item.completedAt)
        throw new ApplicationError(409, 'TASK_COMPLETED', 'This task is completed. Nothing more is added to it.');
      if (item.photos.length >= MOST_TASK_PHOTOS)
        throw new ApplicationError(409, 'TASK_PHOTOS_FULL', `A task holds at most ${MOST_TASK_PHOTOS} photos.`);

      const photoId = randomUUID();
      const storageKey = `${user.organizationId}/schedule-tasks/${item.id}/${photoId}${extension}`;
      await this.storage.putFromFile(storageKey, file.path, file.mimetype);
      try {
        await this.prisma.$transaction(async (tx) => {
          // One at a time per task, so two sent at once cannot pass the limit together.
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`schedule-task-photos:${item.id}`}, 0))::text AS locked`;
          const held = await tx.scheduleItemPhoto.count({ where: { scheduleItemId: item.id, organizationId: user.organizationId } });
          if (held >= MOST_TASK_PHOTOS)
            throw new ApplicationError(409, 'TASK_PHOTOS_FULL', `A task holds at most ${MOST_TASK_PHOTOS} photos.`);
          await tx.scheduleItemPhoto.create({
            data: {
              id: photoId,
              organizationId: user.organizationId,
              scheduleItemId: item.id,
              storageKey,
              mimeType: file.mimetype,
              sizeBytes: file.size,
              idempotencyKey,
              takenById: user.id,
            },
          });
          await this.audit(tx, user, 'SCHEDULE_TASK_PHOTO_ADDED', item.id, { photoId, mimeType: file.mimetype, sizeBytes: file.size });
        });
      } catch (error) {
        // Nothing points at the stored copy now: take it away again.
        await this.storage.delete(storageKey).catch(() => this.logger.warn({ event: 'task_photo_orphaned', taskId: item.id }));
        // The same photograph sent twice at once: the unique key let one through, and this is the other.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && (await kept())) return this.one(user, id);
        throw error;
      }
      return this.one(user, id);
    } finally {
      if (file?.path) await unlink(file.path).catch(() => undefined);
    }
  }

  /** A photograph's bytes, for a task the caller is on. */
  async photoContent(user: AuthenticatedUser, id: string, photoId: string) {
    const item = await this.taskOf(user, id);
    const photo = await this.prisma.scheduleItemPhoto.findFirst({
      where: { id: photoId, scheduleItemId: item.id, organizationId: user.organizationId },
      select: { id: true, storageKey: true, mimeType: true },
    });
    if (!photo) throw new ApplicationError(404, 'TASK_PHOTO_NOT_FOUND', 'That photo is not on this task.');
    return { bytes: await this.storage.get(photo.storageKey), mimeType: photo.mimeType, fileName: `task-photo-${photo.id}` };
  }

  /** Completed: with its photograph, and after its start when its time is tracked. */
  async complete(user: AuthenticatedUser, id: string, body: unknown): Promise<TechnicianTask> {
    const said = this.clock(body);
    const item = await this.taskOf(user, id);
    if (!item.completedAt) {
      const blocker = taskBlocker(item);
      if (blocker) throw new ApplicationError(409, `TASK_${blocker}`, TASK_BLOCKER_WORDS[blocker]);
      const now = new Date();
      const claimed = taskClockTime(said, now);
      // Never before it began: a phone whose clock slipped back would give a task a negative time.
      const at = item.startedAt && claimed < item.startedAt ? now : claimed;
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.scheduleItem.updateMany({
          where: { id: item.id, organizationId: user.organizationId, completedAt: null },
          data: { completedAt: at, completedById: user.id },
        });
        if (!count) return;
        await this.audit(tx, user, 'SCHEDULE_ITEM_COMPLETED', item.id, {
          mode: item.mode,
          by: 'TECHNICIAN',
          completedAt: at.toISOString(),
          phoneSaid: said ?? null,
          photos: item.photos.length,
          trackedMinutes: item.trackTime
            ? taskTrackedMinutes({ startedAt: item.startedAt?.toISOString(), completedAt: at.toISOString() })
            : null,
        });
      });
    }
    return this.one(user, id);
  }

  /** What the phone said the time was, or nothing; a body that is not one is refused. */
  private clock(body: unknown): string | undefined {
    const parsed = taskClockSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApplicationError(400, 'TASK_TIME_INVALID', 'That is not a time.');
    return parsed.data.at;
  }

  private theirs(user: AuthenticatedUser, mode: JobberVisitChangeMode): Prisma.ScheduleItemWhereInput {
    return { organizationId: user.organizationId, kind: ScheduleItemKind.TASK, mode, technicianIds: { has: user.id } };
  }

  /** The task, if it is the caller's: somebody else's, or another office's, is simply not there. */
  private async taskOf(user: AuthenticatedUser, id: string): Promise<TaskRecord> {
    const mode = this.mode();
    const item = mode
      ? await this.prisma.scheduleItem.findFirst({ where: { ...this.theirs(user, mode), id }, include: WITH_PHOTOS })
      : null;
    if (!item) throw new ApplicationError(404, 'TASK_NOT_FOUND', 'That task is not one of yours.');
    return item;
  }

  /** Everybody named on these tasks, by id: who they are for, and who took each photograph. */
  private async names(organizationId: string, items: readonly TaskRecord[]): Promise<Map<string, string>> {
    const ids = [...new Set(items.flatMap((item) => [...item.technicianIds, ...item.photos.flatMap((photo) => (photo.takenById ? [photo.takenById] : []))]))];
    if (!ids.length) return new Map();
    const people = await this.prisma.userProfile.findMany({
      where: { id: { in: ids }, memberships: { some: { organizationId } } },
      select: { id: true, displayName: true },
    });
    return new Map(people.map((person) => [person.id, person.displayName]));
  }

  private mode(): JobberVisitChangeMode | null {
    const { scheduleEdits } = getJobberConfig();
    return scheduleEdits === 'test' ? JobberVisitChangeMode.TEST : scheduleEdits === 'live' ? JobberVisitChangeMode.LIVE : null;
  }

  private audit(db: Pick<Prisma.TransactionClient, 'auditLog'>, user: AuthenticatedUser, action: string, taskId: string, metadata: Record<string, unknown>) {
    return db.auditLog.create({
      data: { organizationId: user.organizationId, ...auditActor(user), action, entityType: ENTITY, entityId: taskId, metadata: metadata as never },
    });
  }
}

function toTask(item: TaskRecord, names: ReadonlyMap<string, string>): TechnicianTask {
  const date = item.day.toISOString().slice(0, 10);
  return {
    id: item.id,
    title: item.title,
    details: item.details,
    date,
    startAt: item.startTime ? businessInstant(date, `${item.startTime}:00`).toISOString() : null,
    durationMinutes: item.durationMinutes,
    address: item.address ?? null,
    team: item.technicianIds.map((id) => names.get(id) ?? 'Technician'),
    photoRequired: item.photoRequired,
    trackTime: item.trackTime,
    startedAt: item.startedAt?.toISOString() ?? null,
    completedAt: item.completedAt?.toISOString() ?? null,
    photos: item.photos.map((photo) => ({
      id: photo.id,
      takenAt: photo.createdAt.toISOString(),
      takenBy: photo.takenById ? (names.get(photo.takenById) ?? null) : null,
    })),
  };
}
