'use client';

import {
  NO_VISIT_EXTRAS,
  NO_VISIT_REMINDER_LABEL,
  VISIT_REMINDER_CHOICES,
  visitReminderLabel,
  type JobberDayRow,
  type VisitChecklist,
  type VisitExtrasInput,
} from '@texasrenters/shared';
import { CalendarIcon, ChevronRightIcon, EllipsisIcon, MapPinIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { OfficeNotes, TechnicianNotes } from '@/components/job-notes';
import { useAppVisitActions } from '@/lib/app-visit-actions';
import { BUSINESS_TIME_ZONE, businessTimeOfDay, businessToday } from '@/lib/clock';
import { formatScheduledDate } from '@/lib/format';
import { useItSwitch } from '@/lib/it-switches';
import { useInspection } from '@/lib/queries';

import {
  lineDraftOf,
  linesOfDrafts,
  useSaveVisitExtras,
  useVisitExtras,
  VisitChecklistsEditor,
  VisitChecklistsRead,
  VisitLineItemsEditor,
  VisitLineItemsRead,
  type LineDraft,
} from './app-visit-extras';
import { appVisitTitle, TechnicianPicker, VisitOnFile } from './app-visit-popup';
import { COMING_NEXT } from './edit-visit-dialog';
import { FindATimeDialog } from './find-a-time-dialog';
import { useSaveVisitReminder, useVisitReminder } from '@/lib/visit-reminder';
import { useSaveVisitScheduleLater, useVisitScheduleLater } from '@/lib/visit-schedule-later';

import { PersonDisc } from './person-disc';

/** A visit's windows, opened from its popup: the same two a Jobber visit has. */
export type AppVisitWindow = 'details' | 'edit' | 'find';

/** Said where Jobber's window has something this app does not keep for its own visits yet. */
export const NOT_KEPT_HERE_YET = 'Not in this app yet';

/** The visit's team reminder as it is set, in Jobber's words. */
function VisitReminderRead({ inspectionId }: { inspectionId: string | null | undefined }) {
  const reminder = useVisitReminder(inspectionId);
  return <p className="text-muted-foreground mt-1">{reminder.isLoading ? 'Reading…' : visitReminderLabel(reminder.data?.minutesBefore)}</p>;
}

/** "14:30": the Texas clock time of an instant, as a time field takes it. */
export const clockOf = (instant: string | null | undefined): string | null =>
  instant
    ? new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
        new Date(instant),
      )
    : null;

/**
 * Visit details and Edit visit for a visit only this app has (the office,
 * 2026-12-21, shown Details going to the inspection's page and Edit opening a
 * day and a box of notes: "we are cloning the jobber!!!!!!" and, of Jobber's
 * Visit details, "it should be like this"). They are the windows a Jobber
 * visit has, laid out the same, so the Schedule reads the same once Jobber is
 * gone; what they show and save is this app's own record of the visit.
 */
