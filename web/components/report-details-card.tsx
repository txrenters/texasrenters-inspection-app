'use client';

import { jobWorkLine, type AdminInspection } from '@texasrenters/shared';
import { useState, type FormEvent } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { formatScheduledDate } from '@/lib/format';
import { useAdminMutations } from '@/lib/queries';

/**
 * The title and date the job's report prints, in the side panel (the office,
 * 2026-12-15: "we should also be able to change the date, change the job title
 * ... on the about this inspection side drawer").
 *
 * The report's only, as the user decided: the Jobber visit and its title in
 * Jobber, the day the console lists the visit under, and the timesheet keep
 * what they have. Unset, the report prints the form's name and the day the
 * job was completed, as it always has.
 */
export function ReportDetailsCard({ inspection }: { inspection: AdminInspection }) {
  const canEdit = usePermissions().has('inspections:manage');
  const [editing, setEditing] = useState(false);
  return (
    <Card aria-labelledby="report-details-title">
      <CardHeader>
        <CardTitle id="report-details-title" variant="label">
          Report
        </CardTitle>
        {canEdit ? (
          <CardAction>
            <Button className="h-7 px-2 text-xs" onClick={() => setEditing(true)} size="sm" variant="ghost">
              Change
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <dl className="grid gap-2 text-sm">
          <div className="grid gap-0.5">
            <dt className="text-muted-foreground text-xs">Title</dt>
            <dd className="break-words">{inspection.reportTitle ?? <span className="text-muted-foreground">The form&apos;s name</span>}</dd>
          </div>
          <div className="grid gap-0.5">
            <dt className="text-muted-foreground text-xs">Date</dt>
            <dd>
              {inspection.reportDate ? (
                formatScheduledDate(inspection.reportDate)
              ) : (
                <span className="text-muted-foreground">The day it was completed</span>
              )}
            </dd>
          </div>
        </dl>
      </CardContent>
      {editing ? <ReportDetailsDialog inspection={inspection} onClose={() => setEditing(false)} /> : null}
    </Card>
  );
}

/**
 * What a change of type does, said before Save (the user's decisions,
 * 2026-12-16): the whole job follows, what was recorded stays, and the AI's
 * findings stay until a room is re-run. Every title naming the old kind is
 * renamed, here and on the job and visit in Jobber (2026-12-17).
 */
function TypeChangeNote({ to }: { to: RetypableType }) {
  return (
    <span className="grid gap-1">
      <span className="text-foreground font-medium">
        This becomes a {to === 'MOVE_OUT' ? 'move-out' : 'move-in'} inspection.
      </span>
      <span>
        {to === 'MOVE_OUT'
          ? 'Its report prints as the exit inspection and is compared with the latest move-in before it. It stops being the move-in the next move-out is compared with.'
          : 'It gets the Good and Needs review reports and becomes the move-in the next move-out is compared with. Its own comparison is dropped.'}
      </span>
      <span>
        Rooms, videos, photos, answers and findings stay as they are. The AI’s findings stay as written until you
        re-run the AI on a room. Invoices already made keep their lines.
      </span>
      <span>
        Every title that says {to === 'MOVE_OUT' ? '“Move in”' : '“Move out”'} becomes{' '}
        {to === 'MOVE_OUT' ? '“Move out”' : '“Move in”'}, here and on the job and visit in Jobber.
      </span>
    </span>
  );
}

/** The two types the office can change into each other with the title (the user, 2026-12-16). */
type RetypableType = 'MOVE_IN' | 'MOVE_OUT';
const RETYPABLE_OPTIONS = [
  { value: 'MOVE_IN', label: 'Move-in' },
  { value: 'MOVE_OUT', label: 'Move-out' },
] as const;

function isRetypable(type: string | null | undefined): type is RetypableType {
  return type === 'MOVE_IN' || type === 'MOVE_OUT';
}

/**
 * The type a title names: "Move out inspection" is a move-out. Null when it
 * names neither, or both, so a title like "Move-in after the move-out" is
 * left for the office to say.
 */
export function typeNamedIn(title: string): RetypableType | null {
  const moveOut = /\bmove[\s-]*out\b/i.test(title);
  const moveIn = /\bmove[\s-]*in\b/i.test(title);
  if (moveOut === moveIn) return null;
  return moveOut ? 'MOVE_OUT' : 'MOVE_IN';
}

/**
 * Changes the report's title, its date, or both. `field` narrows it to the one
 * the office pressed the pencil beside (2026-12-15: "add the edit icon or
 * pencil icon beside the actual item"); the other is left as it is.
 *
 * Beside the title, on a move-in or a move-out, the type (the office,
 * 2026-12-16: "if rename it like from move in inspection to move out
 * inspection, it should also become a move out inspection not just a mere
 * title but the whole job is"). It follows the words typed until the office
 * picks one itself.
 */
export function ReportDetailsDialog({
  inspection,
  onClose,
  field,
}: {
  inspection: AdminInspection;
  onClose: () => void;
  field?: 'title' | 'date';
}) {
  const showTitle = field !== 'date';
  const showDate = field !== 'title';
  const { updateReportDetails } = useAdminMutations();
  const [title, setTitle] = useState(inspection.reportTitle ?? '');
  // Opened beside the date, it starts on the day shown there; empty would read as no date at all.
  const startDate = inspection.reportDate ?? (field === 'date' ? (inspection.scheduledAt?.slice(0, 10) ?? '') : '');
  const [date, setDate] = useState(startDate);
  const [reason, setReason] = useState('');
  const today = businessToday();
  // What the report prints with no title of the office's own.
  const placeholderTitle = jobWorkLine(inspection) || 'The form’s name';
  const currentType = isRetypable(inspection.inspectionType) ? inspection.inspectionType : null;
  const showType = showTitle && currentType !== null;
  const [pickedType, setPickedType] = useState<RetypableType | null>(null);
  // The office's own pick wins; otherwise what the typed title names, then what it is now.
  const type = currentType ? (pickedType ?? (title.trim() ? typeNamedIn(title) : null) ?? currentType) : null;
  const retyped = showType && type !== currentType;
  const changed = title.trim() !== (inspection.reportTitle ?? '') || date !== startDate || retyped;
  const reasonReady = reason.trim().length >= 3;
  const dateProblem = date && date > today ? 'A report cannot be dated after today.' : null;
  const ready = changed && reasonReady && !dateProblem;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    updateReportDetails.mutate(
      {
        id: inspection.id,
        // A field the dialog did not show is left out, so the server leaves it as it is.
        ...(showTitle ? { reportTitle: title.trim() || null } : {}),
        ...(showDate ? { reportDate: date || null } : {}),
        ...(retyped && type ? { inspectionType: type } : {}),
        reason: reason.trim(),
      },
      { onSuccess: onClose },
    );
  }

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-lg">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {field === 'title' ? 'Change the title' : field === 'date' ? 'Change the date' : 'Change the report’s title and date'}
            </DialogTitle>
            <DialogDescription>
              {field === 'title'
                ? showType
                  ? 'The title, and the type with it when it names another. Only a change of type reaches Jobber, as the job’s new name.'
                  : 'Only the report’s title changes. Nothing is sent to Jobber.'
                : 'Only the report changes. The visit stays on the day it was walked, here, in Jobber and on the timesheet, and nothing is sent to Jobber.'}
            </DialogDescription>
          </DialogHeader>

          {showTitle ? (
            <Field>
              <FieldLabel htmlFor="report-title">Title</FieldLabel>
              <Input
                autoFocus={field === 'title'}
                id="report-title"
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={placeholderTitle}
                value={title}
              />
              <FieldDescription>Leave empty for “{placeholderTitle}”.</FieldDescription>
            </Field>
          ) : null}

          {showType && type ? (
            <Field>
              <FieldLabel>Type</FieldLabel>
              <SegmentedControl aria-label="Type" onChange={setPickedType} options={RETYPABLE_OPTIONS} value={type} />
              {retyped ? (
                <Alert>
                  <AlertDescription>
                    <TypeChangeNote to={type} />
                  </AlertDescription>
                </Alert>
              ) : (
                <FieldDescription>Follows the title; pick one to change the whole job, not only its words.</FieldDescription>
              )}
            </Field>
          ) : null}

          {showDate ? (
            <Field>
              <FieldLabel htmlFor="report-date">Date</FieldLabel>
              <Input
                autoFocus={field === 'date'}
                id="report-date"
                max={today}
                onChange={(event) => setDate(event.target.value)}
                type="date"
                value={date}
              />
              <FieldDescription>Leave empty to print the day it was completed.</FieldDescription>
              <FieldError>{dateProblem}</FieldError>
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor="report-reason">Reason</FieldLabel>
            <Textarea
              id="report-reason"
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. The walkthrough was on the 12th; it was closed in Jobber on the 15th."
              value={reason}
            />
            <FieldError>{reason.length > 0 && !reasonReady ? 'Say why, in a few words.' : null}</FieldError>
          </Field>

          {updateReportDetails.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{updateReportDetails.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={!ready || updateReportDetails.isPending} type="submit">
              {updateReportDetails.isPending ? <Spinner /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
