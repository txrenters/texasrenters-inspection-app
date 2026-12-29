import {
  CHECKLIST_ITEM_KINDS,
  VISIT_PHOTO_STAGES,
  type ChecklistAnswer,
  type OfficeJobNotes,
  type OtherMaterialInput,
  type OtherMaterials,
  type VisitChecklistFill,
  type VisitChecklists,
  type VisitNotes,
} from '@texasrenters/shared';
import { z } from 'zod';

import { uploadPhotoFile } from '../../media/task-photo-upload';
import { ApiRefusalError } from '../../storage/offline-record-cache';
import type { VisitPhotoToSend, VisitWorkRepository } from '../contracts';
import { requestJson } from './repositories';

const visit = (inspectionId: string) => `/api/v1/technician/inspections/${encodeURIComponent(inspectionId)}`;

const notesSchema = z.object({
  notes: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      createdAt: z.string(),
      by: z.string().nullable(),
      photos: z.array(z.object({ id: z.string(), stage: z.enum(VISIT_PHOTO_STAGES), createdAt: z.string() })),
    }),
  ),
});

const fillSchema = z.object({
  checklist: z.object({
    id: z.string(),
    name: z.string(),
    items: z.array(
      z.object({ kind: z.enum(CHECKLIST_ITEM_KINDS), label: z.string(), options: z.array(z.string()), required: z.boolean() }),
    ),
  }),
  answers: z.array(z.object({ index: z.number(), label: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) })),
  savedAt: z.string().nullable(),
  savedBy: z.string().nullable(),
});

const officeNotesSchema = z.object({
  notes: z.array(
    z.object({
      id: z.string(),
      source: z.enum(['APP', 'JOBBER']),
      text: z.string(),
      author: z.string().nullable(),
      createdAt: z.string().nullable(),
      files: z.number(),
    }),
  ),
});

const otherMaterialsSchema = z.object({
  items: z.array(
    z.object({ id: z.string(), name: z.string(), quantity: z.number(), note: z.string(), addedAt: z.string(), by: z.string().nullable() }),
  ),
});

/** A server from before this was built has no such route: there is nothing to show yet. */
const noRoute = (error: unknown) => error instanceof ApiRefusalError && error.status === 404 && error.code !== 'ASSIGNED_INSPECTION_NOT_FOUND';

/**
 * A work order's visit while it runs (2026-12-28). There is no technician in
 * these paths or bodies: the server reads who is asking from the session, and
 * a visit that is not theirs is not there.
 *
 * Each of these is one request to this app's own API, made on a press or when
 * the visit's screen opens. None reaches Jobber or a billed provider, and a
 * photograph is one stored file. Nothing is held for later: with no signal the
 * screen keeps what was not sent and offers it again.
 */
export class ApiVisitWorkRepository implements VisitWorkRepository {
  async notes(inspectionId: string): Promise<VisitNotes> {
    try {
      return notesSchema.parse(await requestJson(`${visit(inspectionId)}/visit-notes`));
    } catch (error) {
      if (noRoute(error)) return { notes: [] };
      throw error;
    }
  }

  async addNote(inspectionId: string, noteId: string, text: string): Promise<VisitNotes> {
    return notesSchema.parse(
      await requestJson(`${visit(inspectionId)}/visit-notes/${encodeURIComponent(noteId)}`, { method: 'PUT', body: JSON.stringify({ text }) }),
    );
  }

  async addPhoto(inspectionId: string, noteId: string, photo: VisitPhotoToSend): Promise<VisitNotes> {
    return notesSchema.parse(
      await uploadPhotoFile(`${visit(inspectionId)}/visit-notes/${encodeURIComponent(noteId)}/photos`, photo, {
        idempotencyKey: photo.idempotencyKey,
        stage: photo.stage,
      }),
    );
  }

  /** One read of this app's own API. A server without the route yet has none to show. */
  async officeNotes(inspectionId: string): Promise<OfficeJobNotes> {
    try {
      return officeNotesSchema.parse(await requestJson(`${visit(inspectionId)}/job-notes`));
    } catch (error) {
      if (noRoute(error)) return { notes: [] };
      throw error;
    }
  }

  /** One read of this app's own API. A server without the route yet has none to show. */
  async otherMaterials(inspectionId: string): Promise<OtherMaterials> {
    try {
      return otherMaterialsSchema.parse(await requestJson(`${visit(inspectionId)}/other-materials`));
    } catch (error) {
      if (noRoute(error)) return { items: [] };
      throw error;
    }
  }

  async addOtherMaterial(inspectionId: string, materialId: string, input: OtherMaterialInput): Promise<OtherMaterials> {
    return otherMaterialsSchema.parse(
      await requestJson(`${visit(inspectionId)}/other-materials/${encodeURIComponent(materialId)}`, { method: 'PUT', body: JSON.stringify(input) }),
    );
  }

  async removeOtherMaterial(inspectionId: string, materialId: string): Promise<OtherMaterials> {
    return otherMaterialsSchema.parse(
      await requestJson(`${visit(inspectionId)}/other-materials/${encodeURIComponent(materialId)}`, { method: 'DELETE' }),
    );
  }

  async checklists(inspectionId: string): Promise<VisitChecklists> {
    try {
      return z.object({ checklists: z.array(fillSchema) }).parse(await requestJson(`${visit(inspectionId)}/visit-checklists`));
    } catch (error) {
      if (noRoute(error)) return { checklists: [] };
      throw error;
    }
  }

  async saveChecklist(inspectionId: string, checklistId: string, answers: ChecklistAnswer[]): Promise<VisitChecklistFill> {
    return fillSchema.parse(
      await requestJson(`${visit(inspectionId)}/visit-checklists/${encodeURIComponent(checklistId)}`, {
        method: 'PUT',
        body: JSON.stringify({ answers }),
      }),
    );
  }
}
