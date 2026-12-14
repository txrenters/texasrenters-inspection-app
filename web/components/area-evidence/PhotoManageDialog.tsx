'use client';

import { useRef, useState } from 'react';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { OFFICE_PHOTO_ACCEPT, officePhotoProblem } from '@/components/evidence-request/office-photo-upload';
import { useAdminMutations } from '@/lib/queries';

/**
 * The office removes a photograph from an inspection, or puts another in its
 * place (the office, 2026-12-12: "they want to be able to remove or replace
 * evidence too").
 *
 * A reason is asked for every time and kept in the inspection's history with
 * who did it. The original file is kept in storage, which the dialog says: a
 * removal changes what the report shows, it does not destroy the evidence.
 */
export function PhotoManageDialog({
  inspectionId,
  areaId,
  photo,
  mode,
  onCancel,
  onDone,
}: {
  inspectionId: string;
  /** The area it is in; absent for a job's service photograph, read through its visit. */
  areaId?: string;
  photo: { id: string; title: string };
  mode: 'remove' | 'replace';
  onCancel: () => void;
  onDone: () => void;
}) {
  const mutations = useAdminMutations();
  const mutation = mode === 'remove' ? mutations.removePhoto : mutations.replacePhoto;
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // One key for this replacement, so pressing the button again is the same photograph.
  const key = useRef<string | null>(null);

  const reasonReady = reason.trim().length >= 3;
  const problem = file ? officePhotoProblem([file]) : null;
  const ready = reasonReady && (mode === 'remove' || (file !== null && !problem));

  const submit = () => {
    if (!ready || mutation.isPending) return;
    const common = { id: inspectionId, areaId, photoId: photo.id, reason: reason.trim() };
    if (mode === 'remove') mutations.removePhoto.mutate(common, { onSuccess: onDone });
    else {
      key.current ??= crypto.randomUUID();
      mutations.replacePhoto.mutate(
        { ...common, file: file!, idempotencyKey: key.current },
        { onSuccess: onDone },
      );
    }
  };

  return (
    <AlertDialog onOpenChange={(open) => (!open ? onCancel() : undefined)} open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{mode === 'remove' ? 'Remove this photo' : 'Replace this photo'}</AlertDialogTitle>
          <AlertDialogDescription>
            {mode === 'remove'
              ? `“${photo.title}” leaves the inspection and its reports.`
              : `Another photo takes the place of “${photo.title}”, in the same area and under the same checklist row, in the inspection and its reports.`}{' '}
            The original file is kept, and the inspection’s history records who did this and why.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="grid gap-4">
          {mode === 'replace' ? (
            <Field>
              <FieldLabel htmlFor="photo-replacement">New photo</FieldLabel>
              <Input
                accept={OFFICE_PHOTO_ACCEPT}
                id="photo-replacement"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  key.current = null;
                }}
                type="file"
              />
              <FieldError>{problem}</FieldError>
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor="photo-reason">Reason</FieldLabel>
            <Textarea
              id="photo-reason"
              onChange={(event) => setReason(event.target.value)}
              placeholder={mode === 'remove' ? 'e.g. Taken at the wrong property.' : 'e.g. The first one is blurred.'}
              value={reason}
            />
            <FieldError>{reason.length > 0 && !reasonReady ? 'Say why, in a few words.' : null}</FieldError>
          </Field>

          {mutation.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {mutation.error instanceof Error ? mutation.error.message : 'That could not be done.'}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
          <Button
            disabled={!ready || mutation.isPending}
            onClick={submit}
            type="button"
            variant={mode === 'remove' ? 'destructive' : 'default'}
          >
            {mutation.isPending ? <Spinner /> : null}
            {mode === 'remove' ? 'Remove photo' : 'Replace photo'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
