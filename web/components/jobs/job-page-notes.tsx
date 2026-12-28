'use client';

import {
  JOB_PAGE_NOTE_MAX,
  JOB_PAGE_NOTE_MOST_FILES,
  JOB_RECEIPT_ACCEPT,
  JOB_RECEIPT_MAX_BYTES,
  type JobPageNote,
  type JobberNote,
} from '@texasrenters/shared';
import { FileTextIcon, ImageIcon, PencilIcon, PlusIcon, StickyNoteIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { JobberNotes } from '@/components/jobs/jobber-notes';
import { PersonDisc } from '@/components/schedule/person-disc';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAuth, usePermissions } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { NoteFilesNotKept, openJobPageNoteFile, useJobPageNotes, useRemoveJobPageNote, useSaveJobPageNote } from '@/lib/job-page-notes';

const INVITE = 'Leave an internal note for yourself or a team member';

/**
 * The Notes card of a Jobber job's page, as Jobber's own (the office,
 * 2026-12-28, with the two side by side: "can we add a note add icon here the
 * same as jobber? if empty ... if there is note existing").
 *
 * With no note anywhere: Jobber's dashed box, its round plus and its words,
 * which open the box to write in. With one: the box to write in stays at the
 * top, "Attach Files and Photos" under it, then the notes -- the ones written
 * here, newest first, then the ones Jobber holds.
 *
 * A note written here is kept in this app and never sent to Jobber, as the
 * time and expenses added on this page are. Its writer alone changes or
 * deletes it. Writing needs `inspections:manage`; without it the card reads
 * as it did.
 */
export function JobPageNotes({
  jobberJobId,
  jobberNotes,
  jobberTotal,
  filesUnread,
  inJobber,
}: {
  jobberJobId: string;
  jobberNotes: JobberNote[];
  jobberTotal: number;
  filesUnread: boolean;
  inJobber: (words: string) => ReactNode;
}) {
  const { has } = usePermissions();
  const { profile } = useAuth();
  const read = useJobPageNotes(jobberJobId);
  const [writing, setWriting] = useState(false);
  const mayWrite = has('inspections:manage');
  const own = read.data?.notes ?? [];
  const none = !own.length && !jobberNotes.length;

  return (
    <div className="min-w-0 space-y-4 text-sm wrap-anywhere">
      {mayWrite ? (
        none && !writing ? (
          <button
            aria-label="Add a note"
            className="bg-muted/60 hover:bg-muted focus-visible:ring-ring flex w-full flex-col items-center gap-3 rounded-md border border-dashed px-4 py-8 text-center outline-none focus-visible:ring-2"
            onClick={() => setWriting(true)}
            type="button"
          >
            <span className="bg-primary text-primary-foreground flex size-11 items-center justify-center rounded-full">
              <PlusIcon aria-hidden className="size-5" />
            </span>
            <span>{INVITE}</span>
          </button>
        ) : (
          // Shut again after a save where it was opened from the empty box; with notes it stays, cleared.
          <NoteComposer autoFocus={none} jobberJobId={jobberJobId} onDone={() => setWriting(false)} />
        )
      ) : null}

      {read.isError ? (
        <p className="text-muted-foreground text-xs" role="status">
          The notes written in this app could not be read. Reload the page to try again.
        </p>
      ) : null}

      {own.length ? (
        <ul aria-label="Notes written here" className="space-y-3">
          {own.map((note) => (
            <li className="border-b pb-3 last:border-b-0 last:pb-0" key={note.id}>
              <OwnNote jobberJobId={jobberJobId} mine={mayWrite && Boolean(profile) && note.author?.id === profile?.id} note={note} />
            </li>
          ))}
        </ul>
      ) : null}

      {jobberNotes.length ? (
        <div className={own.length ? 'border-t pt-3' : undefined}>
          <JobberNotes empty="" filesUnread={filesUnread} inJobber={inJobber} notes={jobberNotes} total={jobberTotal} />
        </div>
      ) : none && !mayWrite ? (
        <p className="text-muted-foreground flex items-center gap-2">
          <StickyNoteIcon aria-hidden className="size-4 shrink-0" />
          No notes on this job.
        </p>
      ) : null}
    </div>
  );
}

/** What is wrong with these files for a note, or nothing. */
function filesProblem(files: readonly File[]) {
  if (files.length > JOB_PAGE_NOTE_MOST_FILES) return `A note holds at most ${JOB_PAGE_NOTE_MOST_FILES} files.`;
  if (files.some((file) => file.size > JOB_RECEIPT_MAX_BYTES)) return 'A file is at most 10 MB.';
  return '';
}

