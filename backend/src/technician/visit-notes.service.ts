import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InspectionStatus, Prisma } from '@prisma/client';
import {
  MOST_VISIT_NOTES,
  MOST_VISIT_PHOTOS,
  inspectionIsWorkOrder,
  isVisitPhotoStage,
  visitNoteInputSchema,
  type VisitChecklistFill,
  type VisitChecklists,
  type VisitNotes,
  type VisitPhotoStage,
} from '@texasrenters/shared';

import { ChecklistAnswersService } from '../admin/checklist-answers.service';
import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { InspectionMediaStorageService } from './inspection-media-storage.service';

/** The file multer spooled to disk for one photograph. */
export interface UploadedVisitPhoto {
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

const ENTITY = 'Inspection';

interface Visit {
  id: string;
  inspectionType: string;
  status: InspectionStatus;
}

/**
 * A work order's visit while it runs (the office, 2026-12-28: "when technician
 * press the start visit the ui changed, there is note and submit photos
 * feature, while doing the job, also add a photo for after job", then "how
 * about the checklists?").
 *
 * - **Theirs only.** A technician reads and writes on a visit they are on now,
 *   in their own organization; any other is "not found", the same answer as
 *   one that does not exist. The office reads any visit of its organization
 *   and writes nothing here.
 * - **While it runs.** An entry, a photograph and a checklist answer are taken
 *   only on a visit in progress. What was added is read at any time after.
 * - **Once.** The phone makes an entry's id and a photograph's key; the same
 *   one sent again -- an answer lost on a weak signal -- changes nothing.
 * - **Bounded.** A visit holds at most MOST_VISIT_NOTES entries and
 *   MOST_VISIT_PHOTOS photographs, counted under a lock so two sent at once
 *   cannot pass the limit together.
 * - **A work order only.** An inspection's evidence is its rooms' videos and
 *   photographs; that flow is not touched.
 *
 * This app's own rows and storage: nothing is read from or sent to Jobber, and
 * no billed provider is called. The audit rows count and never quote: a note
 * names people and ways into a home.
 */
@Injectable()
export class VisitNotesService {
  private readonly logger = new Logger(VisitNotesService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InspectionMediaStorageService) private readonly storage: InspectionMediaStorageService,
    @Inject(ChecklistAnswersService) private readonly answers: ChecklistAnswersService,
  ) {}

  /** The entries of a visit the technician is on. */
  async mine(user: AuthenticatedUser, inspectionId: string): Promise<VisitNotes> {
    const visit = await this.assigned(user, inspectionId);
    return this.notes(user.organizationId, visit.id);
  }

  /** The entries of any visit of the office's organization. */
  async forOffice(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string): Promise<VisitNotes> {
    const visit = await this.ofOrganization(user.organizationId, inspectionId);
    return this.notes(user.organizationId, visit.id);
  }

