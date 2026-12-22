'use client';

import { noteFileKind, type JobberNote, type JobberNoteFile } from '@texasrenters/shared';
import { StickyNoteIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { PersonDisc } from '@/components/schedule/person-disc';
import { formatDateTime } from '@/lib/format';

/**
 * Jobber's Notes column, as its job page and its client page show it (the
 * office, 2026-12-04: "make sure the notes are there, like complete copy"):
 * who wrote each note, when, its words, and its pictures as thumbnails. A
 * picture opens full size in a new tab, a video plays here, anything else is a
 * link. The files are Jobber's own links, loaded by the browser from Jobber:
 * nothing is copied or kept here, and nothing is read until the page is open.
 */
export function JobberNotes({
  notes,
  total,
  filesUnread,
  inJobber,
  empty,
  cards = false,
  most,
}: {
  notes: JobberNote[];
  /** How many Jobber has, when that is more than were read. */
  total: number;
  /** The notes' files could not be read from Jobber. */
  filesUnread: boolean;
  /** A link to the same notes in Jobber, when there is one. */
  inJobber: (words: string) => ReactNode;
  empty: string;
  /** Each note in a box of its own, as Jobber's Visit details window draws them. */
  cards?: boolean;
  /** How many of a note's files are shown before "+N", as Jobber's row of thumbnails; all of them when absent. */
  most?: number;
}) {
  // Every note given is drawn, a note of pictures alone among them, so all of
  // them count as shown. Counting only those with words said "5 of 8 notes
  // shown" on a job whose 8 notes were all here, 3 of them only pictures
  // (production, 2026-12-22, job #21344).
  const shown = notes.length;
  return (
    // `wrap-anywhere`: a link in a note breaks inside the card, never past its edge.
    <div className="min-w-0 space-y-3 text-sm wrap-anywhere">
      {notes.length ? (
        <ul aria-label="Notes" className="space-y-3">
          {notes.map((note, index) => (
            <li className={cards ? 'rounded-md border px-3 py-2.5' : 'border-b pb-3 last:border-b-0 last:pb-0'} key={`${note.createdAt}-${index}`}>
              <div className="flex items-center gap-2">
                {note.author ? <PersonDisc name={note.author} /> : null}
                <div className="min-w-0 leading-tight">
                  {note.author ? <p className="text-heading truncate text-xs font-semibold">{note.author}</p> : null}
                  {note.createdAt ? <p className="text-muted-foreground text-xs">{formatDateTime(note.createdAt)}</p> : null}
                </div>
              </div>
              {note.message ? <p className="mt-2 whitespace-pre-line">{note.message}</p> : null}
              {note.files?.length ? <NoteFilesRow files={note.files} most={most} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground flex items-center gap-2">
          <StickyNoteIcon aria-hidden className="size-4 shrink-0" />
          {empty}
        </p>
      )}
      {filesUnread ? (
        <p className="text-muted-foreground text-xs" role="status">
          The pictures and files on these notes could not be read from Jobber. {inJobber('See them in Jobber')}
        </p>
      ) : null}
      {total > shown ? (
        <p className="text-muted-foreground text-xs">
          {shown} of {total} notes shown. {inJobber('See them all in Jobber')}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One note's files in a row. Past `most`, the rest wait behind "+N" as in
 * Jobber, and a press shows them: a picture is not asked of Jobber until it is
 * drawn.
 */
function NoteFilesRow({ files, most }: { files: JobberNoteFile[]; most?: number }) {
  const [all, setAll] = useState(false);
  const shown = all || !most || files.length <= most ? files : files.slice(0, most - 1);
  const more = files.length - shown.length;
  return (
                <ul aria-label="Attachments" className="mt-2 flex flex-wrap gap-2">
                  {shown.map((file, at) => {
                    const kind = noteFileKind(file);
                    const name = file.name ?? (kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : 'File');
                    return (
                      <li key={`${file.url}-${at}`}>
                        {kind === 'image' ? (
                          <a href={file.url} rel="noreferrer" target="_blank" title={name}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img alt={name} className="bg-muted size-14 rounded-md border object-cover" loading="lazy" src={file.url} />
                          </a>
                        ) : kind === 'video' ? (
                          // Nothing is fetched until it is played.
                          <video aria-label={name} className="bg-muted size-28 rounded-md border" controls preload="none" src={file.url} />
                        ) : (
                          <a
                            className="text-primary bg-muted flex size-14 items-center justify-center overflow-hidden rounded-md border p-1 text-center text-[10px] break-all underline"
                            href={file.url}
                            rel="noreferrer"
                            target="_blank"
                            title={name}
                          >
                            {name}
                          </a>
                        )}
                      </li>
                    );
                  })}
                  {more > 0 ? (
                    <li>
                      <button
                        aria-label={`Show ${more} more`}
                        className="bg-muted text-heading hover:bg-accent flex size-14 items-center justify-center rounded-md border text-sm font-semibold"
                        onClick={() => setAll(true)}
                        type="button"
                      >
                        +{more}
                      </button>
                    </li>
                  ) : null}
                </ul>
  );
}