export function AppVisitWindows({
  row,
  date,
  done,
  person,
  shown,
  onShown,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  date: string;
  done: boolean;
  /** Who is on it, by name; null for nobody. */
  person: string | null;
  shown: AppVisitWindow | null;
  onShown: (shown: AppVisitWindow | null) => void;
  /** Where the keyboard goes when a window closes: the popup it was opened from is gone by then. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <>
      <AppVisitDetailsDialog
        date={date}
        done={done}
        onCloseAutoFocus={onCloseAutoFocus}
        onEdit={() => onShown('edit')}
        onOpenChange={(open) => onShown(open ? 'details' : null)}
        open={shown === 'details'}
        person={person}
        row={row}
      />
      <AppVisitEditDialog
        date={date}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={(open) => onShown(open ? 'edit' : null)}
        open={shown === 'edit'}
        person={person}
        row={row}
      />
      <FindATimeDialog
        date={date}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={(open) => onShown(open ? 'find' : null)}
        open={shown === 'find'}
        row={row}
      />
    </>
  );
}

/**
 * Jobber's "Visit details" window, for a visit Jobber does not have: the title
 * and address, the day and Directions, Mark Complete and More Actions, then
 * Info, Client, Notes and Checklists. Drawn from the day the Schedule already
 * holds, so opening it asks the server nothing.
 */
function AppVisitDetailsDialog({
  row,
  date,
  done,
  person,
  open,
  onOpenChange,
  onEdit,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  date: string;
  done: boolean;
  person: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { completed } = useAppVisitActions();
  // Its checklists and line items: one read of this app's own row as the window opens.
  const extras = useVisitExtras(row.inspectionId, open);
  const [confirming, setConfirming] = useState(false);
  const inspectionId = row.inspectionId ?? '';
  const title = appVisitTitle(row);
  const address = row.here?.address ?? null;
  const time = businessTimeOfDay(row.here?.startAt ?? null);
  const directions = address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="top-[5vh] flex max-h-[90vh] w-[40rem] max-w-[calc(100vw-2rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[40rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Visit details</DialogTitle>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm [scrollbar-gutter:stable]">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <div>
              <p className="text-heading text-base leading-snug font-semibold">{title}</p>
              <div className="mt-2">{address ? <p>{address}</p> : title !== row.property ? <p>{row.property}</p> : null}</div>
            </div>
            <div className="space-y-2">
              <p className="flex items-center gap-2 font-semibold">
                <CalendarIcon className="size-4" />
                {formatScheduledDate(date)} {time ?? 'Anytime'}
              </p>
              {directions ? (
                <a className="flex items-center gap-2 font-semibold" href={directions} rel="noreferrer" target="_blank">
                  <MapPinIcon className="text-primary size-4" />
                  Directions
                </a>
              ) : null}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Button disabled={done || completed.isPending} onClick={() => setConfirming(true)}>
              {done ? 'Completed' : 'Mark Complete'}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="text-primary" variant="outline">
                  <EllipsisIcon className="size-4" />
                  More Actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
                {row.job ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/jobs/${row.job.id}`}>Open the job</Link>
                  </DropdownMenuItem>
                ) : null}
                {row.inspectionId ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/inspections/${row.inspectionId}`}>Open inspection</Link>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {completed.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {completed.error instanceof Error ? completed.error.message : 'The change could not be saved.'}
            </p>
          ) : null}
          <Tabs defaultValue="info">
            <TabsList>
              <TabsTrigger value="info">Info</TabsTrigger>
              <TabsTrigger value="client">Client</TabsTrigger>
              <TabsTrigger value="notes">Notes</TabsTrigger>
              <TabsTrigger value="checklists">Checklists</TabsTrigger>
            </TabsList>
            <TabsContent className="space-y-4 pt-3" value="info">
              <section>
                <h3 className="font-semibold">Details</h3>
                <p className="mt-1 max-h-56 overflow-y-auto pr-2 whitespace-pre-line">{row.here?.details?.trim() || 'No details'}</p>
                {open ? <VisitOnFile inspectionId={row.inspectionId} /> : null}
              </section>
              <section className="border-t pt-3">
                <h3 className="font-semibold">Instructions</h3>
                <p className="mt-1 max-h-56 overflow-y-auto pr-2 whitespace-pre-line">{row.here?.instructions?.trim() || 'No instructions'}</p>
              </section>
              <div className="grid gap-4 border-t pt-3 sm:grid-cols-3">
                <section>
                  <h3 className="font-semibold">Job</h3>
                  {row.job ? (
                    <div className="mt-1">
                      <Link className="text-primary flex items-center justify-between underline underline-offset-2" href={`/jobs/${row.job.id}`}>
                        Job # {row.job.number}
                        <ChevronRightIcon className="size-4" />
                      </Link>
                      <p className="text-muted-foreground mt-0.5">{title}</p>
                    </div>
                  ) : (
                    <p className="text-muted-foreground mt-1">No job</p>
                  )}
                </section>
                <section>
                  <h3 className="font-semibold">Team</h3>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {person ? (
                      <span className="bg-muted rounded-full px-2 py-0.5 text-xs font-medium">{person}</span>
                    ) : (
                      <span className="text-muted-foreground">Nobody yet</span>
                    )}
                  </div>
                </section>
                <section>
                  <h3 className="font-semibold">Reminders</h3>
                  <VisitReminderRead inspectionId={row.inspectionId} />
                </section>
              </div>
              <section className="border-t pt-3">
                <VisitLineItemsRead extras={extras.data} />
              </section>
            </TabsContent>
            <TabsContent className="space-y-2 pt-3" value="client">
              <p className="text-heading font-semibold">{row.property}</p>
              {address ? <p>{address}</p> : null}
              {row.buildingId ? (
                <Link className="text-primary underline" href={`/properties/${row.buildingId}`}>
                  Open the property
                </Link>
              ) : null}
            </TabsContent>
            <TabsContent className="space-y-2 pt-3" value="notes">
              {row.inspectionId ? <VisitNotes inspectionId={row.inspectionId} /> : <p className="text-muted-foreground">No notes</p>}
            </TabsContent>
            <TabsContent className="pt-3" value="checklists">
              <VisitChecklistsRead extras={extras.data} inspectionId={row.inspectionId} />
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
      <AlertDialog onOpenChange={setConfirming} open={confirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark this visit completed?</AlertDialogTitle>
            <AlertDialogDescription>
              It is closed by hand, without the review. The technician no longer sees it as work to do.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => completed.mutate({ inspectionId, completed: true })}>Mark completed</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

/**
 * Visit details' Notes tab (the office, 2026-12-22: "we are putting jobber
 * experience to inspection app"; it said notes were kept on the visit's own
 * page, with a link there). The office's own notes on the job, the ones its
 * page has, written, changed and deleted here through the same requests. Read
 * as the tab is opened -- one read of this app's own record -- since Radix
 * mounts a tab's content only while it is the one shown.
 */
function VisitNotes({ inspectionId }: { inspectionId: string }) {
  const read = useInspection(inspectionId);
  if (read.isLoading) return <p className="text-muted-foreground">Reading…</p>;
  if (read.isError || !read.data)
    return (
      <p className="text-destructive" role="alert">
        The notes could not be read.
      </p>
    );
  // What the technician wrote and photographed on the visit comes first (2026-12-28).
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 wrap-anywhere">
      <TechnicianNotes inspection={read.data} />
      <OfficeNotes inspection={read.data} />
    </div>
  );
}

/**
 * Jobber's "Edit visit" window, for a visit Jobber does not have: the title
 * and instructions beside the job's details, the days and times or Anytime,
 * the team, then Delete, Cancel and Save -- each where Jobber has it.
 *
 * Saved here, through the requests the visit's own page makes. What this app
 * does not keep for its own visits is drawn in its place and says so: a second
 * day, a second person, and no day at all -- a visit here is on a day. Its
 * title is its own once one is typed (2026-12-22); until then it goes by its
 * job's or its property's.
 */
export function AppVisitEditDialog({
  row,
  date,
  person,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  date: string;
  person: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex max-h-[90vh] w-[46rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[46rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Edit visit</DialogTitle>
        </div>
        {/* Mounted as it opens, so it starts from the visit and not from what was typed last. */}
        {open ? <AppVisitEditForm date={date} onDone={() => onOpenChange(false)} person={person} row={row} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AppVisitEditForm({ row, date, person, onDone }: { row: JobberDayRow; date: string; person: string | null; onDone: () => void }) {
  const { edit, team, instructions } = useAppVisitActions();
  const inspectionId = row.inspectionId ?? '';
  const before = {
    title: appVisitTitle(row),
    notes: row.here?.instructions ?? '',
    start: clockOf(row.here?.startAt),
    end: clockOf(row.here?.endAt),
    technicianId: row.technicianId,
  };
  const [day, setDay] = useState(date);
  // Its own title (the office, 2026-12-22, of what Edit visit lacked beside Jobber's): it opens with what the
  // visit is called now, and one typed is the visit's own from then on. Emptied, it keeps the one it had.
  const [title, setTitle] = useState(before.title);
  const [notes, setNotes] = useState(before.notes);
  const [start, setStart] = useState(before.start);
  const [end, setEnd] = useState(before.end);
  const [onIt, setOnIt] = useState<{ technicianId: string; name: string } | null>(
    before.technicianId ? { technicianId: before.technicianId, name: person ?? 'Assigned' } : null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const anytime = start === null && end === null;
  /**
   * Schedule later (the office, 2026-12-22: "why schedule later is not
   * working?", then "can we have toggle button on for switching on ... put it
   * in it tools"), as Jobber's is (same day, with Jobber's window beside this
   * one: "when i click unscheduled later, it should not take off the assign
   * technician"): ticked, the visit leaves the calendar as it is saved and
   * waits in Unscheduled, and whoever is on it stays on it. It took the
   * technician off, and could not be ticked on a visit nobody was on.
   */
  const laterAllowed = useItSwitch('appVisitScheduleLater');
  const keptLater = useVisitScheduleLater(inspectionId, laterAllowed);
  const saveLater = useSaveVisitScheduleLater();
  const [laterTicked, setLaterTicked] = useState<boolean | undefined>(undefined);
  const later = laterAllowed && (laterTicked ?? keptLater.later);

  /**
   * Its checklists and line items (the office, 2026-12-22: "can we also add
   * checklists and line items? this one is for in app test only"), read as
   * the window opens and saved whole with Save. Null until one is touched, so
   * a window nobody changed them in sends nothing.
   */
  const extras = useVisitExtras(inspectionId);
  const saveExtras = useSaveVisitExtras();
  const [checklists, setChecklists] = useState<VisitChecklist[] | null>(null);
  const [drafts, setDrafts] = useState<LineDraft[] | null>(null);
  const kept = extras.data ?? NO_VISIT_EXTRAS;
  /**
   * Jobber's "Team reminder" (the office, 2026-12-22, of what was drawn here as "Coming next": "okay do it"):
   * read as the window opens, saved with Save. Undefined until it is touched, so an untouched window sends nothing.
   */
  const reminder = useVisitReminder(inspectionId);
  const saveReminder = useSaveVisitReminder();
  const [remind, setRemind] = useState<number | null | undefined>(undefined);
  const keptRemind = reminder.data?.minutesBefore ?? null;
  const shownRemind = remind === undefined ? keptRemind : remind;
  const shownChecklists = checklists ?? kept.checklists;
  const shownDrafts = drafts ?? kept.lineItems.map(lineDraftOf);

  const save = async () => {
    setProblem(null);
    let nextExtras: VisitExtrasInput | null = null;
    if (checklists || drafts) {
      const made = linesOfDrafts(shownDrafts);
      if ('problem' in made) return setProblem(made.problem);
      const ids = (on: readonly VisitChecklist[]) => on.map((checklist) => checklist.id);
      const wanted: VisitExtrasInput = { checklistIds: ids(shownChecklists), lineItems: made.lines };
      if (JSON.stringify(wanted) !== JSON.stringify({ checklistIds: ids(kept.checklists), lineItems: kept.lineItems })) nextExtras = wanted;
    }
    const hoursChanged = !later && (start !== before.start || end !== before.end);
    if (hoursChanged && !anytime) {
      if (!start || !end) return setProblem('Give both a start time and an end time, or tick Anytime.');
      if (end <= start) return setProblem('The end time has to be after the start time.');
    }
    const changes = {
      ...(!later && day && day !== date ? { scheduledAt: day } : {}),
      ...(hoursChanged ? (anytime ? { anytime: true } : { startTime: start!, endTime: end! }) : {}),
    };
    const nextTechnicianId = onIt?.technicianId ?? null;
    const laterChanged = laterAllowed && later !== keptLater.later;
    const teamChanged = nextTechnicianId !== before.technicianId;
    const notesChanged = notes.trim() !== before.notes.trim();
    const titleChanged = Boolean(title.trim()) && title.trim() !== before.title.trim();
    const remindChanged = remind !== undefined && remind !== keptRemind;
    if (!inspectionId || (!Object.keys(changes).length && !teamChanged && !notesChanged && !titleChanged && !nextExtras && !remindChanged && !laterChanged))
      return onDone();

    setSaving(true);
    try {
      // One at a time: each is its own change, and a refusal names the one refused.
      if (Object.keys(changes).length) await edit.mutateAsync({ inspectionId, ...changes });
      // The title and the instructions are one change to the visit's text: the instructions go with either.
      if (notesChanged || titleChanged)
        await instructions.mutateAsync({ inspectionId, instructions: notes.trim(), ...(titleChanged ? { title: title.trim() } : {}) });
      if (nextExtras) await saveExtras.mutateAsync({ inspectionId, extras: nextExtras });
      if (remindChanged) await saveReminder.mutateAsync({ inspectionId, minutesBefore: remind ?? null });
      if (teamChanged)
        await team.mutateAsync({ inspectionId, technicianId: nextTechnicianId, assigned: Boolean(before.technicianId) });
      // Last: a day, an hour or a person changed above puts the visit back on the calendar, and this says where it is to be.
      if (laterChanged || (later && (teamChanged || Object.keys(changes).length))) await saveLater.mutateAsync({ inspectionId, later });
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
      await edit.mutateAsync({ inspectionId, status: 'CANCELLED', cancellationReason: 'Deleted on the Schedule' });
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
              <Label htmlFor="app-visit-title">Title</Label>
              <Input id="app-visit-title" maxLength={300} onChange={(event) => setTitle(event.target.value)} placeholder={before.title} value={title} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="app-visit-notes">Instructions</Label>
              <Textarea
                className="max-h-48 min-h-20"
                id="app-visit-notes"
                maxLength={10000}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Written by the office for this visit"
                value={notes}
              />
            </div>
            <section aria-label="Details">
              <h3 className="font-semibold">Details</h3>
              <p className="text-muted-foreground mt-1 max-h-40 overflow-y-auto pr-2 whitespace-pre-line">
                {row.here?.details?.trim() || 'No details'}
              </p>
              <VisitOnFile inspectionId={row.inspectionId} />
            </section>
          </div>
          <section>
            <h3 className="font-semibold">Job details</h3>
            <dl className="mt-1 grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-1">
              <dt className="text-muted-foreground">Job #</dt>
              <dd>{row.job?.number ?? '—'}</dd>
              <dt className="text-muted-foreground">Client</dt>
              <dd>{row.property}</dd>
              <dt className="text-muted-foreground">Address</dt>
              <dd>{row.here?.address ?? '—'}</dd>
            </dl>
          </section>
        </div>

        <div className="grid gap-5 sm:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,2fr)]">
          <section className="space-y-2">
            <h3 className="font-semibold">Schedule</h3>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="app-visit-start-date">Start date</Label>
                <DatePicker disabled={later} format="short" id="app-visit-start-date" onChange={(next) => next && setDay(next)} value={day} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="app-visit-end-date">End date</Label>
                {/* A visit here is on one day: its end is its start. */}
                <DatePicker disabled format="short" id="app-visit-end-date" onChange={() => undefined} value={day} />
              </div>
            </div>
            {laterAllowed ? (
              <>
                <label className="flex w-fit cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={later}
                    disabled={keptLater.isLoading}
                    onCheckedChange={(ticked) => {
                      setLaterTicked(ticked === true);
                      // Jobber's: a visit taken back from "later" is offered today, the hour from the next one on.
                      if (ticked !== true && keptLater.later) {
                        const hour = Math.min(Number((clockOf(new Date().toISOString()) ?? '08:00').slice(0, 2)) + 1, 23);
                        setDay(businessToday());
                        setStart(`${String(hour).padStart(2, '0')}:00`);
                        setEnd(hour === 23 ? '23:59' : `${String(hour + 1).padStart(2, '0')}:00`);
                      }
                    }}
                  />
                  Schedule later
                </label>
                <p className="text-muted-foreground text-xs">
                  {later
                    ? `Off the calendar and in Unscheduled${onIt ? `, with ${onIt.name} still on it` : ''}. Untick it, or use Find a time, to put it back.`
                    : 'Tick to take the visit off the calendar and leave it in Unscheduled. Whoever is on it stays on it.'}
                </p>
              </>
            ) : (
              <>
                <label className="text-muted-foreground flex w-fit items-center gap-2">
                  <Checkbox checked={false} disabled />
                  Schedule later
                </label>
                <p className="text-muted-foreground text-xs">A visit here has to be on a day: take the technician off it to leave it waiting.</p>
              </>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="app-visit-start-time">Start time</Label>
                <Input
                  disabled={anytime || later}
                  id="app-visit-start-time"
                  onChange={(event) => setStart(event.target.value || null)}
                  type="time"
                  value={start ?? ''}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="app-visit-end-time">End time</Label>
                <Input
                  disabled={anytime || later}
                  id="app-visit-end-time"
                  onChange={(event) => setEnd(event.target.value || null)}
                  type="time"
                  value={end ?? ''}
                />
              </div>
            </div>
            <label className="flex w-fit cursor-pointer items-center gap-2">
              <Checkbox
                checked={anytime}
                disabled={later}
                onCheckedChange={(ticked) => {
                  setStart(ticked === true ? null : '09:00');
                  setEnd(ticked === true ? null : '10:00');
                }}
              />
              Anytime
            </label>
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold">Team</h3>
            {/* Jobber's field: the names in a box that opens the list, a cross on each, and one to clear it. */}
            <div className="flex min-h-9 items-center gap-1 rounded-md border px-1.5 py-1">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {onIt ? (
                  <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5">
                    <PersonDisc name={onIt.name} />
                    <span className="truncate">{onIt.name}</span>
                    <button
                      aria-label={`Remove ${onIt.name}`}
                      className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                      onClick={() => setOnIt(null)}
                      type="button"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </span>
                ) : (
                  <span className="text-muted-foreground px-1">Nobody yet</span>
                )}
              </div>
              <TechnicianPicker
                date={date}
                label="Assign team members"
                onPick={(technicianId, name) => setOnIt({ technicianId, name })}
                selected={onIt?.technicianId ?? null}
                trigger="field"
              />
            </div>
            <label className="text-muted-foreground flex w-fit items-start gap-2" title={COMING_NEXT}>
              <Checkbox checked={false} className="mt-0.5" disabled />
              <span>
                Email team when assigned <span className="text-xs italic">({COMING_NEXT})</span>
              </span>
            </label>
            <div className="space-y-1">
              <Label htmlFor="app-visit-reminder">Team reminder</Label>
              <Select
                disabled={reminder.isLoading}
                onValueChange={(value) => setRemind(value === 'none' ? null : Number(value))}
                value={shownRemind === null ? 'none' : String(shownRemind)}
              >
                <SelectTrigger className="w-full" id="app-visit-reminder">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{NO_VISIT_REMINDER_LABEL}</SelectItem>
                  {VISIT_REMINDER_CHOICES.map((choice) => (
                    <SelectItem key={choice.minutesBefore} value={String(choice.minutesBefore)}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {shownRemind !== null ? (
                <p className="text-muted-foreground text-xs">
                  {anytime || later
                    ? 'Give the visit a start time and a technician: an Anytime visit has no hour to remind before.'
                    : onIt
                      ? `${onIt.name} gets a notification on the phone app.`
                      : 'Sent to whoever is on the visit, once somebody is.'}
                </p>
              ) : null}
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold">Checklists</h3>
            <VisitChecklistsEditor checklists={shownChecklists} loading={extras.isLoading} onChange={setChecklists} />
          </section>
        </div>

        <VisitLineItemsEditor drafts={shownDrafts} loading={extras.isLoading} onChange={setDrafts} />
      </div>

      <div className="shrink-0 space-y-3 border-t px-5 py-3">
        <p className="bg-muted rounded-md px-3 py-2 text-xs" role="note">
          Saved in this app. Jobber does not have this visit.
        </p>
        {problem ? (
          <p className="text-destructive text-sm" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <Button disabled={saving} onClick={() => setConfirmDelete(true)} type="button" variant="destructive">
            Delete
          </Button>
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
              {appVisitTitle(row)}. It is cancelled here and leaves the calendar and the technician’s phone. Its record is kept.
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
