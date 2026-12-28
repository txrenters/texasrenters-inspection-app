import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Reflector } from '@nestjs/core';
import { InspectionStatus, Prisma } from '@prisma/client';
import { MOST_VISIT_NOTES, MOST_VISIT_PHOTOS, UserRole, unansweredRequired, type ChecklistItem } from '@texasrenters/shared';

import { VisitNotesController } from '../src/admin/visit-notes.controller';
import { PermissionsGuard, type AuthenticatedUser } from '../src/common/auth';
import { VisitNotesService } from '../src/technician/visit-notes.service';

/**
 * A work order's visit while it runs (the office, 2026-12-28): notes and
 * photographs added by the technician on it and nobody else, only while it is
 * in progress, once however often they are sent, within the visit's limits,
 * and counted -- never quoted -- on the audit log. Ids and wording invented.
 */

const ORG = '40000000-0000-4000-8000-000000000001';
const VISIT = '40000000-0000-4000-8000-000000000010';
const TECH = '40000000-0000-4000-8000-000000000030';
const NOTE = '40000000-0000-4000-8000-000000000050';
const LIST = '40000000-0000-4000-8000-000000000060';
const AT = new Date('2026-12-28T16:00:00.000Z');

const technician: AuthenticatedUser = {
  id: TECH,
  authUserId: 'auth-tech',
  organizationId: ORG,
  displayName: 'Earl Test',
  roles: [UserRole.INSPECTION_TECHNICIAN],
  permissions: [] as AuthenticatedUser['permissions'],
  mustChangePassword: false,
  principalType: 'USER',
};

function harness({
  visit = { id: VISIT, inspectionType: 'MAINTENANCE', status: InspectionStatus.IN_PROGRESS } as object | null,
  keptNote = null as { id: string } | null,
  keptPhoto = null as { id: string } | null,
  notesHeld = 0,
  photosHeld = 0,
  rows = [] as object[],
  attached = [LIST],
} = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ locked: '' }]),
    visitNote: { count: jest.fn().mockResolvedValue(notesHeld), create: jest.fn().mockResolvedValue({}) },
    visitNotePhoto: { count: jest.fn().mockResolvedValue(photosHeld), create: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    inspection: { findFirst: jest.fn().mockResolvedValue(visit) },
    visitNote: { findFirst: jest.fn().mockResolvedValue(keptNote), findMany: jest.fn().mockResolvedValue(rows) },
    visitNotePhoto: { findFirst: jest.fn().mockResolvedValue(keptPhoto), count: jest.fn().mockResolvedValue(photosHeld) },
    visitExtras: { findFirst: jest.fn().mockResolvedValue({ checklists: attached }) },
    userProfile: { findMany: jest.fn().mockResolvedValue([{ id: TECH, displayName: 'Earl Test' }]) },
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const storage = { putFromFile: jest.fn().mockResolvedValue(undefined), delete: jest.fn().mockResolvedValue(undefined), get: jest.fn().mockResolvedValue(Buffer.from('x')) };
  const answers = { read: jest.fn().mockResolvedValue({ checklist: { id: LIST, name: 'Repair', items: [] }, answers: [], savedAt: null, savedBy: null }), save: jest.fn().mockResolvedValue({}) };
  const service = new VisitNotesService(prisma as never, storage as never, answers as never);
  return { service, prisma, tx, storage, answers };
}

/** A real file on disk, as multer leaves one: the service deletes it whatever happens. */
function spooled(mimetype = 'image/jpeg') {
  const path = join(mkdtempSync(join(tmpdir(), 'visit-photo-')), 'upload');
  writeFileSync(path, 'photo');
  return { path, mimetype, size: 5, originalname: 'photo.jpg' };
}

