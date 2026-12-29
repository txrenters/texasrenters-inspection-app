'use client';

import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

/**
 * The work being typed into the Schedule's small window, so the map beside the
 * calendar can pin where it would be (the office, 2026-12-15, with Jobber's
 * map beside ours: "when i input the property in search client or address it
 * shows the icon in map compare with route of emmanual hall ... also when i
 * change the date the icon stays").
 *
 * A small store of its own, as the hovered visit's is: the form writes here on
 * each change, and only the map reads, so typing draws nothing of the calendar
 * again. Nothing is asked of the server or a map provider for it -- the map
 * already holds where every property is -- and nothing is saved: the draft is
 * gone when the window is saved or closed.
 */
export interface DraftWork {
  /** The property chosen in the window. */
  buildingId: string;
  /** Where it is when that is no property the map holds: a supply store picked for a task (2026-12-29). */
  place?: { latitude: number; longitude: number } | null;
  /** Its address, as the window shows it. */
  label: string;
  /** The form's own day, `YYYY-MM-DD` -- not the day the calendar is showing. */
  date: string;
  /** The Texas clock, `HH:MM`; null for Anytime. */
  startTime: string | null;
  /** Who it is for, by name; null for nobody yet. */
  person: string | null;
}

export interface DraftStore {
  get: () => DraftWork | null;
  set: (draft: DraftWork | null) => void;
  subscribe: (listener: () => void) => () => void;
}

const same = (a: DraftWork | null, b: DraftWork | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.buildingId === b.buildingId &&
    a.place?.latitude === b.place?.latitude &&
    a.place?.longitude === b.place?.longitude &&
    a.label === b.label &&
    a.date === b.date &&
    a.startTime === b.startTime &&
    a.person === b.person);

export function createDraftStore(): DraftStore {
  let current: DraftWork | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (draft) => {
      if (same(draft, current)) return;
      current = draft;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Null outside a Schedule: a form then writes nowhere. */
export const ScheduleDraftContext = createContext<DraftStore | null>(null);

const NOTHING = () => null;
const NEVER = () => () => {};

/** The draft, for the map. */
export function useScheduleDraft(): DraftWork | null {
  const store = useContext(ScheduleDraftContext);
  return useSyncExternalStore(store?.subscribe ?? NEVER, store?.get ?? NOTHING, NOTHING);
}

/**
 * A form's side: what it holds now is the draft, and none once it has no
 * property or is gone. Each value is passed on its own so that typing a title
 * tells the map nothing.
 */
export function useDraftPlace(draft: {
  buildingId: string | null;
  /** Where it is when that is no property the map holds: a supply store picked for a task (2026-12-29). */
  place?: { latitude: number; longitude: number } | null;
  label: string | null;
  date: string;
  startTime: string | null;
  person: string | null;
}) {
  const store = useContext(ScheduleDraftContext);
  const { buildingId, label, date, startTime, person } = draft;
  const latitude = draft.place?.latitude;
  const longitude = draft.place?.longitude;
  useEffect(() => {
    const place = latitude !== undefined && longitude !== undefined ? { latitude, longitude } : undefined;
    store?.set(buildingId ? { buildingId, label: label ?? 'the address', date, startTime, person, ...(place ? { place } : {}) } : null);
  }, [store, buildingId, label, date, startTime, person, latitude, longitude]);
  useEffect(() => () => store?.set(null), [store]);
}

/** "6:45 AM" for `06:45`, as Jobber's map labels a time. */
export function draftClock(startTime: string | null): string {
  if (!startTime) return 'Anytime';
  const [hour, minute] = startTime.split(':').map(Number) as [number, number];
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}
