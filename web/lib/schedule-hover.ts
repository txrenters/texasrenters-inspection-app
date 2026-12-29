'use client';

import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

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
  /** Where it is when that is no property here: a task at a supply store (2026-12-29). */
  place?: { latitude: number; longitude: number };
  /** The Texas day the card is on, `YYYY-MM-DD`. */
  date: string;
  /** Its clock time as the card shows it; null for Anytime. */
  time: string | null;
  done: boolean;
  /**
   * Who is on it, as the card names them: their initials are drawn on the pin, as Jobber's "EH" (the
   * office, 2026-12-23, with Jobber's map beside ours). None for a card nobody is on.
   */
  person?: string | null;
  /** What the mark says instead of the day and time: a card with no day of its own. */
  label?: string;
  /**
   * A card of the Unscheduled panel or the AI suggestions (the office,
   * 2026-12-21: "highlight and point the map icon, no need to zoom the pin,
   * just add animation on pin so that user can optimized the routing
   * decisions"): its mark beats, so the eye finds it among the day's pins
   * without the map moving.
   */
  waiting?: boolean;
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

/**
 * What a card waiting for a day -- in the Unscheduled panel or the AI
 * suggestions -- puts on itself so the map marks its property while the
 * pointer, or the keyboard, is on it. Nothing where there is no map beside it,
 * or the card has no property here: a pin that is not there cannot be marked.
 */
export function waitingHover(store: HoverStore | null, key: string, buildingId: string | null | undefined, label: string) {
  if (!store) return {};
  // No property here: the mark another card left is let go, not kept on that card's pin.
  const mark = buildingId
    ? () => store.set({ key, buildingId, date: '', time: null, done: false, label, waiting: true })
    : () => store.set(null);
  const unmark = () => store.leave(key);
  return { onMouseEnter: mark, onMouseLeave: unmark, onFocus: mark, onBlur: unmark };
}

/**
 * Lets go of a waiting card's mark once the card is gone: assigned, searched
 * away, or its panel closed. A card taken from under the pointer is never
 * told the pointer left.
 */
export function useHoverAmong(store: HoverStore | null, prefix: string, keys: readonly string[]) {
  const present = keys.join('|');
  useEffect(() => {
    const marked = store?.get()?.key;
    if (marked?.startsWith(prefix) && !present.split('|').includes(marked)) store!.leave(marked);
  }, [store, prefix, present]);
  useEffect(
    () => () => {
      const marked = store?.get()?.key;
      if (marked?.startsWith(prefix)) store!.leave(marked);
    },
    [store, prefix],
  );
}

const NOWHERE = () => () => undefined;
const NOTHING = () => null;

/** For the map: the visit the pointer is on, or null. Draws again only when that changes. */
export function useHoveredVisit(): HoveredVisit | null {
  const store = useContext(ScheduleHoverContext);
  return useSyncExternalStore(store?.subscribe ?? NOWHERE, store?.get ?? NOTHING, NOTHING);
}
