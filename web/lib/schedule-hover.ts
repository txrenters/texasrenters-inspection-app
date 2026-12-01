'use client';

import { createContext, useContext, useSyncExternalStore } from 'react';

/**
 * The visit the pointer is on in the Schedule's calendar, so the map beside it
 * can mark the same property (the office, 2026-12-01: "when the card is
 * highlight it highlight the map pin also", as Jobber's does).
 *
 * A small store of its own, not the calendar's state: the pointer crosses many
 * cards a second, and holding it in the calendar would draw the whole month
 * again each time. A card only writes here; only the map reads, so only the
 * map's one mark is drawn again. Nothing is asked of the server or a map
 * provider for it -- the map already knows where the property is.
 */
export interface HoveredVisit {
  /** The card that set it, so another card leaving does not clear this one. */
  key: string;
  buildingId: string;
  /** The Texas day the card is on, `YYYY-MM-DD`. */
  date: string;
  /** Its clock time as the card shows it; null for Anytime. */
  time: string | null;
  done: boolean;
}

export interface HoverStore {
  get: () => HoveredVisit | null;
  set: (visit: HoveredVisit | null) => void;
  /** Clears it only if `key` is the card still marked. */
  leave: (key: string) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createHoverStore(): HoverStore {
  let current: HoveredVisit | null = null;
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((listener) => listener());
  return {
    get: () => current,
    set: (visit) => {
      if (visit?.key === current?.key) return;
      current = visit;
      tell();
    },
    leave: (key) => {
      if (current?.key !== key) return;
      current = null;
      tell();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Null outside a calendar that has a map to mark: a card then writes nowhere. */
export const ScheduleHoverContext = createContext<HoverStore | null>(null);

/** For a card: where to say the pointer is on it. Null where nothing is listening. */
export const useHoverStore = () => useContext(ScheduleHoverContext);

const NOWHERE = () => () => undefined;
const NOTHING = () => null;

/** For the map: the visit the pointer is on, or null. Draws again only when that changes. */
export function useHoveredVisit(): HoveredVisit | null {
  const store = useContext(ScheduleHoverContext);
  return useSyncExternalStore(store?.subscribe ?? NOWHERE, store?.get ?? NOTHING, NOTHING);
}
