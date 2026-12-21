'use client';

import { noteFileKind, type JobberDayRow, type JobberNoteFile, type JobberVisitPendingChange } from '@texasrenters/shared';
import {
  CalendarIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisIcon,
  GripIcon,
  MapPinIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { businessTimeOfDay } from '@/lib/clock';
import { JobberNotes } from '@/components/jobs/jobber-notes';
import { formatScheduledDate } from '@/lib/format';
import {
  useJobberVisitChange,
  useJobberVisitChangeAction,
  useJobberVisitEditable,
  useScheduleEdits,
} from '@/lib/jobber-visit-changes';
import { jobberClientHref, jobberJobHref } from '@/lib/jobber-jobs';
import { useJobberVisitDetails } from '@/lib/queries';
import { cn } from '@/lib/utils';

import { VisitOnFile } from './app-visit-popup';
import { EditVisitDialog } from './edit-visit-dialog';
import { PersonDisc } from './person-disc';
import { keptOnScreen } from './popup-placement';
import { TeamPicker } from './team-picker';

/** Jobber's own calendar on a day: where anything not done here yet is done (2026-11-25). */
export const jobberDayUrl = (date: string) => `https://secure.getjobber.com/schedule/day/${date.replaceAll('-', '/')}`;

/** Said when a button that would change Jobber is pressed: the app does not change Jobber yet. */
export const NOT_HERE_YET = 'Not in this app yet. Do it in Jobber for now.';

/**
 * Moving the popup by its handle, as Jobber's is moved (2026-11-25). The
 * offset is the popup's own and starts again each time it opens.
 *
 * Since 2026-12-07 it stays on the screen, as the new-work window does: it
 * could be dragged off it and left there. And it is given to the popup as
 * `left` and `top`, not as a transform: the closing animation sets a transform
 * of its own, and a dragged popup flew back to where it opened while it faded.
 */
export function useDragged() {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const from = useRef<{ x: number; y: number; at: { x: number; y: number }; rect: DOMRect | null } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const popup = event.currentTarget.closest<HTMLElement>('[data-slot="popover-content"]');
    from.current = { x: event.clientX, y: event.clientY, at: offset, rect: popup?.getBoundingClientRect() ?? null };
    const move = (moved: PointerEvent) => {
      const start = from.current;
      if (!start) return;
      const by = { x: moved.clientX - start.x, y: moved.clientY - start.y };
      const kept = start.rect ? keptOnScreen(start.rect, by) : by;
      setOffset({ x: start.at.x + kept.x, y: start.at.y + kept.y });
    };
    const up = () => {
      from.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return { offset, onPointerDown, reset: () => setOffset({ x: 0, y: 0 }) };
}

/**
 * A Jobber visit's popup, laid out as Jobber's (the office, 2026-11-25: "it
 * should be the same size, also the buttons should be the same"): the handle
 * and close, the title, "Visit", Completed, Details, Team with its add and
 * remove, Location, Start, and ··· / Find a time / Edit / Details.
 *
 * Whether its buttons change anything is the server's switch (2026-12-01).
 * Off, Completed, add or remove a person and Edit say "Not in this app yet" and
 * point to Jobber's calendar on the day, as they have since 2026-11-25. In test
 * they work and the change stays in this app; live, it is sent to Jobber as
 * well. Find a time is not here yet in any mode. Details opens the Visit
 * details window, read from Jobber.
 *
 * It is no taller than the screen has room for (2026-12-07): the handle and
 * Close stay at the top, the buttons and anything said about them at the
 * bottom, and what is between scrolls. Details and Edit are asked of whoever
 * drew the popup (`onWindow`), which closes it and opens the window, so the
 * popup is not left open behind it.
 */
export function JobberVisitPopup({
  row,
  date,
  done,
  team,
  time,
  onClose,
  onHandle,
  onWindow,
  more,
}: {
  row: JobberDayRow;
  date: string;
  done: boolean;
  team: (string | null)[];
  time: string | null;
  onClose: () => void;
  onHandle: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Details or Edit was pressed: the window is drawn outside the popup (VisitWindows). */
  onWindow: (which: VisitWindow) => void;
  /** The app's own ways on from this visit -- the inspection, the comparison -- under ···. */
  more?: ReactNode;
}) {
  const jobber = row.jobber;
  const [notice, setNotice] = useState(false);
  const notHere = () => setNotice(true);
  // The visit as the office left it, read only once the windows change anything.
  const mode = useScheduleEdits();
  const visitId = row.jobberVisitId;
  const edits = mode !== 'off' && Boolean(visitId);
  const editable = useJobberVisitEditable(visitId, edits);
  const change = useJobberVisitChange();
  const people = editable.data?.team ?? null;
  const completed = editable.data?.completed ?? done;
  const setTeam = (jobberUserIds: string[]) => {
    if (visitId) change.mutate({ jobberVisitId: visitId, kind: 'TEAM', value: { jobberUserIds } });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex shrink-0 items-center justify-between px-3 pt-2">
        <button
          aria-label="Move"
          className="text-muted-foreground hover:text-heading cursor-grab touch-none rounded p-1 active:cursor-grabbing"
          onPointerDown={onHandle}
          type="button"
        >
          <GripIcon className="size-3.5" />
        </button>
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onClose} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3">
        <div>
          <p className="text-heading leading-snug font-semibold">{jobber?.title ?? row.property}</p>
          <p className="text-muted-foreground text-xs">Visit</p>
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-2">
          <Checkbox
            checked={completed}
            disabled={change.isPending}
            onCheckedChange={(ticked) =>
              edits && visitId
                ? change.mutate({ jobberVisitId: visitId, kind: 'COMPLETE', value: { completed: ticked === true } })
                : notHere()
            }
          />
          Completed
        </label>
        {/* Always there, as on Jobber's: the property, then its job. */}
        {jobber ? (
          <section>
            <h3 className="font-semibold">Details</h3>
            {/* Each goes where Jobber's does (the office, 2026-12-04: "in inspection app it is not clickable it
                should be clickable"): the property to its client's page, the number to the job's page. A day read
                before the ids were carried has nowhere to send them, and they stay words. */}
            <p className="mt-0.5">
              {jobber.clientId ? (
                <Link className="text-primary underline underline-offset-2" href={jobberClientHref(jobber.clientId)}>
                  {row.property}
                </Link>
              ) : row.buildingId ? (
                <Link className="text-primary underline underline-offset-2" href={`/properties/${row.buildingId}`}>
                  {row.property}
                </Link>
              ) : (
                <span>{row.property}</span>
              )}
              {jobber.jobNumber ? (
                <>
                  {' - '}
                  {jobber.jobId ? (
                    <Link className="text-primary underline underline-offset-2" href={jobberJobHref(jobber.jobId)}>
                      Job #{jobber.jobNumber}
                    </Link>
                  ) : (
                    <span>Job #{jobber.jobNumber}</span>
                  )}
                </>
              ) : null}
            </p>
            {/* Cut short as Jobber's is; the whole of it is under Details. */}
            {/* A work order's Details are what the maintenance app said the work is, with the tenant's contact and the
                codes on file (2026-12-21); Jobber's instructions stay the visit's instructions, in Visit details. */}
            {(row.workOrder ? row.here?.details : null) ?? jobber.details ? (
              <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">
                {(row.workOrder ? row.here?.details : null) ?? jobber.details}
              </p>
            ) : null}
            {row.workOrder && row.inspectionId ? <VisitOnFile inspectionId={row.inspectionId} /> : null}
          </section>
        ) : null}
        <section>
          <h3 className="font-semibold">Team</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {edits && people ? (
              <TeamPicker onChange={setTeam} selected={people.map((person) => person.jobberUserId)}>
                <button
                  aria-label="Add a technician"
                  className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border"
                  type="button"
                >
                  <PlusIcon className="size-4" />
                </button>
              </TeamPicker>
            ) : (
              <button
                aria-label="Add a technician"
                className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border disabled:opacity-50"
                // Still reading who is on it: nothing to add to yet.
                disabled={edits}
                onClick={notHere}
                type="button"
              >
                <PlusIcon className="size-4" />
              </button>
            )}
            {edits && people
              ? people.map((person) => (
                  <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5" key={person.jobberUserId}>
                    <PersonDisc name={person.name} />
                    <span className="truncate">{person.name}</span>
                    <button
                      aria-label={`Remove ${person.name}`}
                      className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                      onClick={() =>
                        setTeam(people.filter((other) => other.jobberUserId !== person.jobberUserId).map((other) => other.jobberUserId))
                      }
                      type="button"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </span>
                ))
              : null}
            {edits && people && !people.length ? <span className="text-muted-foreground">Unassigned</span> : null}
            {(edits && people ? [] : team).map((name, index) => (
              <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5" key={name ?? index}>
                <PersonDisc name={name} />
                <span className="truncate">{name ?? 'Unassigned'}</span>
                {name ? (
                  <button
                    aria-label={`Remove ${name}`}
                    className="text-muted-foreground hover:text-heading rounded-full p-0.5 disabled:opacity-50"
                    disabled={edits}
                    onClick={notHere}
                    type="button"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        </section>
        {jobber?.address ? (
          <section>
            <h3 className="font-semibold">Location</h3>
            <p className="mt-0.5">{jobber.address}</p>
          </section>
        ) : null}
        <section>
          <h3 className="font-semibold">Start</h3>
          <p className="mt-0.5">{formatScheduledDate(date)}</p>
          <p>{time ?? 'Anytime'}</p>
        </section>
      </div>
      {notice ? (
        <p className="bg-muted mx-3 mb-2 shrink-0 rounded-md px-3 py-2 text-xs" role="status">
          {NOT_HERE_YET}{' '}
          <a className="text-primary font-medium underline" href={jobberDayUrl(date)} rel="noreferrer" target="_blank">
            Open Jobber’s calendar
          </a>
        </p>
      ) : null}
      {edits && visitId ? <VisitChangeNote change={editable.data?.change ?? row.change ?? null} jobberVisitId={visitId} /> : null}
      {change.isError ? (
        <p className="text-destructive mx-3 mb-2 shrink-0 text-xs" role="alert">
          {change.error instanceof Error ? change.error.message : 'The change could not be saved.'}
        </p>
      ) : null}
      {/* The four in the popup's 300px, with 6px to spare: they needed 323 and Details stood 13px out of it.
          Should a wider font want more, "Find a time" is cut short before anything is pushed out. */}
      <div className="flex shrink-0 items-center gap-1 px-3 pb-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label="More" className="text-primary has-[>svg]:px-1.5" size="sm" variant="ghost">
              <EllipsisIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {more}
            <DropdownMenuItem asChild>
              <a href={jobberDayUrl(date)} rel="noreferrer" target="_blank">
                Open in Jobber
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button className="min-w-0 flex-1 shrink has-[>svg]:px-2" onClick={notHere} size="sm" variant="outline">
          <ClockIcon className="size-4" />
          <span className="truncate">Find a time</span>
        </Button>
        <Button className="px-2.5" onClick={edits ? () => onWindow('edit') : notHere} size="sm" variant="outline">
          Edit
        </Button>
        <Button className="px-2.5" disabled={!row.jobberVisitId} onClick={() => onWindow('details')} size="sm">
          Details
        </Button>
      </div>
    </div>
  );
}

/** A visit's windows, opened from its popup. */
export type VisitWindow = 'details' | 'edit';

/**
 * A visit's two windows, Visit details and Edit visit, drawn outside its popup
 * (2026-12-07). They were inside it, so the popup stayed open behind whichever
 * was opened. Whoever draws the popup draws these beside it and closes the
 * popup as one opens.
 */
export function VisitWindows({
  row,
  date,
  shown,
  onShown,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  date: string;
  shown: VisitWindow | null;
  onShown: (shown: VisitWindow | null) => void;
  /** Where the keyboard goes when a window closes: the popup it was opened from is gone by then. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const mode = useScheduleEdits();
  const visitId = row.jobberVisitId;
  if (!visitId) return null;
  return (
    <>
      <VisitDetailsDialog
        date={date}
        jobberVisitId={visitId}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={(open) => onShown(open ? 'details' : null)}
        open={shown === 'details'}
        row={row}
      />
      {mode !== 'off' ? (
        <EditVisitDialog
          jobberVisitId={visitId}
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenChange={(open) => onShown(open ? 'edit' : null)}
          open={shown === 'edit'}
          row={row}
        />
      ) : null}
    </>
  );
}

/**
 * Jobber's "Visit details" window (2026-11-25): the title and address, the day
 * and Directions, Mark Complete and More Actions, then Info, Client, Notes and
 * Checklists -- read from Jobber when it opens, all of it read-only here.
 *
 * It hangs from the top of the screen rather than sitting in the middle
 * (2026-12-07): each tab is a different height, and a window kept in the
 * middle moved its own tabs up to 134px from under the pointer at every
 * click. Its title and Close stay put while the rest scrolls.
 */
export function VisitDetailsDialog({
  jobberVisitId,
  row,
  date,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  jobberVisitId: string;
  row: JobberDayRow;
  date: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const query = useJobberVisitDetails(jobberVisitId, open);
  const visit = query.data;
  const [notice, setNotice] = useState(false);
  const [editing, setEditing] = useState(false);
  const mode = useScheduleEdits();
  const edits = mode !== 'off';
  const change = useJobberVisitChange();
  // Done as the office left it: Jobber's copy, or the change waiting over it.
  const done = Boolean(visit?.completed) || Boolean(row.jobber?.completed);
  const title = visit?.title ?? row.jobber?.title ?? row.property;
  const address = visit?.addressLines ?? (row.jobber?.address ? [row.jobber.address] : []);
  const time = visit?.startAt ? businessTimeOfDay(visit.startAt) : null;
  const directions = address.length
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address.join(', '))}`
    : null;
  const team = visit?.team ?? (row.jobber?.technician ? row.jobber.technician.split(', ') : []);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="top-[5vh] flex max-h-[90vh] w-[40rem] max-w-[calc(100vw-2rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[40rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Visit details</DialogTitle>
        </div>
        {/* Room for the scrollbar is kept whether or not there is one: a tab tall enough to scroll made the
            window 15px narrower inside, the title above took another line, and the tabs moved 22px after all. */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm [scrollbar-gutter:stable]">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <div>
              <p className="text-heading text-base leading-snug font-semibold">{title}</p>
              <div className="mt-2">
                {address.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <p className="flex items-center gap-2 font-semibold">
                <CalendarIcon className="size-4" />
                {formatScheduledDate(visit?.date ?? date)} {time ?? 'Anytime'}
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
            <Button
              disabled={done || change.isPending}
              onClick={() =>
                edits ? change.mutate({ jobberVisitId, kind: 'COMPLETE', value: { completed: true } }) : setNotice(true)
              }
            >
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
                {edits ? <DropdownMenuItem onSelect={() => setEditing(true)}>Edit</DropdownMenuItem> : null}
                {visit?.job?.id ? (
                  <DropdownMenuItem asChild>
                    <Link href={jobberJobHref(visit.job.id)}>Open the job</Link>
                  </DropdownMenuItem>
                ) : null}
                {visit?.job?.url ? (
                  <DropdownMenuItem asChild>
                    <a href={visit.job.url} rel="noreferrer" target="_blank">
                      Open the job in Jobber
                    </a>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem asChild>
                  <a href={jobberDayUrl(visit?.date ?? date)} rel="noreferrer" target="_blank">
                    Open Jobber’s calendar
                  </a>
                </DropdownMenuItem>
                {row.inspectionId ? (
                  <DropdownMenuItem asChild>
                    <Link href={`/inspections/${row.inspectionId}`}>Open inspection</Link>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {notice ? (
            <p className="bg-muted rounded-md px-3 py-2 text-xs" role="status">
              {NOT_HERE_YET}{' '}
              <a className="text-primary font-medium underline" href={jobberDayUrl(visit?.date ?? date)} rel="noreferrer" target="_blank">
                Open Jobber’s calendar
              </a>
            </p>
          ) : null}
          {edits ? <VisitChangeNote change={row.change ?? null} flush jobberVisitId={jobberVisitId} /> : null}
          {change.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {change.error instanceof Error ? change.error.message : 'The change could not be saved.'}
            </p>
          ) : null}
          {query.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {query.error instanceof Error ? query.error.message : 'Jobber’s details could not be read.'}
            </p>
          ) : null}
          <Tabs defaultValue="info">
            <TabsList>
              <TabsTrigger value="info">Info</TabsTrigger>
              <TabsTrigger value="client">Client</TabsTrigger>
              <TabsTrigger value="notes">
                Notes <Count value={visit?.notesTotal} />
              </TabsTrigger>
              <TabsTrigger value="checklists">
                Checklists <Count value={visit?.checklistsToDo} />
              </TabsTrigger>
            </TabsList>
            <TabsContent className="space-y-4 pt-3" value="info">
              <section>
                <h3 className="font-semibold">Instructions</h3>
                {query.isPending ? (
                  <Skeleton className="mt-2 h-24 w-full" />
                ) : (
                  <p className="mt-1 max-h-56 overflow-y-auto pr-2 whitespace-pre-line">
                    {visit?.instructions ?? row.jobber?.details ?? 'No instructions'}
                  </p>
                )}
              </section>
              <div className="grid gap-4 border-t pt-3 sm:grid-cols-3">
                <section>
                  <h3 className="font-semibold">Job</h3>
                  {visit?.job ?? row.jobber?.jobNumber ? (
                    <div className="mt-1">
                      {visit?.job?.id ? (
                        // The job's own page here (2026-12-02), laid out as Jobber's.
                        <Link className="text-primary flex items-center justify-between underline underline-offset-2" href={jobberJobHref(visit.job.id)}>
                          Job # {visit.job.number}
                          <ChevronRightIcon className="size-4" />
                        </Link>
                      ) : visit?.job?.url ? (
                        <a className="text-primary flex items-center justify-between underline underline-offset-2" href={visit.job.url} rel="noreferrer" target="_blank">
                          Job # {visit.job.number}
                          <ChevronRightIcon className="size-4" />
                        </a>
                      ) : (
                        <p>Job # {visit?.job?.number ?? row.jobber?.jobNumber}</p>
                      )}
                      <p className="text-muted-foreground mt-0.5">{title}</p>
                    </div>
                  ) : (
                    <p className="text-muted-foreground mt-1">No job</p>
                  )}
                </section>
                <section>
                  <h3 className="font-semibold">Team</h3>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {team.length ? (
                      team.map((name) => (
                        <span className="bg-muted rounded-full px-2 py-0.5 text-xs font-medium" key={name}>
                          {name}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted-foreground">Nobody yet</span>
                    )}
                  </div>
                </section>
                <section>
                  <h3 className="font-semibold">Reminders</h3>
                  <p className="text-muted-foreground mt-1 italic">Set in Jobber</p>
                </section>
              </div>
              <section className="border-t pt-3">
                {visit?.lineItems?.length ? (
                  <ul className="space-y-1">
                    {visit.lineItems.map((item, index) => (
                      <li className="flex justify-between gap-3" key={`${item.name}-${index}`}>
                        <span>
                          {item.name}
                          {item.quantity !== null ? <span className="text-muted-foreground"> × {item.quantity}</span> : null}
                        </span>
                        {item.totalPrice !== null ? <span>${item.totalPrice.toFixed(2)}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted-foreground italic">
                    {visit && visit.lineItems === null ? 'Line items could not be read from Jobber' : 'No line items'}
                  </p>
                )}
              </section>
            </TabsContent>
            <TabsContent className="space-y-2 pt-3" value="client">
              {visit?.client ? (
                <>
                  <p className="text-heading font-semibold">{visit.client.name}</p>
                  {visit.client.phones.map((phone) => (
                    <p key={phone}>
                      <a className="underline" href={`tel:${phone}`}>
                        {phone}
                      </a>
                    </p>
                  ))}
                  {visit.client.emails.map((email) => (
                    <p key={email}>
                      <a className="underline" href={`mailto:${email}`}>
                        {email}
                      </a>
                    </p>
                  ))}
                  {visit.client.url ? (
                    <a className="text-primary underline" href={visit.client.url} rel="noreferrer" target="_blank">
                      Open the client in Jobber
                    </a>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">{query.isPending ? 'Reading Jobber…' : 'No client'}</p>
              )}
            </TabsContent>
            <TabsContent className="space-y-3 pt-3" value="notes">
              {/* As Jobber's own Notes tab (2026-12-18, the two windows side by side: "make jobber and the
                  inspection app the same as possible"): newest first, who wrote each and when in Texas time,
                  and each note's own pictures in a row. Read only here: a note is written and changed in Jobber. */}
              {visit ? (
                <JobberNotes
                  cards
                  empty="No notes"
                  filesUnread={visit.noteFiles === null}
                  inJobber={(words) =>
                    visit.job?.url ? (
                      <a className="text-primary underline" href={visit.job.url} rel="noreferrer" target="_blank">
                        {words}
                      </a>
                    ) : null
                  }
                  most={8}
                  notes={visit.notes}
                  // A note of pictures alone is one of Jobber's count, and is shown: it is not one still to see.
                  total={visit.notesTotal - visit.notes.filter((note) => !note.message).length}
                />
              ) : (
                <p className="text-muted-foreground">{query.isPending ? 'Reading Jobber…' : 'No notes'}</p>
              )}
            </TabsContent>
            <TabsContent className="pt-3" value="checklists">
              <p className="text-muted-foreground">
                {visit?.checklistsToDo
                  ? `${visit.checklistsToDo} ${visit.checklistsToDo === 1 ? 'checklist' : 'checklists'} to fill in, in Jobber`
                  : query.isPending
                    ? 'Reading Jobber…'
                    : 'No checklists to fill in'}
              </p>
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
      {edits ? <EditVisitDialog jobberVisitId={jobberVisitId} onOpenChange={setEditing} open={editing} row={row} /> : null}
    </Dialog>
  );
}

/**
 * Where the office's changes to a visit stand (2026-12-01). A test change says
 * it is only here; a live one says it is on its way, or why Jobber refused it
 * with Retry. "Use Jobber's" takes the change back and shows Jobber's copy.
 */
export function VisitChangeNote({
  change,
  jobberVisitId,
  flush,
}: {
  change: JobberVisitPendingChange | null;
  jobberVisitId: string;
  /** Inside a window's own padding, where the popup's side margin is not wanted. */
  flush?: boolean;
}) {
  const action = useJobberVisitChangeAction();
  if (!change) return null;
  const refused = change.status === 'FAILED' || change.status === 'ABANDONED';
  const words =
    change.mode === 'test'
      ? change.deleted
        ? 'Test change: deleted here only. Jobber still has it.'
        : 'Test change: saved in this app only, not sent to Jobber.'
      : refused
        ? `Jobber has not taken the change: ${change.error ?? 'it could not be sent'}.`
        : 'Sending to Jobber…';
  return (
    <p className={cn('bg-muted mb-2 shrink-0 rounded-md px-3 py-2 text-xs', !flush && 'mx-3', refused && 'text-destructive')} role="status">
      {words}{' '}
      {change.mode === 'live' && refused ? (
        <button
          className="text-primary font-medium underline"
          disabled={action.isPending}
          onClick={() => action.mutate({ jobberVisitId, kinds: change.kinds, action: 'retry' })}
          type="button"
        >
          Retry
        </button>
      ) : null}{' '}
      <button
        className="text-primary font-medium underline"
        disabled={action.isPending}
        onClick={() => action.mutate({ jobberVisitId, kinds: change.kinds, action: 'withdraw' })}
        type="button"
      >
        Use Jobber’s
      </button>
    </p>
  );
}

/**
 * The pictures and videos on the job's notes, as Jobber's Notes tab shows them
 * (the office, 2026-12-03: "in jobber there is attachment, its either pictures
 * or video, can we also include it here"). A picture opens full size in a new
 * tab, a video plays here, anything else is a link. They are Jobber's own
 * links, loaded by the browser from Jobber: nothing is copied or kept here.
 */
export function NoteFiles({ files, total }: { files: JobberNoteFile[] | null | undefined; total: number }) {
  // A copy read before the files were asked for says nothing about them.
  if (files === undefined) return null;
  if (files === null)
    return <p className="text-muted-foreground text-xs italic">The attachments could not be read from Jobber</p>;
  if (!files.length) return null;
  return (
    <section aria-label="Attachments">
      <h3 className="font-semibold">Attachments</h3>
      <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {files.map((file, index) => {
          const kind = noteFileKind(file);
          const name = file.name ?? (kind === 'image' ? 'Picture' : kind === 'video' ? 'Video' : 'File');
          return (
            <li className="min-w-0" key={`${file.url}-${index}`}>
              {kind === 'image' ? (
                <a href={file.url} rel="noreferrer" target="_blank" title={name}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img alt={name} className="bg-muted aspect-square w-full rounded-md border object-cover" loading="lazy" src={file.url} />
                </a>
              ) : kind === 'video' ? (
                // Nothing is fetched until it is played.
                <video aria-label={name} className="bg-muted aspect-square w-full rounded-md border" controls preload="none" src={file.url} />
              ) : (
                <a
                  className="text-primary bg-muted flex aspect-square w-full items-center justify-center rounded-md border p-2 text-center text-xs break-all underline"
                  href={file.url}
                  rel="noreferrer"
                  target="_blank"
                >
                  {name}
                </a>
              )}
              <p className="text-muted-foreground mt-0.5 truncate text-xs">{name}</p>
            </li>
          );
        })}
      </ul>
      {total > files.length ? <p className="text-muted-foreground mt-2 text-xs">{total - files.length} more in Jobber</p> : null}
    </section>
  );
}

function Count({ value }: { value: number | null | undefined }) {
  if (!value) return null;
  return <span className={cn('bg-muted ml-1 rounded-full px-1.5 text-[11px] font-semibold')}>{value}</span>;
}
