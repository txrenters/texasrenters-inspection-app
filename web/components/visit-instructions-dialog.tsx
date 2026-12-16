'use client';

import { isFinishedStatus, type AdminInspection } from '@texasrenters/shared';
import { useState, type FormEvent } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useAdminMutations } from '@/lib/queries';

/** As much as the server takes: `UpdateJobberVisitDto.details`. */
const INSTRUCTIONS_LIMIT = 10000;

/**
 * The visit's instructions, changed from the pencil beside them (the office,
 * 2026-12-17: "the instruction should be editable also ... add the edit button
 * just like others"), at any stage of the job, and sent to Jobber where Jobber
 * has the visit (asked about a finished visit: "any stage, sent to Jobber").
 *
 * The text as written, not the tasks read from it: the page's list of tasks,
 * the tenant and the way in are a reading of this text, and change with it.
 * Only the instructions: the visit's title stays where Edit job changes it.
 */
export function VisitInstructionsDialog({
  inspection,
  onClose,
}: {
  inspection: AdminInspection;
  onClose: () => void;
}) {
  const [details, setDetails] = useState(inspection.jobberVisitDetails ?? '');
  const { updateJobberVisit } = useAdminMutations();
  const changed = details.trim() !== (inspection.jobberVisitDetails ?? '').trim();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed) return onClose();
    try {
      await updateJobberVisit.mutateAsync({ id: inspection.id, details });
      onClose();
    } catch {
      // Said under the box: the mutation keeps the API's reason.
    }
  }

  const where = inspection.scheduledInJobber
    ? 'Saved here and sent to the visit in Jobber.'
    : inspection.jobberBooking?.status === 'PENDING' || inspection.jobberBooking?.status === 'FAILED'
      ? 'Saved here and sent with the booking, which has not reached Jobber yet.'
      : 'Saved here. This job has no visit in Jobber, so nothing is sent there.';

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-2xl">
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>Edit instructions</DialogTitle>
            <DialogDescription>
              What the technician is sent to do: the tasks, the tenant and the way in are read from this text.
            </DialogDescription>
          </DialogHeader>

          <Field>
            <FieldLabel htmlFor="visit-instructions-input">Instructions</FieldLabel>
            <Textarea
              autoFocus
              className="min-h-64 font-mono text-xs leading-relaxed"
              id="visit-instructions-input"
              maxLength={INSTRUCTIONS_LIMIT}
              onChange={(event) => setDetails(event.target.value)}
              value={details}
            />
            <FieldDescription>
              {where}{' '}
              {isFinishedStatus(inspection.status)
                ? 'The technician has already done this visit: this changes the record of what they were told, and the change is noted in the job’s activity.'
                : 'Keep the services line and the completion steps as they are: the app reads the services from them.'}
            </FieldDescription>
          </Field>

          {updateJobberVisit.error ? (
            <Alert variant="destructive">
              <AlertDescription>{updateJobberVisit.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={updateJobberVisit.isPending || !changed} type="submit">
              {updateJobberVisit.isPending ? <Spinner /> : null}
              {updateJobberVisit.isPending ? 'Saving…' : 'Save instructions'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
