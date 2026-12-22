'use client';

import type { JobberDayRow } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppVisitActions } from '@/lib/app-visit-actions';
import { shiftDay } from '@/lib/clock';
import { availability, clockLabel, clockValue, DURATIONS, minuteOfValue, texasMinute, type Stretch } from '@/lib/find-a-time';
import { formatScheduledDate } from '@/lib/format';
import { jobberDayQuery } from '@/lib/queries';
import { weekdayOf } from '@/lib/schedule-calendar';
import { cn } from '@/lib/utils';

import { useSaveVisitScheduleLater, useVisitScheduleLater } from '@/lib/visit-schedule-later';

import { appVisitTitle } from './app-visit-popup';
import { PersonDisc } from './person-disc';

/**
 * Jobber's "Find a time", for a visit only this app has (the office,
 * 2026-12-22: "we are putting jobber experience to inspection app"; it had
 * said "Find a time is not in this app yet"). A day, a length, and each
 * technician with the hours they are free that day; a pick is a person and a
 * start, and Book puts the visit there.
 *
 * What it reads is the day the calendar already holds -- one request for a day
 * not yet on screen, of this app's own copy. What it saves is what Edit visit
 * saves, through the same requests: the day and hours, then who is on it.
 * Nothing is sent to Jobber and no map is asked, so no drive time is counted.
 */

const lengthLabel = (minutes: number) => (minutes < 60 ? `${minutes} minutes` : minutes === 60 ? '1 hour' : `${minutes / 60} hours`);

interface Pick {
  technicianId: string;
  name: string;
  /** The free stretch picked from, so the start typed can be held inside it. */
  within: Stretch;
  start: string;
}