describe("a note on a work order's visit", () => {
  it('is kept under the phone id, for this organization, visit and technician, and audited by its length alone', async () => {
    const { service, prisma, tx } = harness();
    await service.addNote(technician, VISIT, NOTE, { text: '  Replaced the kitchen tap. Key under the mat.  ' });

    expect(tx.visitNote.create.mock.calls[0][0].data).toEqual({
      id: NOTE,
      organizationId: ORG,
      inspectionId: VISIT,
      technicianId: TECH,
      text: 'Replaced the kitchen tap. Key under the mat.',
    });
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ organizationId: ORG, actorUserId: TECH, action: 'VISIT_NOTE_ADDED', entityType: 'Inspection', entityId: VISIT });
    expect(JSON.stringify(audit)).not.toContain('Key under the mat');
    // Their own visits only: the read that finds it is scoped to the organization and to them.
    const where = prisma.inspection.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({ id: VISIT, organizationId: ORG, assignments: { some: { technicianId: TECH, isCurrent: true } } });
  });

  it('is not there for a technician who is not on the visit', async () => {
    const { service, tx } = harness({ visit: null });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).rejects.toMatchObject({ status: 404, code: 'ASSIGNED_INSPECTION_NOT_FOUND' });
    await expect(service.mine(technician, VISIT)).rejects.toMatchObject({ status: 404 });
    expect(tx.visitNote.create).not.toHaveBeenCalled();
  });

  it('is refused on an inspection, whose evidence is its rooms', async () => {
    const { service, tx } = harness({ visit: { id: VISIT, inspectionType: 'MOVE_OUT', status: InspectionStatus.IN_PROGRESS } });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).rejects.toMatchObject({ status: 409, code: 'VISIT_NOTES_NOT_A_WORK_ORDER' });
    expect(tx.visitNote.create).not.toHaveBeenCalled();
  });

  it.each([InspectionStatus.SCHEDULED, InspectionStatus.TECHNICIAN_SUBMITTED])('is refused on a visit that is %s', async (status) => {
    const { service, tx } = harness({ visit: { id: VISIT, inspectionType: 'MAINTENANCE', status } });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).rejects.toMatchObject({ status: 409, code: 'VISIT_NOT_RUNNING' });
    expect(tx.visitNote.create).not.toHaveBeenCalled();
  });

  it('sent again changes nothing, even after the visit was completed', async () => {
    const { service, tx } = harness({ keptNote: { id: NOTE }, visit: { id: VISIT, inspectionType: 'MAINTENANCE', status: InspectionStatus.TECHNICIAN_SUBMITTED } });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).resolves.toEqual({ notes: [] });
    expect(tx.visitNote.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('is refused once the visit holds as many as it may, counted under the lock', async () => {
    const { service, tx } = harness({ notesHeld: MOST_VISIT_NOTES });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).rejects.toMatchObject({ status: 409, code: 'VISIT_NOTES_FULL' });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.visitNote.create).not.toHaveBeenCalled();
  });

  it('is refused when it is longer than a note may be', async () => {
    const { service } = harness();
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x'.repeat(4001) })).rejects.toMatchObject({ status: 400, code: 'VISIT_NOTE_INVALID' });
  });

  it('answers a second of the same sent at once with the one kept', async () => {
    const { service, prisma, tx } = harness();
    tx.visitNote.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }));
    prisma.visitNote.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: NOTE });
    await expect(service.addNote(technician, VISIT, NOTE, { text: 'x' })).resolves.toEqual({ notes: [] });
  });
});

