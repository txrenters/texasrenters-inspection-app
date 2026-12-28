import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  JOB_PAGE_NOTE_MAX,
  JOB_PAGE_NOTE_MOST_FILES,
  JOB_RECEIPT_MAX_BYTES,
  type JobPageNote,
  type JobPageNoteInput,
  type JobPageNotes,
} from '@texasrenters/shared';

import { cleanFileName } from '../admin/invoice-records.service';
import { auditActor, type AuthenticatedUser } from '../common/auth';
import { ApplicationError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { PurchasingFileStorageService } from '../common/purchasing-file-storage.service';
import { sniffReceipt, type UploadedReceipt } from './job-costs.service';

/** How long a link to a note's file lasts: long enough to open, too short to pass around. */
const LINK_SECONDS = 300;

/** `job-note-files/<office>/<note>/<file>`: this app's own ids, so nothing a person typed reaches a key. */
export const noteFileKey = (organizationId: string, noteId: string, fileId: string) =>
  `job-note-files/${organizationId}/${noteId}/${fileId}`;

const NOTE_SELECT = {
  id: true,
  text: true,
  authorId: true,
  createdAt: true,
  editedAt: true,
  files: { orderBy: { createdAt: 'asc' }, select: { id: true, fileName: true, contentType: true, sizeBytes: true } },
} as const;

type NoteRow = Prisma.JobPageNoteGetPayload<{ select: typeof NOTE_SELECT }>;

/**
 * Notes the office leaves on a Jobber job's page in this app (the office,
 * 2026-12-28, with Jobber's Notes card beside ours: "can we add a note add
 * icon here the same as jobber?").
 *
 * Kept in this app only, beside the notes Jobber holds: nothing here calls
 * Jobber, so nothing is billed; a file is one write to the private file
 * storage. Only for a job the sync has a visit of for this organization, as
 * the job's page itself. A note is changed and deleted by whoever wrote it,
 * as an office note on a visit is. Every add, change and removal is audited,
 * without the note's words.
 */
@Injectable()
export class JobPageNotesService {
  private readonly logger = new Logger(JobPageNotesService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PurchasingFileStorageService) private readonly storage: PurchasingFileStorageService,
  ) {}

  async list(user: AuthenticatedUser, jobberJobId: string): Promise<JobPageNotes> {
    const organizationId = user.organizationId;
    await this.assertJob(organizationId, jobberJobId);
    const rows = await this.prisma.jobPageNote.findMany({
      where: { organizationId, jobberJobId },
      orderBy: { createdAt: 'desc' },
      select: NOTE_SELECT,
    });
    const names = await this.names(organizationId, rows);
    return { jobberJobId, notes: rows.map((row) => noteOf(row, names)) };
  }

  async add(user: AuthenticatedUser, jobberJobId: string, input: JobPageNoteInput): Promise<JobPageNote> {
    const organizationId = user.organizationId;
    await this.assertJob(organizationId, jobberJobId);
    const text = wordsOf(input);
    const row = await this.prisma.$transaction(async (tx) => {
      const made = await tx.jobPageNote.create({
        data: { id: randomUUID(), organizationId, jobberJobId, text, authorId: this.personId(user) },
        select: NOTE_SELECT,
      });
      await this.audit(tx, user, 'JOB_PAGE_NOTE_ADDED', made.id, { jobberJobId, length: text.length });
      return made;
    });
    return noteOf(row, await this.names(organizationId, [row]));
  }

  async change(user: AuthenticatedUser, noteId: string, input: JobPageNoteInput): Promise<JobPageNote> {
    const organizationId = user.organizationId;
    const text = wordsOf(input);
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await this.own(tx, user, noteId);
      const updated = await tx.jobPageNote.update({ where: { id: noteId }, data: { text, editedAt: new Date() }, select: NOTE_SELECT });
      await this.audit(tx, user, 'JOB_PAGE_NOTE_CHANGED', noteId, { jobberJobId: before.jobberJobId, lengthBefore: before.text.length, length: text.length });
      return updated;
    });
    return noteOf(row, await this.names(organizationId, [row]));
  }

  async remove(user: AuthenticatedUser, noteId: string) {
    const keys = await this.prisma.$transaction(async (tx) => {
      const before = await this.own(tx, user, noteId);
      const files = await tx.jobPageNoteFile.findMany({ where: { noteId, organizationId: user.organizationId }, select: { storageKey: true } });
      // Its files' rows go with it.
      await tx.jobPageNote.delete({ where: { id: noteId } });
      await this.audit(tx, user, 'JOB_PAGE_NOTE_REMOVED', noteId, { jobberJobId: before.jobberJobId, length: before.text.length, files: files.length });
      return files.map((file) => file.storageKey);
    });
    for (const key of keys) await this.storage.delete(key).catch(() => this.logger.warn({ event: 'job_note_file_not_deleted', noteId }));
    return { id: noteId, removed: true };
  }

  /** A photograph or PDF on the note: at most 10 MB each, ten on a note. Added by whoever wrote the note. */
  async attach(user: AuthenticatedUser, noteId: string, file: UploadedReceipt | undefined): Promise<JobPageNote> {
    const organizationId = user.organizationId;
    if (!file?.buffer?.length) throw new ApplicationError(422, 'JOB_NOTE_FILE_INVALID', 'Choose a file to add.');
    if (file.size > JOB_RECEIPT_MAX_BYTES || file.buffer.length > JOB_RECEIPT_MAX_BYTES)
      throw new ApplicationError(422, 'JOB_NOTE_FILE_TOO_BIG', 'A file is at most 10 MB.');
    const contentType = sniffReceipt(file.buffer);
    if (!contentType) throw new ApplicationError(422, 'JOB_NOTE_FILE_INVALID', 'A file is a photo (JPG, PNG, HEIC) or a PDF.');
    await this.own(this.prisma, user, noteId);
    if (!this.storage.durable()) throw new ApplicationError(503, 'JOB_NOTE_FILE_STORAGE_NOT_CONFIGURED', 'Private file storage is not configured.');

    const fileId = randomUUID();
    const storageKey = noteFileKey(organizationId, noteId, fileId);
    const extension = contentType === 'application/pdf' ? 'pdf' : contentType.split('/')[1]!.replace('jpeg', 'jpg');
    const fileName = cleanFileName(file.originalname, contentType, extension);
    await this.storage.put(storageKey, file.buffer, contentType);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await this.own(tx, user, noteId);
        // Counted where it is written, so two sent at once cannot both be the tenth.
        const held = await tx.jobPageNoteFile.count({ where: { noteId, organizationId } });
        if (held >= JOB_PAGE_NOTE_MOST_FILES)
          throw new ApplicationError(422, 'JOB_NOTE_FILES_FULL', `A note holds at most ${JOB_PAGE_NOTE_MOST_FILES} files.`);
        await tx.jobPageNoteFile.create({
          data: { id: fileId, organizationId, noteId, fileName, contentType, sizeBytes: file.buffer.length, storageKey },
        });
        await this.audit(tx, user, 'JOB_PAGE_NOTE_FILE_ADDED', noteId, { fileId, fileName, contentType, sizeBytes: file.buffer.length });
        return tx.jobPageNote.findUniqueOrThrow({ where: { id: noteId }, select: NOTE_SELECT });
      });
      return noteOf(row, await this.names(organizationId, [row]));
    } catch (error) {
      // Nothing points at the stored copy now: take it away again.
      await this.storage.delete(storageKey).catch(() => this.logger.warn({ event: 'job_note_file_orphaned', noteId }));
      throw error;
    }
  }

  /** A link that opens the file for five minutes; null where files are kept on the API's own disk. */
  async fileLink(user: AuthenticatedUser, fileId: string) {
    const file = await this.fileOf(user, fileId);
    return { url: await this.storage.signedUrl(file.storageKey, LINK_SECONDS, `inline; filename="${file.fileName.replace(/"/g, '')}"`) };
  }

  /** The bytes themselves, for where there is no link to give. */
  async fileContent(user: AuthenticatedUser, fileId: string) {
    const file = await this.fileOf(user, fileId);
    return { bytes: await this.storage.get(file.storageKey), contentType: file.contentType, fileName: file.fileName };
  }

  private async fileOf(user: AuthenticatedUser, fileId: string) {
    const row = await this.prisma.jobPageNoteFile.findFirst({
      where: { id: fileId, organizationId: user.organizationId },
      select: { storageKey: true, contentType: true, fileName: true },
    });
    if (!row) throw new ApplicationError(404, 'JOB_NOTE_FILE_NOT_FOUND', 'That file is not there any more.');
    return row;
  }

  /** The note, when it is this organization's and this person wrote it. */
  private async own(db: Pick<PrismaService, 'jobPageNote'>, user: AuthenticatedUser, noteId: string) {
    const note = await db.jobPageNote.findFirst({
      where: { id: noteId, organizationId: user.organizationId },
      select: { jobberJobId: true, text: true, authorId: true },
    });
    if (!note) throw new ApplicationError(404, 'JOB_PAGE_NOTE_NOT_FOUND', 'That note is not there any more.');
    const me = this.personId(user);
    if (!me || note.authorId !== me) throw new ApplicationError(403, 'JOB_PAGE_NOTE_NOT_YOURS', 'Only whoever wrote a note changes it.');
    return note;
  }

  /** The names of who wrote these notes, of this organization only. */
  private async names(organizationId: string, rows: readonly NoteRow[]) {
    const ids = [...new Set(rows.flatMap((row) => (row.authorId ? [row.authorId] : [])))];
    if (!ids.length) return new Map<string, string>();
    const people = await this.prisma.userProfile.findMany({
      where: { id: { in: ids }, memberships: { some: { organizationId } } },
      select: { id: true, displayName: true },
    });
    return new Map(people.map((person) => [person.id, person.displayName?.trim() || 'Unnamed']));
  }

  /** Only a job the sync has a visit of for this organization, as the job's page itself. */
  private async assertJob(organizationId: string, jobberJobId: string) {
    if (!jobberJobId || jobberJobId.length > 200) throw new ApplicationError(400, 'JOBBER_JOB_ID_REQUIRED', 'Say which job.');
    const known = await this.prisma.$queryRaw<Array<{ found: number }>>`
      SELECT 1 AS found
        FROM "JobberVisitImport" AS visit
       WHERE visit."organizationId" = ${organizationId}::uuid
         AND COALESCE(visit."jobberJobId", visit.payload->'job'->>'id') = ${jobberJobId}
       LIMIT 1
    `;
    if (!known.length) throw new ApplicationError(404, 'JOBBER_JOB_NOT_FOUND', 'That job is not one the sync has from Jobber.');
  }

  /** The person who acted, when it was a person. */
  private personId(user: AuthenticatedUser) {
    return user.principalType === 'API_KEY' ? null : user.id;
  }

  private audit(db: Pick<PrismaService, 'auditLog'>, user: AuthenticatedUser, action: string, entityId: string, metadata: Record<string, unknown>) {
    return db.auditLog.create({
      data: {
        organizationId: user.organizationId,
        ...auditActor(user),
        action,
        entityType: 'JobPageNote',
        entityId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }
}

/** The note's words, trimmed: some, and no more than a note holds. */
function wordsOf(input: JobPageNoteInput | undefined) {
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  if (!text) throw new ApplicationError(422, 'JOB_PAGE_NOTE_INVALID', 'Write the note.');
  if (text.length > JOB_PAGE_NOTE_MAX) throw new ApplicationError(422, 'JOB_PAGE_NOTE_INVALID', `A note is at most ${JOB_PAGE_NOTE_MAX} characters.`);
  return text;
}

function noteOf(row: NoteRow, names: Map<string, string>): JobPageNote {
  const name = row.authorId ? names.get(row.authorId) : undefined;
  return {
    id: row.id,
    text: row.text,
    author: row.authorId && name ? { id: row.authorId, name } : null,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    files: row.files.map((file) => ({ id: file.id, fileName: file.fileName, contentType: file.contentType, sizeBytes: file.sizeBytes })),
  };
}
