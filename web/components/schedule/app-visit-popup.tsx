'use client';

import type { JobberDayRow } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ClockIcon, EllipsisIcon, GripIcon, PlusIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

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
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { useAppVisitActions } from '@/lib/app-visit-actions';
import { formatScheduledDate } from '@/lib/format';
import { jobberDayQuery } from '@/lib/queries';

import { PersonDisc } from './person-disc';

/** The title a visit only this app has goes by: its job's, else its property. */
export const appVisitTitle = (row: JobberDayRow) => row.job?.title?.trim() || row.property;

/** Where Details goes: the job's page, which is laid out as Jobber's, else the inspection's. */
export const appVisitHref = (row: JobberDayRow) =>
  row.job ? `/jobs/${row.job.id}` : row.inspectionId ? `/inspections/${row.inspectionId}` : null;

/** Said when Find a time is pressed: it is not built for any visit yet. */
export const FIND_A_TIME_NOT_YET = 'Find a time is not in this app yet.';

/**
 * The popup of a visit only this app has, the same as a Jobber visit's (the
 * office, 2026-12-21: "i want all pop up to be the same we cant rely on jobber
 * since we are trying to remove it"): the handle and close, the title,
 * "Visit", Completed, Details, Team with its add and remove, Location, Start,
 * and ··· / Find a time / Edit / Details. It was a smaller one that said how
 * the visit stood against Jobber and little else.
 *
 * Everything in it is this app's own and is saved here: who is on it, its day
 * and notes, and whether it is completed. One person is on a visit here, where
 * Jobber allows several, so adding somebody replaces whoever is on it.
 * Completed closes the visit by hand, without the review, and asks first.
 */
