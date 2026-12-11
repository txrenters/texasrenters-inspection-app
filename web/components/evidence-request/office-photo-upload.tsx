'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { AlertDialogCancel, AlertDialogFooter } from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { fetchAreaChecklist } from '@/lib/area-checklist';
import { useAdminMutations } from '@/lib/queries';

/** What the server takes from the console; an iPhone's HEIC is left to the phone, which converts it. */
export const OFFICE_PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';
export const OFFICE_PHOTO_MAX_BYTES = 30_000_000;
export const OFFICE_PHOTO_MAX_FILES = 20;
const WHOLE_AREA = 'whole-area';

/** Why these files cannot be sent, or null when they can. */
export function officePhotoProblem(files: readonly File[]): string | null {
  if (files.length > OFFICE_PHOTO_MAX_FILES)
    return `Choose at most ${OFFICE_PHOTO_MAX_FILES} photos at a time.`;
  const accepted = OFFICE_PHOTO_ACCEPT.split(',');
  const wrong = files.find((file) => !accepted.includes(file.type));
  if (wrong) return `${wrong.name} is not a JPEG, PNG or WebP photo.`;
  const large = files.find((file) => file.size > OFFICE_PHOTO_MAX_BYTES);
  if (large) return `${large.name} is larger than 30 MB.`;
  return null;
}

/**
 * The office adds photographs to one area itself (the office, 2026-12-12:
 * "office should be able to upload evidence also ... add an option where it
 * ask technician or office then if office the office can then upload those
 * evidence directly to the console").
 *
 * One area, because a photograph is of one room. Each file goes up on its own
 * under a key made once, so pressing Upload again after a failure sends only
 * what did not arrive and never a second copy of what did.
 *
 * As many photographs as are needed, in one go (the office, 2026-12-12: "for
 * the upload they should be able to upload multiple"). The picker always took
 * several, but choosing again threw the first choice away and nothing on
 * screen said several were allowed. Choosing again now adds to the list, which
 * is shown, and each photograph can be taken back out of it.
 */
export function OfficePhotoUpload({
  inspectionId,
  areas,
  onClose,
}: {
  inspectionId: string;
  areas: readonly { id: string; name: string; floorName?: string | null; propertyAreaId: string }[];
  onClose: () => void;
}) {
  const upload = useAdminMutations().uploadOfficePhoto;
  const [areaId, setAreaId] = useState('');
  const [itemId, setItemId] = useState(WHOLE_AREA);
  const [files, setFiles] = useState<File[]>([]);
  const [label, setLabel] = useState('');
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // One key a file, kept across attempts; the files already kept are skipped.
  const keys = useRef(new Map<File, string>());
  const kept = useRef(new Set<File>());

  const area = areas.find((candidate) => candidate.id === areaId);
  const checklist = useQuery({
    queryKey: ['admin', 'property-area', area?.propertyAreaId ?? '', 'checklist'],
    queryFn: ({ signal }) => fetchAreaChecklist(area!.propertyAreaId, signal),
    enabled: Boolean(area?.propertyAreaId),
  });
  const problem = officePhotoProblem(files);
  const ready = Boolean(areaId) && files.length > 0 && !problem;

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      for (const file of files) {
        if (kept.current.has(file)) continue;
        const key = keys.current.get(file) ?? crypto.randomUUID();
        keys.current.set(file, key);
        await upload.mutateAsync({
          id: inspectionId,
          areaId,
          file,
          idempotencyKey: key,
          ...(itemId === WHOLE_AREA ? {} : { checklistItemId: itemId }),
          ...(label.trim() ? { label: label.trim() } : {}),
        });
        kept.current.add(file);
        setSent(kept.current.size);
      }
      onClose();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'The upload could not be completed.';
      setFailure(
        `${kept.current.size} of ${files.length} uploaded. ${reason} Press Upload to send the rest.`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="grid gap-4">
        <Field>
          <FieldLabel htmlFor="office-photo-area">Area</FieldLabel>
          <Select
            disabled={busy}
            onValueChange={(value) => {
              setAreaId(value);
              // An item is one area's own.
              setItemId(WHOLE_AREA);
            }}
            value={areaId}
          >
            <SelectTrigger className="w-full" id="office-photo-area">
              <SelectValue placeholder="Choose the area the photos are of" />
            </SelectTrigger>
            <SelectContent>
              {areas.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.name}
                  {candidate.floorName ? ` · ${candidate.floorName}` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        {area && checklist.data?.length ? (
          <Field>
            <FieldLabel htmlFor="office-photo-item">Checklist item (optional)</FieldLabel>
            <Select disabled={busy} onValueChange={setItemId} value={itemId}>
              <SelectTrigger className="w-full" id="office-photo-item">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={WHOLE_AREA}>The area in general</SelectItem>
                {checklist.data.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}

        <Field>
          <FieldLabel htmlFor="office-photo-files">Photos (one or many)</FieldLabel>
          <Input
            accept={OFFICE_PHOTO_ACCEPT}
            disabled={busy}
            id="office-photo-files"
            multiple
            onChange={(event) => {
              const chosen = Array.from(event.target.files ?? []);
              // Added to what is already listed, never in its place; the same
              // file picked twice is listed once.
              setFiles((current) => [
                ...current,
                ...chosen.filter(
                  (file) =>
                    !current.some(
                      (listed) =>
                        listed.name === file.name &&
                        listed.size === file.size &&
                        listed.lastModified === file.lastModified,
                    ),
                ),
              ]);
              setFailure(null);
              // Cleared so the same file can be picked again after it is taken out.
              event.target.value = '';
            }}
            type="file"
          />
          <FieldDescription>
            Choose as many as you need, and choose again to add more: JPEG, PNG or WebP, up to{' '}
            {OFFICE_PHOTO_MAX_FILES} at a time, 30 MB each. They are kept as added by you, with the
            time they were uploaded.
          </FieldDescription>
          {files.length ? (
            <ul
              aria-label={`${files.length} photo${files.length === 1 ? '' : 's'} chosen`}
              className="max-h-40 overflow-y-auto rounded-md border p-1 text-sm"
            >
              {files.map((file) => (
                <li className="flex items-center gap-2 px-2 py-1" key={`${file.name}-${file.size}-${file.lastModified}`}>
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  {kept.current.has(file) ? (
                    <span className="text-muted-foreground shrink-0 text-xs">Uploaded</span>
                  ) : (
                    <Button
                      aria-label={`Take out ${file.name}`}
                      disabled={busy}
                      onClick={() => setFiles((current) => current.filter((listed) => listed !== file))}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Take out
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </Field>

        <Field>
          <FieldLabel htmlFor="office-photo-label">Caption (optional)</FieldLabel>
          <Input
            disabled={busy}
            id="office-photo-label"
            maxLength={120}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="e.g. Water stain above the window"
            value={label}
          />
        </Field>

        {problem || failure ? (
          <Alert variant="destructive">
            <AlertDescription>{problem ?? failure}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      <AlertDialogFooter>
        <AlertDialogCancel onClick={onClose}>{sent ? 'Close' : 'Cancel'}</AlertDialogCancel>
        <Button disabled={!ready || busy} onClick={() => void submit()} type="button">
          {busy ? <Spinner /> : null}
          {busy
            ? `Uploading ${Math.min(sent + 1, files.length)} of ${files.length}…`
            : files.length > 1
              ? `Upload ${files.length} photos`
              : 'Upload photo'}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