/** Jobber's box to write a note in: the words, "Attach Files and Photos", Cancel and Save. */
function NoteComposer({ jobberJobId, autoFocus, onDone }: { jobberJobId: string; autoFocus: boolean; onDone: () => void }) {
  const save = useSaveJobPageNote(jobberJobId);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);

  const problem = filesProblem(files);
  const add = (more: FileList | null) => {
    if (more?.length) setFiles((held) => [...held, ...Array.from(more)]);
  };
  const clear = () => {
    setText('');
    setFiles([]);
    if (picker.current) picker.current.value = '';
  };
  const started = Boolean(text.trim() || files.length);

  return (
    <form
      aria-label="New note"
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim() || problem) return;
        save.mutate(
          { input: { text }, files },
          {
            onSuccess: () => {
              clear();
              onDone();
            },
            onError: (error) => {
              if (error instanceof NoteFilesNotKept) {
                toast.error(`The note was saved, but ${error.count === 1 ? 'a file was' : `${error.count} files were`} not`, { description: error.message });
                clear();
                onDone();
              } else toast.error('The note was not saved', { description: error.message });
            },
          },
        );
      }}
    >
      <Textarea
        aria-label="Note"
        maxLength={JOB_PAGE_NOTE_MAX}
        onChange={(event) => setText(event.target.value)}
        placeholder={INVITE}
        ref={box}
        rows={3}
        value={text}
      />
      <div
        className={`flex flex-col items-center gap-1.5 rounded-md border border-dashed px-3 py-4 text-center ${over ? 'bg-muted' : ''}`}
        onDragLeave={() => setOver(false)}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          add(event.dataTransfer.files);
        }}
      >
        <input
          accept={JOB_RECEIPT_ACCEPT}
          aria-label="Files and photos"
          className="sr-only"
          multiple
          onChange={(event) => {
            add(event.target.files);
            event.target.value = '';
          }}
          ref={picker}
          type="file"
        />
        <Button onClick={() => picker.current?.click()} size="sm" type="button" variant="outline">
          Attach Files and Photos
        </Button>
        <p className="text-muted-foreground text-xs">Select or drag files here to upload</p>
        {files.length ? (
          <ul aria-label="Files to attach" className="mt-1 flex w-full flex-wrap justify-center gap-1.5">
            {files.map((file, at) => (
              <li className="bg-muted flex max-w-full items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-xs" key={`${file.name}-${at}`}>
                <span className="truncate">{file.name}</span>
                <button
                  aria-label={`Remove ${file.name}`}
                  className="hover:bg-accent rounded p-0.5"
                  onClick={() => setFiles((held) => held.filter((_, index) => index !== at))}
                  type="button"
                >
                  <XIcon aria-hidden className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {problem ? (
          <p className="text-destructive text-xs" role="alert">
            {problem}
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">Photos (JPG, PNG, HEIC) or PDFs, at most 10 MB each.</p>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">Kept in this app. Not sent to Jobber.</p>
        <div className="flex gap-2">
          <Button
            disabled={save.isPending || (!started && !autoFocus)}
            onClick={() => {
              clear();
              onDone();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button disabled={save.isPending || !text.trim() || Boolean(problem)} size="sm" type="submit">
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** One note written here: who, when, its words and its files; its writer's pencil opens it to change or delete. */
function OwnNote({ jobberJobId, note, mine }: { jobberJobId: string; note: JobPageNote; mine: boolean }) {
  const save = useSaveJobPageNote(jobberJobId);
  const remove = useRemoveJobPageNote(jobberJobId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [text, setText] = useState(note.text);
  const name = note.author?.name ?? 'Former user';
  const busy = save.isPending || remove.isPending;

  return (
    <>
      <div className="flex items-center gap-2">
        <PersonDisc name={name} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-heading truncate text-xs font-semibold">{name}</p>
          <p className="text-muted-foreground text-xs">
            {formatDateTime(note.createdAt)}
            {note.editedAt ? ` · edited ${formatDateTime(note.editedAt)}` : ''}
          </p>
        </div>
        {mine && !editing ? (
          <Button
            aria-label="Edit note"
            className="size-8"
            onClick={() => {
              setText(note.text);
              setEditing(true);
            }}
            size="icon"
            variant="ghost"
          >
            <PencilIcon aria-hidden className="size-4" />
          </Button>
        ) : null}
      </div>

      {editing ? (
        <form
          aria-label="Edit note"
          className="mt-2 grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!text.trim()) return;
            save.mutate(
              { id: note.id, input: { text } },
              { onSuccess: () => setEditing(false), onError: (error) => toast.error('The note was not changed', { description: error.message }) },
            );
          }}
        >
          <Textarea aria-label="Note" autoFocus maxLength={JOB_PAGE_NOTE_MAX} onChange={(event) => setText(event.target.value)} rows={3} value={text} />
          <div className="flex items-center justify-between gap-2">
            <Button disabled={busy} onClick={() => setDeleting(true)} size="sm" type="button" variant="ghost">
              Delete
            </Button>
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => setEditing(false)} size="sm" type="button" variant="outline">
                Cancel
              </Button>
              <Button disabled={busy || !text.trim()} size="sm" type="submit">
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <p className="mt-2 whitespace-pre-line">{note.text}</p>
      )}

      {note.files.length ? (
        <ul aria-label="Attachments" className="mt-2 flex flex-wrap gap-1.5">
          {note.files.map((file) => (
            <li key={file.id}>
              <button
                className="bg-muted hover:bg-accent text-primary flex max-w-56 items-center gap-1.5 rounded-md border px-2 py-1 text-xs underline"
                onClick={() => void openJobPageNoteFile(file.id).catch(() => toast.error('The file could not be opened.'))}
                title={file.fileName}
                type="button"
              >
                {file.contentType.startsWith('image/') ? <ImageIcon aria-hidden className="size-3.5 shrink-0" /> : <FileTextIcon aria-hidden className="size-3.5 shrink-0" />}
                <span className="truncate">{file.fileName}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {deleting ? (
        <AlertDialog onOpenChange={(open) => (open ? undefined : setDeleting(false))} open>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this note?</AlertDialogTitle>
              <AlertDialogDescription>
                It comes off the job with its files. The activity log keeps a record that it was written, not what it said.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={remove.isPending}>Keep it</AlertDialogCancel>
              {/* Not AlertDialogAction: that closes on click, before the delete has answered. */}
              <Button
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(note.id, {
                    onSuccess: () => setDeleting(false),
                    onError: (error) => toast.error('The note was not deleted', { description: error.message }),
                  })
                }
                type="button"
                variant="destructive"
              >
                {remove.isPending ? 'Deleting…' : 'Delete note'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
