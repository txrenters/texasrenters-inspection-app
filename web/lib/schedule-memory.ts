'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { useAuth } from './auth';
import { NO_FILTERS, type CalendarFilters, type CalendarView } from './schedule-calendar';

/**
 * How somebody left the Schedule (the office, 2026-12-02: "when he go to
 * schedule page he select day instead of week, but when he return again ...
 * it goes back to week, the team should also be save ... also the type and
 * status", and "also the map").
 *
 * Kept in the browser, a person at a time -- two people at one computer do
 * not undo each other -- and not on the server: it does not follow them to
 * another computer. The day is not kept; the Schedule opens on today.
 *
 * What is unticked is kept, not what is ticked, so a technician or a type
 * that is new is shown without anybody doing anything.
 *
 * Nothing is requested by remembering or by restoring.
 */
export interface ScheduleMemory {
  view: CalendarView | null;
  map: boolean | null;
  hidden: CalendarFilters;
}

const NOTHING: ScheduleMemory = { view: null, map: null, hidden: NO_FILTERS };
const keyOf = (userId: string) => `tr.schedule.v1:${userId}`;
/** Kept short: a list of ids somebody unticked, never a record. */
const MOST = 500;

const strings = (value: unknown): ReadonlySet<string> =>
  new Set(Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string').slice(0, MOST) : []);

/** What was stored, or nothing: a value this did not write is ignored, not trusted. */
export function parseScheduleMemory(raw: string | null): ScheduleMemory {
  if (!raw) return NOTHING;
  try {
    const stored = JSON.parse(raw) as Record<string, unknown> | null;
    if (!stored || typeof stored !== 'object') return NOTHING;
    const hidden = (stored.hidden ?? {}) as Record<string, unknown>;
    return {
      view: stored.view === 'month' || stored.view === 'week' || stored.view === 'day' ? stored.view : null,
      map: typeof stored.map === 'boolean' ? stored.map : null,
      hidden: { types: strings(hidden.types), technicians: strings(hidden.technicians), statuses: strings(hidden.statuses) },
    };
  } catch {
    return NOTHING;
  }
}

const serialise = (memory: ScheduleMemory) =>
  JSON.stringify({
    view: memory.view,
    map: memory.map,
    hidden: {
      types: [...memory.hidden.types],
      technicians: [...memory.hidden.technicians],
      statuses: [...memory.hidden.statuses],
    },
  });

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab of the same person's.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** A browser that refuses storage (private mode, a full disk) remembers nothing and breaks nothing. */
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useScheduleMemory() {
  const userId = useAuth().profile?.id ?? null;
  const key = userId ? keyOf(userId) : null;
  const raw = useSyncExternalStore(
    subscribe,
    () => (key ? read(key) : null),
    // The server knows nobody's browser: the page is drawn as never visited, then as it was left.
    () => null,
  );
  const memory = useMemo(() => parseScheduleMemory(raw), [raw]);

  const remember = useCallback(
    (patch: Partial<ScheduleMemory>) => {
      if (!key) return;
      try {
        window.localStorage.setItem(key, serialise({ ...parseScheduleMemory(read(key)), ...patch }));
      } catch {
        return;
      }
      for (const listener of listeners) listener();
    },
    [key],
  );

  return [memory, remember] as const;
}
