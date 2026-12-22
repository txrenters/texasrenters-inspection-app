'use client';

import type { JobberDayRow } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';
import { CheckIcon, ChevronDownIcon, ClockIcon, EllipsisIcon, GripIcon, PlusIcon, XIcon } from 'lucide-react';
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isWorkOrderVisit } from '@/components/work-order-dialog';
import { useAppVisitActions, useVisitOnFile } from '@/lib/app-visit-actions';
import { formatScheduledDate } from '@/lib/format';
import { jobberDayQuery } from '@/lib/queries';

import { PersonDisc } from './person-disc';

/** The title a visit only this app has goes by: its job's, else its property. */
/** What a visit here is called: the title the office gave it, else its job's, else its property. */
export const appVisitTitle = (row: JobberDayRow) => row.here?.title?.trim() || row.job?.title?.trim() || row.property;

/** Said when Find a time is pressed on a visit it is not built for yet: one waiting, with nobody on it. */
export const FIND_A_TIME_NOT_YET = 'Find a time is not in this app yet.';

/**
 * The popup of a visit only this app has, the same as a Jobber visit's (the
 * office, 2026-12-21: "i want all pop up to be the same we cant rely on jobber
 * since we are trying to remove it"): the handle and close, the title,
 * "Visit", Completed, Details, Team with its add and remove, Location, Start,
 * and ··· / Find a time / Edit / Details. It was a smaller one that said how
 * the visit stood against Jobber and little else. Edit and Details open the
 * two windows a Jobber visit's do (`app-visit-windows.tsx`): Details went to
 * the inspection's page (2026-12-21: "it should be like this", of Jobber's
 * Visit details).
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
  onFindTime,
  onDetails,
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
  /** Find a time was pressed: its window is drawn outside the popup too. Without it, the popup says it is not here yet. */
  onFindTime?: () => void;
  /** Details was pressed: Visit details, drawn outside the popup as Edit visit is. */
  onDetails: () => void;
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
            ) : inspectionId ? (
              // No job number to show: the way to the job is still here (the office, 2026-12-22, of the
              // property's name being the only link: "it should be job details right?"). A repair job's
              // page is its job page; an inspection's is the inspection.
              <>
                {' - '}
                <Link className="text-primary underline underline-offset-2" href={`/inspections/${inspectionId}`}>
                  {isWorkOrderVisit(row) ? 'Job details' : 'Inspection details'}
                </Link>
              </>
            ) : null}
          </p>
          {kinds ? <p className="text-muted-foreground mt-0.5">{kinds}</p> : null}
          {row.here?.details ? (
            <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">{row.here.details}</p>
          ) : null}
          <VisitOnFile inspectionId={row.inspectionId} />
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
        <Button className="min-w-0 flex-1 shrink has-[>svg]:px-2" onClick={onFindTime ?? (() => setNotice(true))} size="sm" variant="outline">
          <ClockIcon className="size-4" />
          <span className="truncate">Find a time</span>
        </Button>
        <Button className="px-2.5" onClick={onEdit} size="sm" variant="outline">
          Edit
        </Button>
        <Button className="px-2.5" onClick={onDetails} size="sm">
          Details
        </Button>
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
 * The tenant's contact and the gate, lockbox and key codes, under a visit's
 * Details (the office, 2026-12-21: "the tenant ccontact gate, lock codes put
 * em in details"). Read as the popup or window opens; nothing is drawn while
 * it is read or when nothing is on file.
 */
export function VisitOnFile({ inspectionId }: { inspectionId: string | null }) {
  const onFile = useVisitOnFile(inspectionId).data;
  const tenants = onFile?.tenants ?? [];
  const access = onFile?.access ?? [];
  if (!tenants.length && !access.length) return null;
  return (
    <dl aria-label="On file" className="mt-1.5 space-y-0.5">
      {tenants.map((tenant, index) => (
        <div className="flex gap-1.5" key={`tenant-${index}`}>
          <dt className="text-muted-foreground shrink-0">Tenant:</dt>
          <dd className="min-w-0 wrap-anywhere">{[tenant.name, ...tenant.phones, tenant.email].filter(Boolean).join(' · ')}</dd>
        </div>
      ))}
      {access.map((field) => (
        <div className="flex gap-1.5" key={field.label}>
          <dt className="text-muted-foreground shrink-0">{field.label}:</dt>
          <dd className="min-w-0 wrap-anywhere whitespace-pre-line">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The + beside the team: this app's technicians, as the day's columns name
 * them, with a tick beside whoever is on the visit. Read from the day the
 * Schedule already holds, so opening it asks the server nothing.
 */
export function TechnicianPicker({
  date,
  selected,
  onPick,
  disabled,
  label = 'Add a technician',
  trigger = 'plus',
}: {
  /** Jobber's + beside the names, or the arrow at the end of Edit visit's "Assign team members" field. */
  trigger?: 'plus' | 'field';
  date: string;
  selected: string | null;
  onPick: (technicianId: string, name: string) => void;
  disabled?: boolean;
  /** What the + is called: Jobber's Edit visit names it "Assign team members". */
  label?: string;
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
          aria-label={label}
          className={
            trigger === 'field'
              ? 'text-muted-foreground hover:bg-muted inline-flex size-7 shrink-0 items-center justify-center rounded-md disabled:opacity-50'
              : 'text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border disabled:opacity-50'
          }
          type="button"
        >
          {trigger === 'field' ? <ChevronDownIcon className="size-4" /> : <PlusIcon className="size-4" />}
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
                  if (one.technicianId !== selected) onPick(one.technicianId, one.name);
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
