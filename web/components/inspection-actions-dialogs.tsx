'use client';

import type { AdminInspection } from '@texasrenters/shared';
import { useState, type FormEvent } from 'react';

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
import { DatePicker } from '@/components/ui/date-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { Textarea } from '@/components/ui/textarea';
import { INSPECTION_TYPE_CHILDREN } from '@/lib/admin-navigation';
import { usePermissions } from '@/lib/auth';
import { humanize } from '@/lib/format';
import { visitCanBeEdited } from '@/lib/job-page';
import { useAdminMutations, useTechnicians } from '@/lib/queries';

// Radix Select rejects an empty string as an item value.
const NOBODY = '__nobody__';
const NOTES_LIMIT = 2000;
const REASON_LIMIT = 500;

/**
 * One Edit for the job (2026-11-07): the date, priority and booking note, and
 * the visit's title and Details where they can be changed. There were two
 * dialogs under three buttons.
 *
 * The title and Details are plain text rather than the booking form: this edits
 * visits the office wrote in Jobber as well as ones booked here, in whatever
 * shape they are. Sent to Jobber; for a visit booked here and not yet sent, the
 * booking carries them.
 *
 * And who is on it (the office, 2026-12-21, of Assign and Reassign at the top
 * of the page: "transfer the assign button here in edit job"). Choosing
 * somebody else is the same assignment or reassignment the page's button
 * makes -- the same routes, so the technician is told and Jobber follows as
 * for that button -- made only when the choice changed, after the job's own
 * save. Offered to whoever may assign; taking everybody off stays Unassign.
 * The list is one read of this app's technicians as the window opens.
 */
