'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';

/** The gap a panel leaves above the bottom of the screen: the page's own `1rem`. */
const BOTTOM_GAP_PX = 16;
/** Never shorter than this, however far down the page a panel starts. */
const MIN_PANEL_PX = 320;

/**
 * A panel beside the calendar -- the map, the AI suggestions -- made as tall as
 * the room from where it stands to the bottom of the screen (2026-12-07).
 *
 * It was the height of the screen less the top bar, which is right once the
 * page has been scrolled and the panel has stuck under the bar. Before that it
 * starts under the Schedule's two rows of buttons, 118px lower, so its foot
 * was off the bottom of the screen, and a week short enough to need no
 * scrolling scrolled anyway, for the panel alone. Its top is read as the page
 * scrolls, so the panel grows into the room the buttons leave.
 *
 * Sets `--panel-height` on the panel; its classes use it where it has a column
 * of its own, falling back until it is measured to the screen less the top bar
 * and a rem above and below. Costs nothing but a measurement: the map is
 * resized, not loaded.
 *
 * `onChange` is called in the same breath as a new height, for what cannot
 * follow a height by itself: the map redraws to its box only when told to.
 */
export function useHeightToScreenBottom<T extends HTMLElement>(onChange?: () => void) {
  const ref = useRef<T>(null);
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  });
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // Never measured from higher than where it sticks. At the foot of a long page the calendar's own end
      // pushes a stuck panel up a little; measured from there it grew, was pushed further, and grew again.
      const sticksAt = parseFloat(getComputedStyle(panel).top) || 0;
      const room = window.innerHeight - Math.max(panel.getBoundingClientRect().top, sticksAt) - BOTTOM_GAP_PX;
      const height = `${Math.max(Math.round(room), MIN_PANEL_PX)}px`;
      if (panel.style.getPropertyValue('--panel-height') === height) return;
      panel.style.setProperty('--panel-height', height);
      changed.current?.();
    };
    measure();
    // As the page scrolls, in the same frame: a frame late, its foot trailed the scroll.
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    // What is above it can change height with no scroll and no resize: the buttons wrap when the sidebar opens.
    // On the next frame, not inside the observer, which is not to change the sizes it is reporting.
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    if (panel.parentElement) watcher?.observe(panel.parentElement);
    watcher?.observe(document.body);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      watcher?.disconnect();
    };
  }, []);
  return ref;
}
