/**
 * A note the office leaves on a Jobber job's page in this app (the office,
 * 2026-12-28, with Jobber's Notes card beside ours: "can we add a note add
 * icon here the same as jobber?"). Kept in this app only, beside the notes
 * Jobber holds: nothing here is sent to Jobber. A note may carry photographs
 * and PDFs, kept in the private file storage.
 */
export const JOB_PAGE_NOTE_MAX = 4000;
/** The most files on one note. */
export const JOB_PAGE_NOTE_MOST_FILES = 10;

export interface JobPageNoteFile {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

export interface JobPageNote {
  id: string;
  text: string;
  /** Who wrote it; null when that account is gone, or it was not a person. */
  author: { id: string; name: string } | null;
  createdAt: string;
  /** When its words were last changed; null when never. */
  editedAt: string | null;
  files: JobPageNoteFile[];
}

export interface JobPageNotes {
  jobberJobId: string;
  /** Newest first, as Jobber lists a job's notes. */
  notes: JobPageNote[];
}

export interface JobPageNoteInput {
  text: string;
}
