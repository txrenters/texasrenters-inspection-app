import type { OfficeJobNote } from '@texasrenters/shared';

/**
 * The office's notes on a visit's job, in words for the phone (2026-12-29).
 * Kept apart from the card so they can be tested without rendering anything.
 */

const TEXAS = 'America/Chicago';

/** "Dec 17, 2:38 PM" in Texas; empty for no time, or one that is not a time. */
export function officeNoteWhen(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TEXAS }).format(at);
}

/** Who and when: "John Example · Dec 17, 2:38 PM". A copy of Jobber's carries no name, and says where it is from. */
export function officeNoteByline(note: Pick<OfficeJobNote, 'author' | 'source' | 'createdAt'>): string {
  const who = note.author?.trim() || (note.source === 'JOBBER' ? 'From Jobber' : 'Office');
  const when = officeNoteWhen(note.createdAt);
  return when ? `${who} · ${when}` : who;
}

/** The files the office put on a note stay with it: said, so the technician knows to ask. Null for none. */
export function officeNoteFiles(files: number): string | null {
  if (!(files > 0)) return null;
  return `${files} ${files === 1 ? 'file' : 'files'} on this note, with the office`;
}