  /** One entry, kept under the phone's own id. Its words can be empty: its photographs follow. */
  async addNote(user: AuthenticatedUser, inspectionId: string, noteId: string, body: unknown): Promise<VisitNotes> {
    const parsed = visitNoteInputSchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ApplicationError(400, 'VISIT_NOTE_INVALID', parsed.error.issues[0]?.message ?? 'That note is not valid.');
    const visit = await this.assigned(user, inspectionId);
    const organizationId = user.organizationId;
    const kept = () => this.prisma.visitNote.findFirst({ where: { id: noteId, inspectionId: visit.id, organizationId }, select: { id: true } });
    // A retry of an entry whose answer was lost: it is already here, as first written.
    if (await kept()) return this.notes(organizationId, visit.id);
    this.running(visit);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, visit.id);
        const held = await tx.visitNote.count({ where: { inspectionId: visit.id, organizationId } });
        if (held >= MOST_VISIT_NOTES)
          throw new ApplicationError(409, 'VISIT_NOTES_FULL', `A visit holds at most ${MOST_VISIT_NOTES} notes.`);
        await tx.visitNote.create({
          data: { id: noteId, organizationId, inspectionId: visit.id, technicianId: user.id, text: parsed.data.text },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            ...auditActor(user),
            action: 'VISIT_NOTE_ADDED',
            entityType: ENTITY,
            entityId: visit.id,
            // How long, never what.
            metadata: { noteId, characters: parsed.data.text.length },
          },
        });
      });
    } catch (error) {
      // The same entry sent twice at once: the id let one through, and this is the other.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (await kept()) return this.notes(organizationId, visit.id);
        throw new ApplicationError(409, 'VISIT_NOTE_ID_TAKEN', 'That note could not be kept. Write it again.');
      }
      throw error;
    }
    return this.notes(organizationId, visit.id);
  }

  /** One photograph on an entry, kept once under the phone's own key. */
  async addPhoto(
    user: AuthenticatedUser,
    inspectionId: string,
    noteId: string,
    body: Record<string, unknown> | undefined,
    file: UploadedVisitPhoto | undefined,
  ): Promise<VisitNotes> {
    try {
      if (!file?.path) throw new ApplicationError(400, 'VISIT_PHOTO_REQUIRED', 'A photo file is required.');
      const extension = PHOTO_TYPES[file.mimetype];
      if (!extension)
        throw new ApplicationError(415, 'VISIT_PHOTO_TYPE_UNSUPPORTED', 'Only photos (jpeg, png, webp, heic) can be added.');
      const idempotencyKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      if (idempotencyKey.length < 8 || idempotencyKey.length > 100)
        throw new ApplicationError(400, 'VISIT_PHOTO_KEY_REQUIRED', 'The photo was sent without its key. Update the app and try again.');
      const stage: VisitPhotoStage | null = isVisitPhotoStage(body?.stage) ? body.stage : null;
      if (!stage)
        throw new ApplicationError(400, 'VISIT_PHOTO_STAGE_REQUIRED', 'Say whether the photo is before, during or after the work.');

      const visit = await this.assigned(user, inspectionId);
      const organizationId = user.organizationId;
      const kept = () =>
        this.prisma.visitNotePhoto.findFirst({ where: { inspectionId: visit.id, organizationId, idempotencyKey }, select: { id: true } });
      // A retry of an upload whose answer was lost: the photograph is already here.
      if (await kept()) return this.notes(organizationId, visit.id);
      this.running(visit);
      const note = await this.prisma.visitNote.findFirst({ where: { id: noteId, inspectionId: visit.id, organizationId }, select: { id: true } });
      if (!note) throw new ApplicationError(404, 'VISIT_NOTE_NOT_FOUND', 'That note is not on this visit.');
      if ((await this.prisma.visitNotePhoto.count({ where: { inspectionId: visit.id, organizationId } })) >= MOST_VISIT_PHOTOS)
        throw new ApplicationError(409, 'VISIT_PHOTOS_FULL', `A visit holds at most ${MOST_VISIT_PHOTOS} photos.`);

      const photoId = randomUUID();
      const storageKey = `${organizationId}/visit-notes/${visit.id}/${photoId}${extension}`;
      await this.storage.putFromFile(storageKey, file.path, file.mimetype);
      try {
        await this.prisma.$transaction(async (tx) => {
          await this.lock(tx, visit.id);
          const held = await tx.visitNotePhoto.count({ where: { inspectionId: visit.id, organizationId } });
          if (held >= MOST_VISIT_PHOTOS)
            throw new ApplicationError(409, 'VISIT_PHOTOS_FULL', `A visit holds at most ${MOST_VISIT_PHOTOS} photos.`);
          await tx.visitNotePhoto.create({
            data: {
              id: photoId,
              organizationId,
              inspectionId: visit.id,
              noteId: note.id,
              stage,
              storageKey,
              mimeType: file.mimetype,
              sizeBytes: file.size,
              idempotencyKey,
              takenById: user.id,
            },
          });
          await tx.auditLog.create({
            data: {
              organizationId,
              ...auditActor(user),
              action: 'VISIT_NOTE_PHOTO_ADDED',
              entityType: ENTITY,
              entityId: visit.id,
              metadata: { noteId: note.id, photoId, stage, mimeType: file.mimetype, sizeBytes: file.size },
            },
          });
        });
      } catch (error) {
        // Nothing points at the stored copy now: take it away again.
        await this.storage.delete(storageKey).catch(() => this.logger.warn({ event: 'visit_photo_orphaned', inspectionId: visit.id }));
        // The same photograph sent twice at once: the unique key let one through, and this is the other.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && (await kept()))
          return this.notes(organizationId, visit.id);
        throw error;
      }
      return this.notes(organizationId, visit.id);
    } finally {
      if (file?.path) await unlink(file.path).catch(() => undefined);
    }
  }

  /** A photograph's bytes, for a visit the technician is on. */
  async photoMine(user: AuthenticatedUser, inspectionId: string, photoId: string) {
    const visit = await this.assigned(user, inspectionId);
    return this.photo(user.organizationId, visit.id, photoId);
  }

  /** A photograph's bytes, for the office. */
  async photoForOffice(user: Pick<AuthenticatedUser, 'organizationId'>, inspectionId: string, photoId: string) {
    const visit = await this.ofOrganization(user.organizationId, inspectionId);
    return this.photo(user.organizationId, visit.id, photoId);
  }

  /** The checklists the office put on the visit, each with what has been answered. One read a checklist; a visit has a few. */
  async checklists(user: AuthenticatedUser, inspectionId: string): Promise<VisitChecklists> {
    const visit = await this.assigned(user, inspectionId);
    const extras = await this.prisma.visitExtras.findFirst({
      where: { inspectionId: visit.id, organizationId: user.organizationId },
      select: { checklists: true },
    });
    const fills: VisitChecklistFill[] = [];
    for (const checklistId of (extras?.checklists ?? []).slice(0, 20)) {
      try {
        fills.push(await this.answers.read(user, visit.id, checklistId));
      } catch (error) {
        // One deleted since it was attached is left out, as the office's window leaves it out.
        if (!(error instanceof ApplicationError)) throw error;
      }
    }
    return { checklists: fills };
  }

  /** A checklist filled in by the technician on the visit, held to its own lines as the office's answers are. */
  async saveChecklist(user: AuthenticatedUser, inspectionId: string, checklistId: string, body: unknown): Promise<VisitChecklistFill> {
    const visit = await this.assigned(user, inspectionId);
    this.running(visit);
    return this.answers.save(user, visit.id, checklistId, body);
  }

  private async assigned(user: AuthenticatedUser, inspectionId: string): Promise<Visit> {
    const visit = await this.prisma.inspection.findFirst({
      where: {
        id: inspectionId,
        organizationId: user.organizationId,
        status: { not: InspectionStatus.CANCELLED },
        assignments: { some: { technicianId: user.id, isCurrent: true } },
      },
      select: { id: true, inspectionType: true, status: true },
    });
    if (!visit) throw new ApplicationError(404, 'ASSIGNED_INSPECTION_NOT_FOUND', 'Assigned inspection was not found.');
    if (!inspectionIsWorkOrder(visit.inspectionType))
      throw new ApplicationError(409, 'VISIT_NOTES_NOT_A_WORK_ORDER', 'Only a work order visit keeps notes and photos this way.');
    return visit;
  }

  private async ofOrganization(organizationId: string, inspectionId: string): Promise<{ id: string }> {
    const visit = await this.prisma.inspection.findFirst({ where: { id: inspectionId, organizationId }, select: { id: true } });
    if (!visit) throw new ApplicationError(404, 'INSPECTION_NOT_FOUND', 'Inspection was not found.');
    return visit;
  }

  private running(visit: Visit): void {
    if (visit.status !== InspectionStatus.IN_PROGRESS)
      throw new ApplicationError(
        409,
        'VISIT_NOT_RUNNING',
        'Notes, photos and checklist answers are taken while the visit is in progress. Start the visit first; a completed one takes no more.',
      );
  }

  /** One writer a visit at a time, for the length of the transaction. */
  private async lock(tx: Prisma.TransactionClient, inspectionId: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`visit-notes:${inspectionId}`}, 0))::text AS locked`;
  }

  private async notes(organizationId: string, inspectionId: string): Promise<VisitNotes> {
    const rows = await this.prisma.visitNote.findMany({
      where: { inspectionId, organizationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MOST_VISIT_NOTES,
      select: {
        id: true,
        text: true,
        createdAt: true,
        technicianId: true,
        photos: { select: { id: true, stage: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    const authors = [...new Set(rows.map((row) => row.technicianId))];
    const named = authors.length
      ? await this.prisma.userProfile.findMany({ where: { id: { in: authors } }, select: { id: true, displayName: true } })
      : [];
    const names = new Map(named.map((profile) => [profile.id, profile.displayName]));
    return {
      notes: rows
        // An entry whose photographs never arrived, and that says nothing, is not shown.
        .filter((row) => row.text.trim() || row.photos.length)
        .map((row) => ({
          id: row.id,
          text: row.text,
          createdAt: row.createdAt.toISOString(),
          by: names.get(row.technicianId) ?? null,
          photos: row.photos.flatMap((photo) =>
            isVisitPhotoStage(photo.stage) ? [{ id: photo.id, stage: photo.stage, createdAt: photo.createdAt.toISOString() }] : [],
          ),
        })),
    };
  }

  private async photo(organizationId: string, inspectionId: string, photoId: string) {
    const photo = await this.prisma.visitNotePhoto.findFirst({
      where: { id: photoId, inspectionId, organizationId },
      select: { id: true, storageKey: true, mimeType: true },
    });
    if (!photo) throw new ApplicationError(404, 'VISIT_PHOTO_NOT_FOUND', 'That photo is not on this visit.');
    return { bytes: await this.storage.get(photo.storageKey), mimeType: photo.mimeType, fileName: `visit-photo-${photo.id}` };
  }
}
