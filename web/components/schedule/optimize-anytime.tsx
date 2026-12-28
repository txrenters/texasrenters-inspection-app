'use client';

import { MOST_ROUTE_ORDERS, type JobberDayComparison, type RouteOrderRequest } from '@texasrenters/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckIcon, ListOrderedIcon, PlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { matchesWords } from '@/components/searchable-select';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Checkbox } from '@/components/ui/checkbox';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { fromDateValue, toDateValue } from '@/lib/date-range';
import { jobberDayQuery } from '@/lib/queries';
import { anytimeEnds, routeOrdersWords, useRouteOrder } from '@/lib/route-order';

import { PersonDisc } from './person-disc';

const DAY_CHIP = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
/** "Mon, 28 December", as Jobber's window writes a day picked. */
export function dayChip(date: string): string {
  // Put together from its parts: what a browser writes between them differs from one to the next.
  const part = Object.fromEntries(DAY_CHIP.formatToParts(new Date(`${date}T12:00:00.000Z`)).map((each) => [each.type, each.value]));
  return `${part.weekday}, ${part.day} ${part.month}`;
}

function Chip({ children, label, onRemove }: { children: React.ReactNode; label: string; onRemove: () => void }) {
  return (
    <span className="bg-muted text-foreground inline-flex min-h-8 items-center gap-1.5 rounded-full py-1 pr-1 pl-3 text-sm font-semibold">
      {children}
      <button
        aria-label={`Remove ${label}`}
        className="hover:bg-background/60 inline-flex size-6 items-center justify-center rounded-full"
        onClick={onRemove}
        type="button"
      >
        <XIcon className="size-3.5" />
      </button>
    </span>
  );
}

/**
 * Jobber's "Optimize anytime appointments" on the Day view (the office,
 * 2026-12-28, with Jobber's own window: "then it auto optimize for the
 * route"): the button beside the Anytime row, and its window -- the days, the
 * team members, "Keep first appointment(s) as start of route(s)", "Keep last
 * appointment(s) as end of route(s)", Cancel and Optimize -- each where Jobber
 * has it.
 *
 * One request to this app for all of it. The order is by straight line between
 * the places this app holds, worked out on its own server: no map provider is
 * asked, and nothing is sent to Jobber. A visit with a clock time is not
 * moved. With an end kept, the day is read (this app's own stored day; the one
 * shown is already here) to know which visit is first or last on it.
 */
