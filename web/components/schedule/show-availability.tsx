'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { availability, clockLabel, clockValue } from '@/lib/find-a-time';
import { jobberDayQuery } from '@/lib/queries';
import { cn } from '@/lib/utils';

/**
 * "Show availability" in the Schedule's New work window (the office,
 * 2026-12-22: "we are putting jobber experience to inspection app"; it was
 * drawn as "Coming next"). Opened, it lists when people are free on the day
 * chosen, for the length the form has: the people on the form when it names
 * any, everybody on the Schedule that day when it names nobody. A stretch
 * pressed puts its start in the form's time, and its person on the form.
 *
 * The same reckoning as Find a time (`find-a-time.ts`), from the day the
 * calendar already holds: read only once this is opened, of this app's own
 * copy. Nothing asks Jobber or a map, so drive time is not counted.
 */
export function ShowAvailability({
  day,
  people,
  minutes,
  onPick,
}: {
  day: string;
  /** Who the form is for; empty for nobody yet. */
  people: readonly { id: string; name: string }[];
  /** How long the work is: an hour for Anytime. */
  minutes: number;
  /** A free stretch was pressed: its start, "09:30", and whose it is. */
  onPick: (start: string, person: { id: string; name: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const read = useQuery({ ...jobberDayQuery(day), enabled: open && Boolean(day), refetchInterval: false as const });
  const everyone = availability(read.data, minutes, null);
  const shown = people.length ? everyone.filter((person) => people.some((one) => one.id === person.technicianId)) : everyone;

  return (
    <div className="space-y-1.5 text-xs">
      <button aria-expanded={open} className="text-primary font-medium underline underline-offset-2" onClick={() => setOpen((before) => !before)} type="button">
        {open ? 'Hide availability' : 'Show availability'}
      </button>
      {!open ? null : read.isLoading ? (
        <p className="text-muted-foreground" role="status">
          Reading that day…
        </p>
      ) : read.isError ? (
        <p className="text-destructive" role="alert">
          That day could not be read.
        </p>
      ) : shown.length ? (
        <ul aria-label="Availability" className="max-h-44 space-y-1.5 overflow-y-auto">
          {shown.map((person) => (
            <li key={person.technicianId}>
              <p className="font-medium">
                {person.name}
                <span className="text-muted-foreground font-normal">
                  {' '}
                  · {person.timed} with a time, {person.anytime} Anytime
                </span>
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {person.free.length ? (
                  person.free.map((stretch) => (
                    <button
                      className={cn('hover:bg-muted rounded-full border px-2 py-0.5 tabular-nums')}
                      key={stretch.from}
                      onClick={() => onPick(clockValue(stretch.from), { id: person.technicianId, name: person.name })}
                      type="button"
                    >
                      {clockLabel(stretch.from)} – {clockLabel(stretch.to)}
                    </button>
                  ))
                ) : (
                  <span className="text-muted-foreground italic">Not free that long, 8 AM to 5 PM</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{people.length ? 'Not on the Schedule that day yet: free all day.' : 'Nobody is on the Schedule that day.'}</p>
      )}
    </div>
  );
}

/** The form's length in minutes: an hour for Anytime, or for a length that is not a number. */
export function minutesOfForm(startTime: string | null, hours: string): number {
  const typed = Number(hours);
  return startTime !== null && Number.isFinite(typed) && typed > 0 ? Math.round(typed * 60) : 60;
}
