import { z } from 'zod';

import { ANSWERABLE_KINDS, type VisitChecklistFill } from './checklist-answers.js';

/**
 * What a technician writes and photographs on a work order's visit while it
 * runs (the office, 2026-12-28: "when technician press the start visit the ui
 * changed, there is note and submit photos feature, while doing the job, also
 * add a photo for after job").
 *
 * Kept as entries, as Jobber keeps a visit's notes: each is some words, some
 * photographs, or both, with the time it was added. A photograph says when in
 * the job it was taken: before, during or after. Nothing here is required to
 * complete a visit, and nothing here is sent to Jobber.
 *
 * The phone makes each entry's id and each photograph's key, so a request sent
 * twice -- an answer lost on a weak signal -- is kept once.
 */

export const VISIT_PHOTO_STAGES = ['BEFORE', 'DURING', 'AFTER'] as const;
export type VisitPhotoStage = (typeof VISIT_PHOTO_STAGES)[number];

export const VISIT_PHOTO_STAGE_LABEL: Record<VisitPhotoStage, string> = {
  BEFORE: 'Before',
  DURING: 'During',
  AFTER: 'After',
};

/** A visit's entries are a job's worth, not a diary. */
export const MOST_VISIT_NOTES = 60;
/** Every photograph on one visit, across its entries. */
export const MOST_VISIT_PHOTOS = 30;
export const MAX_VISIT_NOTE_TEXT = 4000;
/** The same ceiling as a room's photograph. */
export const VISIT_PHOTO_MAX_BYTES = 30_000_000;

export const visitNoteInputSchema = z.object({
  /** Empty for an entry that is photographs alone. */
  text: z.string().trim().max(MAX_VISIT_NOTE_TEXT, `A note holds at most ${MAX_VISIT_NOTE_TEXT} characters.`),
});
export type VisitNoteInput = z.infer<typeof visitNoteInputSchema>;

export interface VisitNotePhoto {
  id: string;
  stage: VisitPhotoStage;
  createdAt: string;
}

export interface VisitNoteEntry {
  id: string;
  text: string;
  createdAt: string;
  /** Who added it, by name; null when that person is gone. */
  by: string | null;
  photos: VisitNotePhoto[];
}

/** A visit's entries, oldest first. One with no words and no photograph is not listed. */
export interface VisitNotes {
  notes: VisitNoteEntry[];
}

/** The checklists on a visit, each with what has been answered. */
export interface VisitChecklists {
  checklists: VisitChecklistFill[];
}

export const isVisitPhotoStage = (value: unknown): value is VisitPhotoStage =>
  typeof value === 'string' && (VISIT_PHOTO_STAGES as readonly string[]).includes(value);

/** Every photograph of one stage, in the order taken. */
export function visitPhotosOfStage(notes: readonly VisitNoteEntry[], stage: VisitPhotoStage): VisitNotePhoto[] {
  return notes.flatMap((note) => note.photos.filter((photo) => photo.stage === stage));
}

/** How many photographs the visit holds. */
export const visitPhotoCount = (notes: readonly VisitNoteEntry[]): number =>
  notes.reduce((total, note) => total + note.photos.length, 0);

/**
 * The questions the office marked required that say nothing yet, by their
 * words. Only the kinds that can be answered: a picture or a signature has
 * nowhere to be kept yet, so it is never asked for here.
 */
export function unansweredRequired(fill: VisitChecklistFill): string[] {
  const answered = new Set(fill.answers.map((answer) => answer.index));
  return fill.checklist.items.flatMap((item, index) =>
    item.required && ANSWERABLE_KINDS.includes(item.kind) && !answered.has(index) ? [item.label] : [],
  );
}
