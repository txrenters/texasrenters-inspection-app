'use client';

import {
  jobberVisitScheduleSchema,
  jobberVisitTextSchema,
  type JobberDayRow,
  type JobberPerson,
  type JobberVisitEditable,
} from '@texasrenters/shared';
import { PlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import {
  useJobberVisitChange,
  useJobberVisitEditable,
  useScheduleEdits,
  type JobberVisitChangeRequest,
} from '@/lib/jobber-visit-changes';
import { cn } from '@/lib/utils';

import { PersonDisc } from './person-disc';
import { TeamPicker } from './team-picker';

/** Said beside what Jobber's Edit visit has and this one does not yet. */
export const COMING_NEXT = 'Coming next';

/** What a save says about where it went. */
export const editsNote = (mode: 'test' | 'live') =>
  mode === 'test'
    ? 'Test: a change is saved in this app only. Nothing is sent to Jobber.'
    : 'Saving sends the change to Jobber.';

/**
 * Jobber's "Edit visit" window (2026-12-01): the title and instructions, the
 * days and times or Anytime, and the team, then Delete, Cancel and Save.
 * Checklists, line items, the email to the team and the reminder are drawn
 * where Jobber has them and marked as coming next.
 *
 * Schedule later (the office, 2026-12-21: "when click, it should go to
 * unscheduled card section") takes the visit off its day, as Jobber's does:
 * it leaves the calendar as it is saved and is a card in Unscheduled once
 * Jobber has it on no day and somebody is on it. Not for a visit that is an
 * inspection here: the sync deletes an inspection Jobber has on no day.
 *
 * Save sends only what was changed, one kind at a time. Where it goes is the
 * server's: this app only in test, this app and Jobber once live.
 *
 * Its title and Close stay at the top and Delete, Cancel and Save at the
 * bottom, with the form scrolling between them (2026-12-07): on the office's
 * screens the form is taller than the window, and Save was out of sight.
 */
export function EditVisitDialog({
  jobberVisitId,
  row,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  jobberVisitId: string;
  row: JobberDayRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const query = useJobberVisitEditable(jobberVisitId, open);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex max-h-[90vh] w-[46rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[46rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Edit visit</DialogTitle>
        </div>
        {query.data ? (
          // Mounted on what was read, so opening it again starts from the visit, not from what was typed last.
          <EditVisitForm key={query.dataUpdatedAt} onDone={() => onOpenChange(false)} row={row} visit={query.data} />
        ) : (
          <div className="space-y-3 px-5 py-4">
            {query.isError ? (
              <p className="text-destructive text-sm" role="alert">
                {query.error instanceof Error ? query.error.message : 'The visit could not be read.'}
              </p>
            ) : (
              <Skeleton className="h-64 w-full" />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditVisitForm({ visit, row, onDone }: { visit: JobberVisitEditable; row: JobberDayRow; onDone: () => void }) {
  const mode = useScheduleEdits();
  const change = useJobberVisitChange();
  const [title, setTitle] = useState(visit.title);
  const [instructions, setInstructions] = useState(visit.instructions);
  const [schedule, setSchedule] = useState(visit.schedule);
  const [team, setTeam] = useState<JobberPerson[]>(visit.team);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const anytime = schedule.startTime === null && schedule.endTime === null;
  const later = schedule.later === true;

  const teamIds = team.map((person) => person.jobberUserId);
  const textChanged = title !== visit.title || instructions !== visit.instructions;
  const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(visit.schedule);
  const teamChanged = JSON.stringify(teamIds) !== JSON.stringify(visit.team.map((person) => person.jobberUserId));

  const save = async () => {
    setProblem(null);
    const requests: JobberVisitChangeRequest[] = [];
    if (textChanged) {
      const text = jobberVisitTextSchema.safeParse({ title, instructions });
      if (!text.success) return setProblem(text.error.issues[0]?.message ?? 'The title is not valid.');
      requests.push({ jobberVisitId: visit.jobberVisitId, kind: 'DETAILS', value: text.data });
    }
    if (scheduleChanged) {
      const days = jobberVisitScheduleSchema.safeParse(schedule);
      if (!days.success) return setProblem(days.error.issues[0]?.message ?? 'The schedule is not valid.');
      requests.push({ jobberVisitId: visit.jobberVisitId, kind: 'SCHEDULE', value: days.data });
    }
    if (teamChanged) requests.push({ jobberVisitId: visit.jobberVisitId, kind: 'TEAM', value: { jobberUserIds: teamIds } });
    if (!requests.length) return onDone();

    setSaving(true);
    try {
      // One at a time: each is its own change, and a refusal names the one refused.
      for (const request of requests) await change.mutateAsync(request);
      onDone();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The change could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setProblem(null);
    setSaving(true);
    try {
      await change.mutateAsync({ jobberVisitId: visit.jobberVisitId, kind: 'DELETE', value: {} });
      onDone();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The visit could not be deleted.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_13rem]">
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="visit-title">Title</Label>
            <Input id="visit-title" maxLength={255} onChange={(event) => setTitle(event.target.value)} value={title} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="visit-instructions">Instructions</Label>
            <Textarea
              className="max-h-48 min-h-20"
              id="visit-instructions"
              onChange={(event) => setInstructions(event.target.value)}
              value={instructions}
            />
          </div>
        </div>
        <section>
          <h3 className="font-semibold">Job details</h3>
          <dl className="mt-1 grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-1">
            <dt className="text-muted-foreground">Job #</dt>
            <dd>{row.jobber?.jobNumber ?? '—'}</dd>
            <dt className="text-muted-foreground">Client</dt>
            <dd>{row.property}</dd>
            <dt className="text-muted-foreground">Address</dt>
            <dd>{row.jobber?.address ?? '—'}</dd>
          </dl>
        </section>
      </div>

      {/* Not three equal columns: Schedule holds two dates and two times side by side, and in a third of the
          window the dates read "Mon, …" and the times were cut off (2026-12-07). */}
      <div className="grid gap-5 sm:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,2fr)]">
        <section className="space-y-2">
          <h3 className="font-semibold">Schedule</h3>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="visit-start-date">Start date</Label>
              <DatePicker
                disabled={later}
                format="short"
                id="visit-start-date"
                onChange={(startDate) =>
                  // The end follows a start moved past it, as Jobber's does.
                  setSchedule((now) => ({ ...now, startDate, endDate: now.endDate < startDate ? startDate : now.endDate }))
                }
                value={schedule.startDate}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="visit-end-date">End date</Label>
              <DatePicker
                disabled={later}
                format="short"
                id="visit-end-date"
                min={schedule.startDate}
                onChange={(endDate) => setSchedule((now) => ({ ...now, endDate }))}
                value={schedule.endDate}
              />
            </div>
          </div>
          <label className={cn('flex w-fit items-center gap-2', visit.inspectionId ? 'text-muted-foreground' : 'cursor-pointer')}>
            <Checkbox
              checked={later}
              disabled={Boolean(visit.inspectionId)}
              // Absent, not false, when unticked: the schedule then reads as it did, and nothing is saved for it.
              onCheckedChange={(ticked) =>
                setSchedule((now) => {
                  const next = { ...now };
                  delete next.later;
                  return ticked === true ? { ...next, later: true } : next;
                })
              }
            />
            Schedule later
          </label>
          {visit.inspectionId ? (
            <p className="text-muted-foreground text-xs">An inspection has to be on a day: move it to another day instead.</p>
          ) : later ? (
            <p className="text-muted-foreground text-xs" role="status">
              {mode === 'test'
                ? 'Test: it leaves the calendar in this app only.'
                : 'It leaves the calendar, and is in Unscheduled once Jobber has taken it off its day.'}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="visit-start-time">Start time</Label>
              <Input
                disabled={anytime || later}
                id="visit-start-time"
                onChange={(event) => setSchedule((now) => ({ ...now, startTime: event.target.value || null }))}
                type="time"
                value={schedule.startTime ?? ''}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="visit-end-time">End time</Label>
              <Input
                disabled={anytime || later}
                id="visit-end-time"
                onChange={(event) => setSchedule((now) => ({ ...now, endTime: event.target.value || null }))}
                type="time"
                value={schedule.endTime ?? ''}
              />
            </div>
          </div>
          <label className="flex w-fit cursor-pointer items-center gap-2">
            <Checkbox
              checked={anytime}
              disabled={later}
              onCheckedChange={(ticked) =>
                setSchedule((now) =>
                  ticked === true
                    ? { ...now, startTime: null, endTime: null }
                    : { ...now, startTime: '09:00', endTime: '10:00' },
                )
              }
            />
            Anytime
          </label>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">Team</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <TeamPicker onChange={(_ids, people) => setTeam(people)} selected={teamIds}>
              <button
                aria-label="Assign team members"
                className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border"
                type="button"
              >
                <PlusIcon className="size-4" />
              </button>
            </TeamPicker>
            {team.length ? (
              team.map((person) => (
                <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5" key={person.jobberUserId}>
                  <PersonDisc name={person.name} />
                  <span className="truncate">{person.name}</span>
                  <button
                    aria-label={`Remove ${person.name}`}
                    className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                    onClick={() => setTeam((now) => now.filter((other) => other.jobberUserId !== person.jobberUserId))}
                    type="button"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </span>
              ))
            ) : (
              <span className="text-muted-foreground">Nobody yet</span>
            )}
          </div>
          {/* One run of words beside the box: as three flex children they wrapped as two ragged columns. */}
          <label className="text-muted-foreground flex w-fit items-start gap-2" title={COMING_NEXT}>
            <Checkbox checked={false} className="mt-0.5" disabled />
            <span>
              Email team when assigned <span className="text-xs italic">({COMING_NEXT})</span>
            </span>
          </label>
          <p className="text-muted-foreground">
            Team reminder <span className="text-xs italic">({COMING_NEXT})</span>
          </p>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">Checklists</h3>
          <p className="text-muted-foreground italic">{COMING_NEXT}</p>
        </section>
      </div>

      <section className="rounded-md border px-4 py-3">
        <h3 className="font-semibold">Line items</h3>
        <p className="text-muted-foreground mt-1 italic">{COMING_NEXT}</p>
      </section>
      </div>

      {/* Where a save goes, why one was refused, and the buttons: always in sight. */}
      <div className="shrink-0 space-y-3 border-t px-5 py-3">
      {mode !== 'off' ? (
        <p className="bg-muted rounded-md px-3 py-2 text-xs" role="note">
          {editsNote(mode)}
        </p>
      ) : null}
      {problem ? (
        <p className="text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        {visit.inspectionId ? (
          <p className="text-muted-foreground text-xs">This visit is an inspection: cancel it from the inspection’s page.</p>
        ) : (
          <Button disabled={saving} onClick={() => setConfirmDelete(true)} type="button" variant="destructive">
            Delete
          </Button>
        )}
        <Button className="ml-auto" disabled={saving} onClick={onDone} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={saving} type="submit">
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
      </div>

      <AlertDialog onOpenChange={setConfirmDelete} open={confirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this visit?</AlertDialogTitle>
            <AlertDialogDescription>
              {visit.title || row.property}.{' '}
              {mode === 'live'
                ? 'It is deleted in Jobber too, and cannot be brought back from here.'
                : 'This is a test: it is marked deleted here only, and Jobber keeps it.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Delete the visit</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
