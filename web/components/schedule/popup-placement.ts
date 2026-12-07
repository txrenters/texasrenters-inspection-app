'use client';

import { useEffect, useState, type RefObject } from 'react';

/**
 * Where the Schedule's small windows -- a visit's popup, the new-work window --
 * open and how far they may go (2026-12-07). The office's screens are 686px
 * tall; a 526px popup under a card ran off the bottom of that, and one above a
 * card had its handle and Close off the top.
 */

/** Room a popup keeps from every edge of the screen. */
export const POPUP_EDGE_PX = 8;

/**
 * Which side of what was clicked a popup opens on. Beside it wherever the
 * screen is wide enough: there it can slide up or down to stay whole. Under it
 * on a phone, which has no room beside.
 */
export const popupSide = (): 'right' | 'bottom' =>
  typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches ? 'right' : 'bottom';

/** The strip of a dragged window that stays above the bottom edge, so it can be taken hold of again. */
const HANDLE_PX = 32;

/**
 * How far a window that stood at `rect` when the drag began may go, for a
 * pointer that has moved by `by`: never past the left, right or top edge of the
 * screen, and its top never below the bottom one.
 */
export function keptOnScreen(rect: Pick<DOMRect, 'left' | 'right' | 'top'>, by: { x: number; y: number }) {
  const within = (value: number, least: number, most: number) => Math.min(Math.max(value, least), Math.max(least, most));
  return {
    x: within(by.x, 0 - rect.left, window.innerWidth - rect.right),
    y: within(by.y, 0 - rect.top, window.innerHeight - rect.top - HANDLE_PX),
  };
}

/** Whether `rect` lies wholly outside `box`. Touching its edge is not outside. */
export const outsideOf = (
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
) => rect.right < box.left || rect.left > box.right || rect.bottom < box.top || rect.top > box.bottom;

/**
 * Whether what an open popup opened from has been scrolled out of a box that
 * scrolls -- the calendar, slid sideways. The popup is put out of sight for as
 * long: it followed its card out of the calendar and lay over the sidebar. It
 * is hidden, not closed, so what was typed in it is there when the card comes
 * back.
 *
 * Measured here rather than with the popup library's own switch for this,
 * which calls a thing hidden wherever nothing has a size, as under test.
 */
export function useScrolledAway(from: RefObject<HTMLElement | null>, open: boolean) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!open) {
      setAway(false);
      return;
    }
    const check = () => {
      const element = from.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      let gone = false;
      for (let box = element.parentElement; box && box !== document.body && !gone; box = box.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(box);
        if (overflowX === 'visible' && overflowY === 'visible') continue;
        gone = outsideOf(rect, box.getBoundingClientRect());
      }
      setAway(gone);
    };
    check();
    // Scrolling does not bubble: caught on its way down to whichever box scrolled.
    document.addEventListener('scroll', check, { capture: true, passive: true });
    window.addEventListener('resize', check);
    return () => {
      document.removeEventListener('scroll', check, { capture: true });
      window.removeEventListener('resize', check);
    };
  }, [from, open]);
  return away;
}

/** On a popup that is out of sight for now: not seen, not clicked, not read out. */
export const SCROLLED_AWAY = 'invisible pointer-events-none';