export function OptimizeAnytime({
  date,
  day,
  people,
}: {
  /** The day the Schedule is showing: the window opens with it picked. */
  date: string;
  day: JobberDayComparison | undefined;
  /** Who can be picked: the people on the Schedule, by name. */
  people: readonly { id: string; name: string }[];
}) {
  const client = useQueryClient();
  const { optimizeMany } = useRouteOrder();
  const [open, setOpen] = useState(false);
  const [dates, setDates] = useState<string[]>([date]);
  const [members, setMembers] = useState<string[]>([]);
  const [keepFirst, setKeepFirst] = useState(false);
  const [keepLast, setKeepLast] = useState(false);
  const [reading, setReading] = useState(false);
  const [pickingDates, setPickingDates] = useState(false);
  const [pickingPeople, setPickingPeople] = useState(false);

  const busy = reading || optimizeMany.isPending;
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  const picked = members.filter((id) => nameOf.has(id));
  const tooMany = dates.length * picked.length > MOST_ROUTE_ORDERS;
  const ready = dates.length > 0 && picked.length > 0 && !tooMany && !busy;

  // A fresh window each time it opens, on the day being looked at.
  const openChange = (next: boolean) => {
    if (busy) return;
    if (next) {
      setDates([date]);
      setMembers([]);
      setKeepFirst(false);
      setKeepLast(false);
    }
    setOpen(next);
  };

  const optimize = async () => {
    if (!ready) return;
    setReading(true);
    let routes: RouteOrderRequest[];
    try {
      const ordered = [...dates].sort();
      routes = [];
      for (const each of ordered) {
        // Which visit is first or last is what the Schedule shows that day.
        const { queryKey, queryFn } = jobberDayQuery(each);
        const shown =
          keepFirst || keepLast ? (each === date && day ? day : await client.fetchQuery({ queryKey, queryFn, staleTime: 30_000 })) : undefined;
        for (const technicianId of picked) {
          const ends = shown ? anytimeEnds(shown, technicianId) : null;
          routes.push({
            technicianId,
            date: each,
            ...(keepFirst && ends?.first ? { keepFirstId: ends.first } : {}),
            ...(keepLast && ends?.last ? { keepLastId: ends.last } : {}),
          });
        }
      }
    } catch (error) {
      toast.error('The routes could not be put in order', { description: error instanceof Error ? error.message : 'A day could not be read.' });
      return;
    } finally {
      setReading(false);
    }
    optimizeMany.mutate(routes, {
      onSuccess: (result) => {
        const words = routeOrdersWords(result.routes);
        toast.success(words.title, { description: words.description });
        setOpen(false);
      },
      onError: (error) => toast.error('The routes could not be put in order', { description: error.message }),
    });
  };

  const toggle = (id: string) => setMembers((current) => (current.includes(id) ? current.filter((each) => each !== id) : [...current, id]));

  return (
    <Popover onOpenChange={openChange} open={open}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button aria-label="Optimize anytime appointments" className="size-8" size="icon-sm" type="button" variant="outline">
              <ListOrderedIcon className="size-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">Optimize anytime appointments</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        aria-label="Optimize anytime appointments"
        className="grid w-[23rem] max-w-[calc(100vw-2rem)] gap-4 p-4"
        // While it works, a click elsewhere does not lose the window and its answer.
        onInteractOutside={(event) => (busy ? event.preventDefault() : undefined)}
        role="dialog"
        side="bottom"
      >
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-heading text-base font-bold">Optimize anytime appointments</h2>
          <button aria-label="Close" className="text-muted-foreground hover:text-foreground -mt-1 -mr-1 p-1" disabled={busy} onClick={() => openChange(false)} type="button">
            <XIcon className="size-4" />
          </button>
        </div>
        <p className="text-muted-foreground text-sm">
          Optimizing reorders team member appointments within selected dates for more efficient routes.
        </p>

        <div className="grid gap-2">
          <Popover onOpenChange={setPickingDates} open={pickingDates}>
            <PopoverTrigger asChild>
              <Button className="w-fit" disabled={busy} size="sm" type="button" variant="outline">
                <PlusIcon className="size-4" />
                Select Dates
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-0">
              <Calendar
                defaultMonth={fromDateValue(dates[0] ?? date)}
                mode="multiple"
                onSelect={(days) => setDates([...new Set((days ?? []).map(toDateValue))].sort())}
                selected={dates.map((each) => fromDateValue(each)).filter((each): each is Date => Boolean(each))}
              />
            </PopoverContent>
          </Popover>
          {dates.length ? (
            <div aria-label="Dates picked" className="flex flex-wrap gap-2" role="list">
              {dates.map((each) => (
                <span key={each} role="listitem">
                  <Chip label={dayChip(each)} onRemove={() => setDates((current) => current.filter((other) => other !== each))}>
                    {dayChip(each)}
                  </Chip>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="grid gap-2">
          <Popover onOpenChange={setPickingPeople} open={pickingPeople}>
            <PopoverTrigger asChild>
              <Button className="w-fit" disabled={busy} size="sm" type="button" variant="outline">
                <PlusIcon className="size-4" />
                Select Team Member
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-0" side="top">
              <Command filter={matchesWords}>
                <CommandInput aria-label="Search team members" placeholder="Search" />
                <CommandList className="max-h-60">
                  <CommandEmpty>No team member by that name.</CommandEmpty>
                  <CommandGroup>
                    {people.map((person) => {
                      const chosen = members.includes(person.id);
                      return (
                        <CommandItem aria-selected={chosen} key={person.id} onSelect={() => toggle(person.id)} value={`${person.name} ${person.id}`}>
                          <PersonDisc className="size-6 text-[10px]" name={person.name} />
                          <span className="min-w-0 flex-1 truncate font-semibold">{person.name}</span>
                          {chosen ? <CheckIcon aria-label="Picked" className="size-4" /> : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </CommandList>
              </Command>
              <div className="flex items-center justify-between border-t px-3 py-2">
                <Button className="h-8 px-2" onClick={() => setMembers(people.map((person) => person.id))} size="sm" type="button" variant="link">
                  Select All
                </Button>
                <Button className="h-8 px-2" disabled={!picked.length} onClick={() => setMembers([])} size="sm" type="button" variant="link">
                  Clear
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          {picked.length ? (
            <div aria-label="Team members picked" className="flex max-h-28 flex-wrap gap-2 overflow-y-auto" role="list">
              {picked.map((id) => (
                <span key={id} role="listitem">
                  <Chip label={nameOf.get(id) ?? 'team member'} onRemove={() => toggle(id)}>
                    <PersonDisc name={nameOf.get(id) ?? null} />
                    {nameOf.get(id)}
                  </Chip>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <Checkbox checked={keepFirst} disabled={busy} id="optimize-keep-first" onCheckedChange={(value) => setKeepFirst(value === true)} />
            <Label htmlFor="optimize-keep-first">Keep first appointment(s) as start of route(s)</Label>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox checked={keepLast} disabled={busy} id="optimize-keep-last" onCheckedChange={(value) => setKeepLast(value === true)} />
            <Label htmlFor="optimize-keep-last">Keep last appointment(s) as end of route(s)</Label>
          </div>
        </div>

        {tooMany ? (
          <p className="text-destructive text-sm" role="alert">
            That is {dates.length * picked.length} days of people at once; {MOST_ROUTE_ORDERS} is the most. Pick fewer dates or team members.
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={() => openChange(false)} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={!ready} onClick={() => void optimize()} type="button">
            {busy ? 'Optimizing…' : 'Optimize'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
