import {
  ANSWERABLE_KINDS,
  answerSaysSomething,
  type ChecklistAnswer,
  type ChecklistItem,
  type VisitChecklistFill,
  type VisitNoteEntry,
  type VisitPhotoStage,
} from '@texasrenters/shared';

/**
 * A work order's visit while it runs (the office, 2026-12-28): what the
 * working screen works out for itself, apart from the screen so it can be
 * tested without one.
 */

/** A photograph taken on the phone and not yet known to be with the office. */
export interface DraftPhoto {
  uri: string;
  /** Made at the shutter and kept with the picture: a retry sends the same one. */
  idempotencyKey: string;
  stage: VisitPhotoStage;
  mimeType?: string;
}

/** A note with its photographs, as written on the phone. `id` is the note's id on the server too. */
export interface DraftEntry {
  id: string;
  text: string;
  photos: DraftPhoto[];
}

/** A v4 uuid: the server takes a note's id only as one. */
export function newVisitNoteId(random: () => number = Math.random): string {
  if (random === Math.random && typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const hex = (count: number) => Array.from({ length: count }, () => Math.floor(random() * 16).toString(16)).join('');
  const variant = (8 + Math.floor(random() * 4)).toString(16);
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
}

export function newVisitPhotoKey(now: number = Date.now(), random: () => number = Math.random): string {
  const tail = Array.from({ length: 3 }, () => Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0')).join('');
  return `visit-photo-${now.toString(36)}-${tail}`;
}

/** Whether a draft says or shows anything: an empty one is not sent. */
export const draftHasContent = (draft: Pick<DraftEntry, 'text' | 'photos'>): boolean => draft.text.trim().length > 0 || draft.photos.length > 0;

/**
 * What of a draft the server does not have yet, read against the visit's notes
 * as the server last gave them: the note itself when it is not there, and each
 * photograph the note does not hold as many of. Photographs are sent in order,
 * so the first `kept` of them are the ones already there.
 */
export function leftToSend(draft: DraftEntry, notes: readonly VisitNoteEntry[]): { note: boolean; photos: DraftPhoto[] } {
  const kept = notes.find((note) => note.id === draft.id);
  return { note: !kept && draftHasContent(draft), photos: draft.photos.slice(kept?.photos.length ?? 0) };
}

/**
 * Which stage a new photograph is offered as: Before until the visit has any
 * photograph, During after that. After is chosen at Complete Visit, or by hand.
 */
export function suggestedStage(notes: readonly VisitNoteEntry[], drafts: readonly DraftEntry[] = []): VisitPhotoStage {
  const any = notes.some((note) => note.photos.length) || drafts.some((draft) => draft.photos.length);
  return any ? 'DURING' : 'BEFORE';
}

/** "3 of 8 answered": the questions that can be answered on the phone, and how many say something. */
export function checklistProgress(fill: VisitChecklistFill): { answered: number; total: number } {
  const answerable = new Set(fill.checklist.items.flatMap((item, index) => (ANSWERABLE_KINDS.includes(item.kind) ? [index] : [])));
  return { answered: fill.answers.filter((answer) => answerable.has(answer.index) && answerSaysSomething(answer.value)).length, total: answerable.size };
}

/** What the fill-in sheet holds for each line: text as typed, a number still as text, a tick. */
export type ChecklistDraft = Record<number, string | boolean>;

/** The answers already saved, as the sheet's boxes hold them. */
export function draftOfAnswers(fill: VisitChecklistFill): ChecklistDraft {
  const draft: ChecklistDraft = {};
  for (const answer of fill.answers) draft[answer.index] = typeof answer.value === 'number' ? String(answer.value) : answer.value;
  return draft;
}

/**
 * The sheet's boxes as answers to save, or the first thing wrong with them in
 * words for the technician. Only what says something is sent; a number box
 * holding something that is not a number is the one thing refused here, since
 * the server would refuse the whole save for it.
 */
export function answersOfDraft(
  items: readonly ChecklistItem[],
  draft: ChecklistDraft,
): { answers: ChecklistAnswer[]; problem: string | null } {
  const answers: ChecklistAnswer[] = [];
  for (const [index, item] of items.entries()) {
    if (!ANSWERABLE_KINDS.includes(item.kind)) continue;
    const held = draft[index];
    if (held === undefined || held === false) continue;
    if (item.kind === 'CHECKBOX') {
      if (held === true) answers.push({ index, label: item.label, value: true });
      continue;
    }
    const text = typeof held === 'string' ? held.trim() : '';
    if (!text) continue;
    if (item.kind === 'NUMBER') {
      const value = Number(text.replace(',', '.'));
      if (!Number.isFinite(value)) return { answers: [], problem: `${item.label} takes a number.` };
      answers.push({ index, label: item.label, value });
    } else if (item.kind === 'DATE') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { answers: [], problem: `${item.label} takes a date like 2026-12-31.` };
      answers.push({ index, label: item.label, value: text });
    } else answers.push({ index, label: item.label, value: text });
  }
  return { answers, problem: null };
}

/** "9:41 AM" in Texas, for an entry's time; empty for a time that is not one. */
export function entryTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }).format(at);
}

/**
 * What stops Complete visit, in words, or null when nothing does (the office,
 * 2026-12-29: "make the after photo required ... after photo is required and
 * items are optional"). One photograph of the finished work, sent already or
 * taken on the sheet. Nothing else is required.
 */
export function completeBlocker(after: { sent: number; taken: number } | null | undefined): string | null {
  if (!after) return null;
  return after.sent + after.taken > 0 ? null : 'Take at least one after photo to complete the visit.';
}

/** What a note of typed items begins with, so the office reads at once what the lines under it are. */
export const ITEMS_USED_HEADING = 'Items used, not from the truck:';

/**
 * The items a technician typed for what was not on the truck, as the note the
 * office reads with the visit's other notes. Null when nothing was typed.
 */
export function itemsUsedNote(typed: string): string | null {
  const lines = typed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length ? `${ITEMS_USED_HEADING}\n${lines.join('\n')}` : null;
}