export function AppVisitPopup({
  row,
  date,
  done,
  person,
  time,
  onClose,
  onHandle,
  onEdit,
  more,
  note,
  kinds,
}: {
  row: JobberDayRow;
  date: string;
  done: boolean;
  /** Who is on it, by name; null for nobody. */
  person: string | null;
  time: string | null;
  onClose: () => void;
  onHandle: (event: ReactPointerEvent<HTMLElement>) => void;
  /** Edit was pressed: the window is drawn outside the popup, which closes. */
  onEdit: () => void;
  /** The app's other ways on from this visit, under ···. */
  more?: ReactNode;
  /** The kinds of work in it, in words: "HVAC, Occupied". Jobber's title says the kind; a visit here says it under Details. */
  kinds?: string | null;
  /** Said at the foot, above the buttons: how the visit stands against Jobber while Jobber is in use. */
  note?: ReactNode;
}) {
  const inspectionId = row.inspectionId ?? '';
  const actions = useAppVisitActions();
  const [notice, setNotice] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const href = appVisitHref(row);
  const failed = actions.team.error ?? actions.completed.error;
  const busy = actions.team.isPending || actions.completed.isPending;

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
          <p className="text-heading leading-snug font-semibold">{appVisitTitle(row)}</p>
          <p className="text-muted-foreground text-xs">Visit</p>
        </div>
        <label className="flex w-fit cursor-pointer items-center gap-2">
          <Checkbox
            checked={done}
            disabled={busy}
            onCheckedChange={(ticked) =>
              ticked === true ? setConfirming(true) : actions.completed.mutate({ inspectionId, completed: false })
            }
          />
          Completed
        </label>
        <section>
          <h3 className="font-semibold">Details</h3>
          <p className="mt-0.5">
            {row.buildingId ? (
              <Link className="text-primary underline underline-offset-2" href={`/properties/${row.buildingId}`}>
                {row.property}
              </Link>
            ) : (
              <span>{row.property}</span>
            )}
            {row.job ? (
              <>
                {' - '}
                <Link className="text-primary underline underline-offset-2" href={`/jobs/${row.job.id}`}>
                  Job #{row.job.number}
                </Link>
              </>
            ) : null}
          </p>
          {kinds ? <p className="text-muted-foreground mt-0.5">{kinds}</p> : null}
          {row.here?.details ? (
            <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">{row.here.details}</p>
          ) : null}
        </section>
        <section>
          <h3 className="font-semibold">Team</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <TechnicianPicker
              date={date}
              disabled={busy}
              onPick={(technicianId) => actions.team.mutate({ inspectionId, technicianId, assigned: Boolean(row.technicianId) })}
              selected={row.technicianId}
            />
            <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5">
              <PersonDisc name={person} />
              <span className="truncate">{person ?? 'Unassigned'}</span>
              {person && row.technicianId ? (
                <button
                  aria-label={`Remove ${person}`}
                  className="text-muted-foreground hover:text-heading rounded-full p-0.5 disabled:opacity-50"
                  disabled={busy}
                  onClick={() => actions.team.mutate({ inspectionId, technicianId: null, assigned: true })}
                  type="button"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
            </span>
          </div>
        </section>
        {row.here?.address ? (
          <section>
            <h3 className="font-semibold">Location</h3>
            <p className="mt-0.5">{row.here.address}</p>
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
          {FIND_A_TIME_NOT_YET}
        </p>
      ) : null}
      {note}
      {failed ? (
        <p className="text-destructive mx-3 mb-2 shrink-0 text-xs" role="alert">
          {failed instanceof Error ? failed.message : 'The change could not be saved.'}
        </p>
      ) : null}
      <div className="flex shrink-0 items-center gap-1 px-3 pb-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label="More" className="text-primary has-[>svg]:px-1.5" size="sm" variant="ghost">
              <EllipsisIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">{more}</DropdownMenuContent>
        </DropdownMenu>
        <Button className="min-w-0 flex-1 shrink has-[>svg]:px-2" onClick={() => setNotice(true)} size="sm" variant="outline">
          <ClockIcon className="size-4" />
          <span className="truncate">Find a time</span>
        </Button>
        <Button className="px-2.5" onClick={onEdit} size="sm" variant="outline">
          Edit
        </Button>
        {href ? (
          <Button asChild className="px-2.5" size="sm">
            <Link href={href}>Details</Link>
          </Button>
        ) : (
          <Button className="px-2.5" disabled size="sm">
            Details
          </Button>
        )}
      </div>
      <AlertDialog onOpenChange={setConfirming} open={confirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark this visit completed?</AlertDialogTitle>
            <AlertDialogDescription>
              It is closed by hand, without the review. The technician no longer sees it as work to do. Untick Completed to open it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => actions.completed.mutate({ inspectionId, completed: true })}>
              Mark completed
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The + beside the team: this app's technicians, as the day's columns name
 * them, with a tick beside whoever is on the visit. Read from the day the
 * Schedule already holds, so opening it asks the server nothing.
 */
function TechnicianPicker({
  date,
  selected,
  onPick,
  disabled,
}: {
  date: string;
  selected: string | null;
  onPick: (technicianId: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const day = useQuery({ ...jobberDayQuery(date), enabled: open });
  const words = search.trim().toLowerCase();
  const people = (day.data?.team ?? []).filter((one) => !words || one.name.toLowerCase().includes(words));

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
      open={open}
    >
      <PopoverTrigger asChild disabled={disabled}>
        <button
          aria-label="Add a technician"
          className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border disabled:opacity-50"
          type="button"
        >
          <PlusIcon className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Team" className="w-64 p-0">
        <div className="border-b p-2">
          <Input aria-label="Search people" autoFocus onChange={(event) => setSearch(event.target.value)} placeholder="Search" value={search} />
        </div>
        <ul aria-label="People" className="max-h-56 overflow-y-auto py-1" role="listbox">
          {day.isPending ? <li className="text-muted-foreground px-3 py-2 text-sm">Reading the team…</li> : null}
          {day.isSuccess && !people.length ? (
            <li className="text-muted-foreground px-3 py-2 text-sm">{words ? 'Nobody by that name' : 'Nobody yet'}</li>
          ) : null}
          {people.map((one) => (
            <li aria-selected={one.technicianId === selected} key={one.technicianId} role="option">
              <button
                className="hover:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm"
                onClick={() => {
                  setOpen(false);
                  if (one.technicianId !== selected) onPick(one.technicianId);
                }}
                type="button"
              >
                <PersonDisc name={one.name} />
                <span className="min-w-0 flex-1 truncate">{one.name}</span>
                {one.technicianId === selected ? <CheckIcon className="text-primary size-4" /> : null}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Edit visit" for a visit only this app has: its day and the office's notes,
 * saved here. The clock times, the title and a second person are Jobber's
 * fields that this app does not keep for its own visits yet.
 */
export function AppVisitEditDialog({
  row,
  date,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  date: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="flex max-h-[90vh] w-[32rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0" onCloseAutoFocus={onCloseAutoFocus}>
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Edit visit</DialogTitle>
        </div>
        {/* Mounted as it opens, so it starts from the visit and not from what was typed last. */}
        {open ? <AppVisitEditForm date={date} onDone={() => onOpenChange(false)} row={row} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AppVisitEditForm({ row, date, onDone }: { row: JobberDayRow; date: string; onDone: () => void }) {
  const { edit } = useAppVisitActions();
  const before = row.here?.details ?? '';
  const [day, setDay] = useState(date);
  const [notes, setNotes] = useState(before);
  const changes = {
    ...(day && day !== date ? { scheduledAt: day } : {}),
    ...(notes.trim() !== before.trim() ? { internalNotes: notes.trim() } : {}),
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!row.inspectionId || !Object.keys(changes).length) return onDone();
        edit.mutate({ inspectionId: row.inspectionId, ...changes }, { onSuccess: onDone });
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <div>
          <p className="text-heading font-semibold">{appVisitTitle(row)}</p>
          {row.here?.address ? <p className="text-muted-foreground">{row.here.address}</p> : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor="app-visit-day">Day</Label>
          <Input id="app-visit-day" onChange={(event) => setDay(event.target.value)} required type="date" value={day} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="app-visit-notes">Instructions</Label>
          <Textarea
            className="max-h-48 min-h-24"
            id="app-visit-notes"
            maxLength={2000}
            onChange={(event) => setNotes(event.target.value)}
            value={notes}
          />
        </div>
        {edit.isError ? (
          <p className="text-destructive" role="alert">
            {edit.error instanceof Error ? edit.error.message : 'The change could not be saved.'}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
        <Button onClick={onDone} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={edit.isPending} type="submit">
          {edit.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}