describe("a photograph on a visit's note", () => {
  const body = { idempotencyKey: 'photo-key-0001', stage: 'AFTER' };

  it('is stored under the organization and the visit, kept with its stage, and its spooled file is removed', async () => {
    const { service, tx, storage } = harness({ keptNote: { id: NOTE } });
    const file = spooled();
    await service.addPhoto(technician, VISIT, NOTE, body, file);

    const [key, path, type] = storage.putFromFile.mock.calls[0];
    expect(key).toMatch(new RegExp(`^${ORG}/visit-notes/${VISIT}/[0-9a-f-]{36}\\.jpg$`));
    expect(path).toBe(file.path);
    expect(type).toBe('image/jpeg');
    expect(tx.visitNotePhoto.create.mock.calls[0][0].data).toMatchObject({
      organizationId: ORG,
      inspectionId: VISIT,
      noteId: NOTE,
      stage: 'AFTER',
      storageKey: key,
      idempotencyKey: 'photo-key-0001',
      takenById: TECH,
    });
    expect(tx.auditLog.create.mock.calls[0][0].data).toMatchObject({ action: 'VISIT_NOTE_PHOTO_ADDED', entityId: VISIT, actorUserId: TECH });
    expect(existsSync(file.path)).toBe(false);
  });

  it('sent again is the one already kept: nothing is stored twice', async () => {
    const { service, storage, tx } = harness({ keptNote: { id: NOTE }, keptPhoto: { id: 'photo-1' } });
    await service.addPhoto(technician, VISIT, NOTE, body, spooled());
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(tx.visitNotePhoto.create).not.toHaveBeenCalled();
  });

  it('is refused without a file, a key, a stage, or as something that is not a photo', async () => {
    const { service, storage } = harness({ keptNote: { id: NOTE } });
    await expect(service.addPhoto(technician, VISIT, NOTE, body, undefined)).rejects.toMatchObject({ code: 'VISIT_PHOTO_REQUIRED' });
    await expect(service.addPhoto(technician, VISIT, NOTE, { stage: 'AFTER' }, spooled())).rejects.toMatchObject({ code: 'VISIT_PHOTO_KEY_REQUIRED' });
    await expect(service.addPhoto(technician, VISIT, NOTE, { idempotencyKey: 'photo-key-0001', stage: 'LATER' }, spooled())).rejects.toMatchObject({
      code: 'VISIT_PHOTO_STAGE_REQUIRED',
    });
    await expect(service.addPhoto(technician, VISIT, NOTE, body, spooled('application/pdf'))).rejects.toMatchObject({ status: 415 });
    expect(storage.putFromFile).not.toHaveBeenCalled();
  });

  it('is refused on a note that is not on this visit, and on a visit that is not running', async () => {
    const stray = harness({ keptNote: null });
    await expect(stray.service.addPhoto(technician, VISIT, NOTE, body, spooled())).rejects.toMatchObject({ status: 404, code: 'VISIT_NOTE_NOT_FOUND' });
    expect(stray.storage.putFromFile).not.toHaveBeenCalled();

    const done = harness({ keptNote: { id: NOTE }, visit: { id: VISIT, inspectionType: 'MAINTENANCE', status: InspectionStatus.TECHNICIAN_SUBMITTED } });
    await expect(done.service.addPhoto(technician, VISIT, NOTE, body, spooled())).rejects.toMatchObject({ status: 409, code: 'VISIT_NOT_RUNNING' });
    expect(done.storage.putFromFile).not.toHaveBeenCalled();
  });

  it('is refused on a full visit before anything is stored', async () => {
    const { service, storage } = harness({ keptNote: { id: NOTE }, photosHeld: MOST_VISIT_PHOTOS });
    const file = spooled();
    await expect(service.addPhoto(technician, VISIT, NOTE, body, file)).rejects.toMatchObject({ status: 409, code: 'VISIT_PHOTOS_FULL' });
    expect(storage.putFromFile).not.toHaveBeenCalled();
    expect(existsSync(file.path)).toBe(false);
  });

  it('takes the stored copy away again when the row could not be written', async () => {
    const { service, tx, storage } = harness({ keptNote: { id: NOTE } });
    tx.visitNotePhoto.create.mockRejectedValueOnce(new Error('database away'));
    await expect(service.addPhoto(technician, VISIT, NOTE, body, spooled())).rejects.toThrow('database away');
    expect(storage.delete).toHaveBeenCalledWith(storage.putFromFile.mock.calls[0][0]);
  });

  it('is read only from the visit it is on, in the organization asking', async () => {
    const { service, prisma } = harness({ keptPhoto: null });
    await expect(service.photoMine(technician, VISIT, 'photo-9')).rejects.toMatchObject({ status: 404, code: 'VISIT_PHOTO_NOT_FOUND' });
    expect(prisma.visitNotePhoto.findFirst.mock.calls[0][0].where).toEqual({ id: 'photo-9', inspectionId: VISIT, organizationId: ORG });
  });
});

