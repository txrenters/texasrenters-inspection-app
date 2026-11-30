'use client';

import type { JobberPerson } from '@texasrenters/shared';
import { CheckIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useJobberPeople } from '@/lib/jobber-visit-changes';
import { cn } from '@/lib/utils';

import { PersonDisc } from './person-disc';

/**
 * Jobber's team list (2026-12-01): a search box, everyone who can be put on a
 * visit with a tick beside those on it, then Select All and Clear. A click
 * hands back the whole new team; whoever opened it decides when that is saved.
 *
 * The people are read when it first opens -- everyone Jobber has had on a visit
 * lately, from what the sync stored. Opening it calls nobody.
 */
export function TeamPicker({
  selected,
  onChange,
  children,
  disabled,
}: {
  /** Jobber user ids on the visit. */
  selected: readonly string[];
  onChange: (jobberUserIds: string[], people: JobberPerson[]) => void;
  /** What opens it: Jobber's + beside the names, or the Edit visit field. */
  children: ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = useJobberPeople(open);
  const people = query.data ?? [];
  const words = search.trim().toLowerCase();
  const shown = words ? people.filter((person) => person.name.toLowerCase().includes(words)) : people;
  const on = new Set(selected);
  const give = (ids: string[]) => onChange(ids, people.filter((person) => ids.includes(person.jobberUserId)));

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
      open={open}
    >
      <PopoverTrigger asChild disabled={disabled}>
        {children}
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Team" className="w-64 p-0">
        <div className="border-b p-2">
          <Input
            aria-label="Search people"
            autoFocus
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search"
            value={search}
          />
        </div>
        <ul aria-label="People" className="max-h-56 overflow-y-auto py-1" role="listbox">
          {query.isPending ? <li className="text-muted-foreground px-3 py-2 text-sm">Reading the team…</li> : null}
          {query.isError ? (
            <li className="text-destructive px-3 py-2 text-sm" role="alert">
              The team could not be read.
            </li>
          ) : null}
          {query.isSuccess && !shown.length ? (
            <li className="text-muted-foreground px-3 py-2 text-sm">{words ? 'Nobody by that name' : 'Nobody yet'}</li>
          ) : null}
          {shown.map((person) => {
            const ticked = on.has(person.jobberUserId);
            return (
              <li aria-selected={ticked} key={person.jobberUserId} role="option">
                <button
                  className="hover:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm"
                  onClick={() =>
                    give(
                      ticked
                        ? selected.filter((id) => id !== person.jobberUserId)
                        : [...selected, person.jobberUserId],
                    )
                  }
                  type="button"
                >
                  <PersonDisc name={person.name} />
                  <span className="min-w-0 flex-1 truncate">{person.name}</span>
                  <CheckIcon className={cn('size-4 shrink-0', ticked ? 'text-primary' : 'invisible')} />
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center justify-between border-t px-3 py-2 text-sm">
          <button
            className="text-primary font-medium underline underline-offset-2 disabled:opacity-50"
            disabled={!shown.length}
            // Everyone listed, kept with whoever is already on it and filtered out of view.
            onClick={() => give([...new Set([...selected, ...shown.map((person) => person.jobberUserId)])])}
            type="button"
          >
            Select All
          </button>
          <button
            className="text-primary font-medium underline underline-offset-2 disabled:opacity-50"
            disabled={!selected.length}
            onClick={() => give([])}
            type="button"
          >
            Clear
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
