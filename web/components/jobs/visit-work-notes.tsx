'use client';

import { VISIT_PHOTO_STAGE_LABEL, type VisitNotePhoto } from '@texasrenters/shared';
import { useEffect, useState } from 'react';

import { cachedThumbnail, loadThumbnail } from '@/components/area-evidence/photo-cache';
import { formatDateTime } from '@/lib/format';
import { useVisitNotes, visitPhotoPath } from '@/lib/visit-notes';

/**
 * One of the visit's photographs: this app's own stored copy, read through the
 * API once the notes are shown and kept by the page's photo cache, so the same
 * job opened again asks for nothing. It opens whole in its own tab.
 */
function VisitPhotoTile({ inspectionId, photo }: { inspectionId: string; photo: VisitNotePhoto }) {
  const path = visitPhotoPath(inspectionId, photo.id);
  const [url, setUrl] = useState<string | null>(() => cachedThumbnail(path));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    loadThumbnail(path).then(
      (loaded) => {
        if (!gone) setUrl(loaded);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [path]);
  const words = `${VISIT_PHOTO_STAGE_LABEL[photo.stage]} photo, ${formatDateTime(photo.createdAt)}`;
  return (
    <figure className="grid w-20 gap-0.5">
      {url ? (
        <a className="block" href={url} rel="noreferrer" target="_blank" title={words}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt={words} className="size-20 rounded-md border object-cover" decoding="async" src={url} />
        </a>
      ) : (
        <span
          aria-label={failed ? `${words}: it could not be shown` : `${words}: loading`}
          className="bg-muted text-muted-foreground grid size-20 place-content-center rounded-md border text-xs"
          role="img"
        >
          {failed ? 'Unavailable' : ''}
        </span>
      )}
      <figcaption className="text-muted-foreground text-center text-xs">{VISIT_PHOTO_STAGE_LABEL[photo.stage]}</figcaption>
    </figure>
  );
}

/**
 * What the technician added on a work order's visit while it ran (the office,
 * 2026-12-28): each entry with its time, its words and its own photographs,
 * oldest first, as Jobber lists a visit's notes. Read only.
 *
 * Nothing is drawn for a visit with none: "From the technician" above already
 * says when there is nothing from them.
 */
export function VisitWorkNotes({ inspectionId }: { inspectionId: string }) {
  const read = useVisitNotes(inspectionId);
  const notes = read.data?.notes ?? [];
  if (read.isError)
    return (
      <section aria-label="On the visit" className="grid gap-2">
        <h3 className="text-muted-foreground text-xs">On the visit</h3>
        <p className="text-muted-foreground text-sm">The visit’s notes and photos could not be read. Reload the page to try again.</p>
      </section>
    );
  if (!notes.length) return null;
  return (
    <section aria-label="On the visit" className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2">
      <h3 className="text-muted-foreground text-xs">On the visit</h3>
      <ol className="grid gap-4 text-sm">
        {notes.map((note) => (
          <li className="grid gap-1.5" key={note.id}>
            <p className="text-muted-foreground text-xs">
              {formatDateTime(note.createdAt)}
              {note.by ? ` · ${note.by}` : ''}
            </p>
            {note.text ? <p className="wrap-anywhere whitespace-pre-wrap">{note.text}</p> : null}
            {note.photos.length ? (
              <div className="flex flex-wrap gap-2">
                {note.photos.map((photo) => (
                  <VisitPhotoTile inspectionId={inspectionId} key={photo.id} photo={photo} />
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