export function FindATimeDialog({
  row,
  date,
  startOn,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  row: JobberDayRow;
  /** The day the visit is on now. */
  date: string;
  /** The day the window opens on, when not the visit's own: today, for one waiting since a day gone by. */
  startOn?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="top-[5vh] flex max-h-[90vh] w-[40rem] max-w-[calc(100vw-2rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[40rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className="shrink-0 border-b px-5 py-4">
          <DialogTitle className="text-heading text-xl">Find a time</DialogTitle>
          <p className="text-muted-foreground mt-0.5 text-sm">{appVisitTitle(row)}</p>
        </div>
        {/* Mounted as it opens, so it starts from the visit and not from what was picked last. */}
        {open ? <FindATime date={date} onDone={() => onOpenChange(false)} row={row} startOn={startOn ?? date} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FindATime({ row, date, startOn, onDone }: { row: JobberDayRow; date: string; startOn: string; onDone: () => void }) {
  const { edit, team } = useAppVisitActions();
  const inspectionId = row.inspectionId ?? '';
  // The length it has now, when it has hours; an hour otherwise.
  const has =
    row.here?.startAt && row.here.endAt ? texasMinute(row.here.endAt) - texasMinute(row.here.startAt) : null;
  const [minutes, setMinutes] = useState<number>(has && (DURATIONS as readonly number[]).includes(has) ? has : 60);
  const [day, setDay] = useState(startOn);
  const [picked, setPicked] = useState<Pick | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const read = useQuery({ ...jobberDayQuery(day), refetchInterval: false as const });
  // On its own day its own hours do not stand in its way.
  const people = availability(read.data, minutes, day === date ? row.key : null);

  const go = (next: string) => {
    setDay(next);
    setPicked(null);
    setProblem(null);
  };

  // Whether this visit was scheduled later (2026-12-22): only this app's own can be, so only those are asked about.
  const setAside = useVisitScheduleLater(inspectionId, !row.jobberVisitId && !row.jobber);
  const saveLater = useSaveVisitScheduleLater();

  const book = async () => {
    if (!picked) return;
    const start = minuteOfValue(picked.start);
    if (start === null) return setProblem('Give a start time.');
    if (start < picked.within.from || start + minutes > picked.within.to)
      return setProblem(
        `${picked.name} is free from ${clockLabel(picked.within.from)} to ${clockLabel(picked.within.to)}: a visit of ${lengthLabel(minutes)} has to start by ${clockLabel(picked.within.to - minutes)}.`,
      );
    setProblem(null);
    setSaving(true);
    try {
      // The day and hours first, then who: each its own change, as Edit visit makes them.
      await edit.mutateAsync({
        inspectionId,
        ...(day !== date ? { scheduledAt: day } : {}),
        startTime: clockValue(start),
        endTime: clockValue(start + minutes),
      });
      if (picked.technicianId !== row.technicianId)
        await team.mutateAsync({ inspectionId, technicianId: picked.technicianId, assigned: Boolean(row.technicianId) });
      // One that was scheduled later is booked now, even into the hours it already had.
      if (setAside.later) await saveLater.mutateAsync({ inspectionId, later: false });
      onDone();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The visit could not be booked.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b px-5 py-3">
        <div className="space-y-1">
          <Label htmlFor="find-a-time-day">Day</Label>
          <div className="flex items-center gap-1">
            <Button aria-label="The day before" onClick={() => go(shiftDay(day, -1))} size="icon" type="button" variant="outline">
              <ChevronLeftIcon className="size-4" />
            </Button>
            <DatePicker format="short" id="find-a-time-day" onChange={(next) => next && go(next)} value={day} />
            <Button aria-label="The day after" onClick={() => go(shiftDay(day, 1))} size="icon" type="button" variant="outline">
              <ChevronRightIcon className="size-4" />
            </Button>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="find-a-time-length">Length</Label>
          <Select
            onValueChange={(value) => {
              setMinutes(Number(value));
              setPicked(null);
            }}
            value={String(minutes)}
          >
            <SelectTrigger className="w-36" id="find-a-time-length">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DURATIONS.map((length) => (
                <SelectItem key={length} value={String(length)}>
                  {lengthLabel(length)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-muted-foreground ml-auto text-xs">
          {weekdayOf(day)}, {formatScheduledDate(day)} · 8 AM to 5 PM
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
        {read.isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton className="h-12 rounded-md" key={index} />
            ))}
          </div>
        ) : read.isError ? (
          <p className="text-destructive" role="alert">
            {read.error instanceof Error ? read.error.message : 'That day could not be read.'}
          </p>
        ) : people.length ? (
          <ul aria-label="Who is free" className="divide-y">
            {people.map((person) => (
              <li className="flex items-start gap-3 py-2.5" key={person.technicianId}>
                <PersonDisc name={person.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-heading font-semibold">
                    {person.name}
                    {person.technicianId === row.technicianId ? <span className="text-muted-foreground font-normal"> · on it now</span> : null}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {person.timed + person.anytime === 0
                      ? 'Nothing else that day'
                      : `${person.timed} with a time, ${person.anytime} Anytime`}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {person.free.length ? (
                      person.free.map((stretch) => {
                        const on = picked?.technicianId === person.technicianId && picked.within.from === stretch.from;
                        return (
                          <button
                            aria-pressed={on}
                            className={cn(
                              'rounded-full border px-2.5 py-1 text-xs tabular-nums',
                              on ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted',
                            )}
                            key={stretch.from}
                            onClick={() => {
                              setPicked({ technicianId: person.technicianId, name: person.name, within: stretch, start: clockValue(stretch.from) });
                              setProblem(null);
                            }}
                            type="button"
                          >
                            {clockLabel(stretch.from)} – {clockLabel(stretch.to)}
                          </button>
                        );
                      })
                    ) : (
                      <span className="text-muted-foreground text-xs italic">No {lengthLabel(minutes)} free that day</span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground py-6 text-center">Nobody is on the Schedule that day.</p>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t px-5 py-3">
        {problem ? (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          {picked ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="find-a-time-start">Start</Label>
                <Input
                  className="w-32"
                  id="find-a-time-start"
                  onChange={(event) => setPicked({ ...picked, start: event.target.value })}
                  step={900}
                  type="time"
                  value={picked.start}
                />
              </div>
              <p className="pb-2" role="status">
                {picked.name}, {formatScheduledDate(day)}, for {lengthLabel(minutes)}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground pb-2">Pick a free stretch to book the visit in it.</p>
          )}
          <Button className="ml-auto" disabled={saving} onClick={onDone} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={!picked || saving || !inspectionId} onClick={() => void book()} type="button">
            {saving ? 'Booking…' : 'Book'}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">Saved in this app. Free hours are by the clock: drive time is not counted, and Anytime visits take no hour.</p>
      </div>
    </div>
  );
}