describe("a visit's notes as they are read", () => {
  it('are oldest first with who wrote them, and leave out an entry that says and shows nothing', async () => {
    const rows = [
      { id: 'n1', text: 'Before I started', createdAt: AT, technicianId: TECH, photos: [{ id: 'p1', stage: 'BEFORE', createdAt: AT }] },
      { id: 'n2', text: '', createdAt: AT, technicianId: TECH, photos: [] },
      { id: 'n3', text: '', createdAt: AT, technicianId: TECH, photos: [{ id: 'p2', stage: 'AFTER', createdAt: AT }] },
    ];
    const { service, prisma } = harness({ rows });
    const read = await service.mine(technician, VISIT);
    expect(read.notes.map((note) => note.id)).toEqual(['n1', 'n3']);
    expect(read.notes[0]).toMatchObject({ by: 'Earl Test', photos: [{ id: 'p1', stage: 'BEFORE' }] });
    expect(prisma.visitNote.findMany.mock.calls[0][0].where).toEqual({ inspectionId: VISIT, organizationId: ORG });
  });

  it('are read by the office for a visit of its own organization, and only with leave to read inspections', async () => {
    const { service, prisma } = harness();
    await service.forOffice({ organizationId: ORG }, VISIT);
    expect(prisma.inspection.findFirst.mock.calls[0][0].where).toEqual({ id: VISIT, organizationId: ORG });

    const other = harness({ visit: null });
    await expect(other.service.forOffice({ organizationId: ORG }, VISIT)).rejects.toMatchObject({ status: 404, code: 'INSPECTION_NOT_FOUND' });

    const reflector = new Reflector();
    for (const handler of ['read', 'photoContent'] as const)
      expect(reflector.get('permissions', VisitNotesController.prototype[handler])).toEqual(['inspections:read']);
    expect(PermissionsGuard).toBeDefined();
  });
});

describe("a visit's checklists on the phone", () => {
  it('are the ones the office attached, read for a visit the technician is on', async () => {
    const { service, answers } = harness();
    const read = await service.checklists(technician, VISIT);
    expect(read.checklists).toHaveLength(1);
    expect(answers.read).toHaveBeenCalledWith(technician, VISIT, LIST);
  });

  it('are answered only while the visit runs, and only by somebody on it', async () => {
    const running = harness();
    await running.service.saveChecklist(technician, VISIT, LIST, { answers: [] });
    expect(running.answers.save).toHaveBeenCalledWith(technician, VISIT, LIST, { answers: [] });

    const done = harness({ visit: { id: VISIT, inspectionType: 'MAINTENANCE', status: InspectionStatus.TECHNICIAN_SUBMITTED } });
    await expect(done.service.saveChecklist(technician, VISIT, LIST, { answers: [] })).rejects.toMatchObject({ code: 'VISIT_NOT_RUNNING' });
    expect(done.answers.save).not.toHaveBeenCalled();

    const stranger = harness({ visit: null });
    await expect(stranger.service.saveChecklist(technician, VISIT, LIST, { answers: [] })).rejects.toMatchObject({ status: 404 });
    expect(stranger.answers.save).not.toHaveBeenCalled();
  });

  it('names the required questions still unanswered, and never a picture or a signature', () => {
    const line = (kind: ChecklistItem['kind'], label: string, required: boolean): ChecklistItem => ({ kind, label, options: [], required });
    const items = [line('SHORT_ANSWER', 'Time spent', true), line('CHECKBOX', 'Tenant was home', true), line('IMAGES', 'Photos', true), line('LONG_ANSWER', 'Other', false)];
    const fill = { checklist: { id: LIST, name: 'Repair', items }, answers: [{ index: 0, label: 'Time spent', value: '45 min' }], savedAt: null, savedBy: null };
    expect(unansweredRequired(fill)).toEqual(['Tenant was home']);
  });
});