export function InspectionEditDialog({
  inspection,
  onClose,
}: {
  inspection: AdminInspection;
  onClose: () => void;
}) {
  // The first ten characters of the ISO value, which is its UTC date — the day
  // the administrator picked. Deriving it from local parts instead would show
  // the previous day west of Greenwich, since a DATE serialises to midnight UTC.
  const [scheduledAt, setScheduledAt] = useState(() => inspection.scheduledAt.slice(0, 10));
  const [priority, setPriority] = useState(inspection.priority);
  const [internalNotes, setInternalNotes] = useState(inspection.internalNotes ?? '');
  const [title, setTitle] = useState(inspection.jobberVisitTitle ?? '');
  const [details, setDetails] = useState(inspection.jobberVisitDetails ?? '');
  const { updateInspection, updateJobberVisit, assign, reassign } = useAdminMutations();
  const visitEditable = visitCanBeEdited(inspection);
  const canAssign = usePermissions().has('inspections:assign');
  const current = (inspection.assignments ?? []).find((assignment) => assignment.isCurrent);
  const technicians = useTechnicians({ page: 1, pageSize: 100, active: true }, canAssign);
  const [technicianId, setTechnicianId] = useState(current?.technicianId ?? '');
  // One key a window: saving again after a later part failed assigns once.
  const [assignmentKey] = useState(() => crypto.randomUUID());
  const routing = current ? reassign : assign;
  const busy = updateInspection.isPending || updateJobberVisit.isPending || routing.isPending;
  const failure = updateInspection.error ?? updateJobberVisit.error ?? routing.error;

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await updateInspection.mutateAsync({
        id: inspection.id,
        scheduledAt: new Date(scheduledAt).toISOString(),
        priority,
        internalNotes: internalNotes.trim(),
      });
      // Only when changed: an unchanged save must not send Jobber an edit. If it
      // fails the dialog stays open, and saving again repeats the first part
      // harmlessly.
      const visitChanged =
        title.trim() !== (inspection.jobberVisitTitle ?? '') || details !== (inspection.jobberVisitDetails ?? '');
      if (visitEditable && visitChanged)
        await updateJobberVisit.mutateAsync({ id: inspection.id, title: title.trim() || undefined, details });
      // Last, so the technician is sent to the day just saved. Only when somebody else was chosen.
      if (canAssign && technicianId && technicianId !== current?.technicianId)
        await routing.mutateAsync({ id: inspection.id, technicianId, idempotencyKey: assignmentKey });
      onClose();
    } catch {
      // The mutation surfaces the sanitized API error inline.
    }
  }

  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-2xl">
        <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>Edit job</DialogTitle>
            <DialogDescription>
              Update operational details without changing the inspection&rsquo;s audited identity.
            </DialogDescription>
          </DialogHeader>

          <dl
            aria-label="Fixed inspection context"
            className="bg-muted/40 grid gap-3 rounded-lg border p-3 sm:grid-cols-3"
          >
            <div className="min-w-0">
              <dt className="text-muted-foreground text-xs">Property</dt>
              <dd className="truncate text-sm font-medium">
                {inspection.propertywareBuilding?.name ?? 'Property snapshot'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground text-xs">Scope</dt>
              <dd className="truncate text-sm font-medium">
                {inspection.propertywareUnit?.name ?? 'Entire property'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground text-xs">Type</dt>
              {/* The type is not a status: plain words, as the page header
                  says it (console-development). */}
              <dd className="truncate text-sm font-medium">
                {INSPECTION_TYPE_CHILDREN.find((child) => child.type === inspection.inspectionType)
                  ?.title ?? humanize(inspection.inspectionType)}
              </dd>
            </div>
          </dl>

          <Field>
            <FieldLabel htmlFor="edit-inspection-schedule">Scheduled date</FieldLabel>
            {/* Date only, matching the DATE column. The hour this used to collect
                was never used by the schedule it claims to control.

                Locked on a Jobber visit unless the console's edits are sent to
                Jobber: otherwise the sync puts Jobber's date back on its next
                pass, and the API refuses it. The description says which. */}
            <DatePicker
              disabled={inspection.scheduledInJobber && !inspection.jobberEditsPushed}
              id="edit-inspection-schedule"
              onChange={setScheduledAt}
              value={scheduledAt}
            />
            <FieldDescription>
              {inspection.scheduledInJobber && inspection.jobberEditsPushed ? (
                <>Scheduled in Jobber. A new date here moves the Jobber visit to it too.</>
              ) : inspection.scheduledInJobber ? (
                <>Scheduled in Jobber. Change the date there and it updates here.</>
              ) : (
                <>Controls when this inspection appears in the technician&rsquo;s schedule.</>
              )}
            </FieldDescription>
          </Field>

          {canAssign ? (
            <Field>
              <FieldLabel htmlFor="edit-inspection-technician">Technician</FieldLabel>
              <Select
                disabled={technicians.isLoading}
                onValueChange={(next) => setTechnicianId(next === NOBODY ? '' : next)}
                value={technicianId || NOBODY}
              >
                <SelectTrigger className="w-full" id="edit-inspection-technician">
                  <SelectValue placeholder="Nobody yet" />
                </SelectTrigger>
                <SelectContent>
                  {current ? null : <SelectItem value={NOBODY}>Nobody yet</SelectItem>}
                  {/* Whoever is on it is listed even where the list does not hold them: inactive since, or past its first hundred. */}
                  {current && !technicians.data?.items.some((item) => item.id === current.technicianId) ? (
                    <SelectItem value={current.technicianId}>{current.technician?.displayName ?? 'The technician on it'}</SelectItem>
                  ) : null}
                  {technicians.data?.items.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.displayName} · {item.workload?.current ?? 0} current
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                {current
                  ? 'Choosing somebody else reassigns the job when you save: they are told, and the previous assignment stays in the history.'
                  : 'Choosing somebody assigns the job when you save, and they are told.'}
              </FieldDescription>
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor="edit-inspection-priority">Priority</FieldLabel>
            <Select onValueChange={setPriority} value={priority}>
              <SelectTrigger className="w-full" id="edit-inspection-priority">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="STANDARD">Standard</SelectItem>
                <SelectItem value="HIGH">High</SelectItem>
              </SelectContent>
            </Select>
            <FieldDescription>
              Use High only when the inspection requires operational attention.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="edit-inspection-notes">Booking note</FieldLabel>
            <Textarea
              id="edit-inspection-notes"
              maxLength={NOTES_LIMIT}
              onChange={(event) => setInternalNotes(event.target.value)}
              value={internalNotes}
            />
            <FieldDescription>
              Visible to authorized operations staff and the assigned technician in the mobile app ·{' '}
              {internalNotes.length}/{NOTES_LIMIT}
            </FieldDescription>
          </Field>

          {visitEditable ? (
            <>
              <Field>
                <FieldLabel htmlFor="jobber-visit-title-input">Visit title</FieldLabel>
                <Input
                  id="jobber-visit-title-input"
                  maxLength={300}
                  onChange={(event) => setTitle(event.target.value)}
                  value={title}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="jobber-visit-details-input">Details</FieldLabel>
                <Textarea
                  className="min-h-48 font-mono text-xs leading-relaxed"
                  id="jobber-visit-details-input"
                  maxLength={10000}
                  onChange={(event) => setDetails(event.target.value)}
                  value={details}
                />
                <FieldDescription>
                  {inspection.scheduledInJobber
                    ? 'The title and Details are saved here and sent to the visit in Jobber.'
                    : 'The title and Details are saved here and sent with the booking, which has not reached Jobber yet.'}{' '}
                  Keep the services line and the completion steps as they are: the app reads the
                  services from them, and the sync reads the kind of inspection.
                </FieldDescription>
              </Field>
            </>
          ) : null}

          <Alert>
            <AlertDescription>
              The property, lease and type are snapshotted when the inspection is created and
              determine its approved areas and lifecycle comparison. Cancel and recreate the
              inspection if its identity is incorrect.
            </AlertDescription>
          </Alert>

          {failure ? (
            <Alert variant="destructive">
              <AlertDescription>{failure.message}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={!scheduledAt || busy} type="submit">
              {busy ? <Spinner /> : null}
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The two "state a reason, then confirm" flows.
 *
 * Both are AlertDialogs whose action is a real submit button rather than
 * `AlertDialogAction` — that closes the dialog on click, which would skip the
 * reason validation entirely.
 */
function ReasonAlertDialog({
  title,
  description,
  label,
  cancelLabel,
  confirmLabel,
  pendingLabel,
  inputId,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  description: string;
  label: string;
  cancelLabel: string;
  confirmLabel: string;
  pendingLabel: string;
  inputId: string;
  pending: boolean;
  error?: Error | null;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');

  return (
    <AlertDialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit(reason.trim());
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{description}</AlertDialogDescription>
          </AlertDialogHeader>

          <Field>
            <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
            <Textarea
              id={inputId}
              maxLength={REASON_LIMIT}
              minLength={2}
              onChange={(event) => setReason(event.target.value)}
              required
              value={reason}
            />
            <FieldDescription>
              {reason.length}/{REASON_LIMIT} characters
            </FieldDescription>
          </Field>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error.message}</AlertDescription>
            </Alert>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel onClick={onClose} type="button">
              {cancelLabel}
            </AlertDialogCancel>
            <Button disabled={reason.trim().length < 2 || pending} type="submit" variant="destructive">
              {pending ? <Spinner /> : null}
              {pending ? pendingLabel : confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function InspectionCancelDialog({
  inspectionId,
  onClose,
}: {
  inspectionId: string;
  onClose: () => void;
}) {
  const mutation = useAdminMutations().updateInspection;
  return (
    <ReasonAlertDialog
      cancelLabel="Keep inspection"
      confirmLabel="Cancel inspection"
      description="Cancellation closes the current technician assignment but preserves its history."
      error={mutation.error}
      inputId="cancel-inspection-reason"
      label="Cancellation reason"
      onClose={onClose}
      onSubmit={async (reason) => {
        try {
          await mutation.mutateAsync({
            id: inspectionId,
            status: 'CANCELLED',
            cancellationReason: reason,
          });
          onClose();
        } catch {
          // The mutation surfaces the sanitized API error inline.
        }
      }}
      pending={mutation.isPending}
      pendingLabel="Cancelling…"
      title="Cancel inspection"
    />
  );
}

export function InspectionUnassignDialog({
  inspectionId,
  onClose,
}: {
  inspectionId: string;
  onClose: () => void;
}) {
  const mutation = useAdminMutations().unassign;
  return (
    <ReasonAlertDialog
      cancelLabel="Keep assignment"
      confirmLabel="Unassign technician"
      description="The assignment remains in history and the inspection becomes available for reassignment."
      error={mutation.error}
      inputId="unassign-inspection-reason"
      label="Reason"
      onClose={onClose}
      onSubmit={async (reason) => {
        try {
          await mutation.mutateAsync({ id: inspectionId, reason });
          onClose();
        } catch {
          // The mutation surfaces the sanitized API error inline.
        }
      }}
      pending={mutation.isPending}
      pendingLabel="Unassigning…"
      title="Unassign technician"
    />
  );
}
