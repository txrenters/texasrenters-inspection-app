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
 * Changes the report's title, its date, or both. `field` narrows it to the one
 * the office pressed the pencil beside (2026-12-15: "add the edit icon or
 * pencil icon beside the actual item"); the other is left as it is.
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
  const changed = title.trim() !== (inspection.reportTitle ?? '') || date !== startDate;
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
                ? 'Only the report’s title changes. Nothing is sent to Jobber.'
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
