'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';

/** The least a panel leaves above the bottom of the screen, where the page keeps less than this under it. */
const BOTTOM_GAP_PX = 16;
/** Never shorter than this, however far down the page a panel starts. */
const MIN_PANEL_PX = 320;

/**
 * What the page keeps under a panel's column: the bottom padding, border and
 * margin of everything the panel is inside. 24px in the Jobber-style shell,
 * 20px in the classic one, 16px on a narrow screen.
 */
export function keptUnder(panel: HTMLElement): number {
  let kept = 0;
  for (let box = panel.parentElement; box; box = box.parentElement) {
    const style = getComputedStyle(box);
    kept +=
      (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.marginBottom) || 0);
  }
  return kept;
}

/**
 * How tall a panel is for its foot, and what the page keeps under it, to end
 * at the bottom of the screen and not past it.
 *
 * It left a fixed 16px (v2.5.304), and the page keeps 24px under it: on a
 * 1528x732 window the map stood at 178 and was 538 tall, the page came to 741,
 * and a week short enough to need no scrolling still scrolled 9px.
 *
 * Rounded down: a top between two pixels must not put the page a pixel over.
 * Never measured from higher than where the panel sticks. At the foot of a long
 * page the calendar's own end pushes a stuck panel up a little; measured from
 * there it grew, was pushed further, and grew again.
 */
export function panelHeight({ screen, top, sticksAt, kept }: { screen: number; top: number; sticksAt: number; kept: number }): number {
  const room = screen - Math.max(top, sticksAt) - Math.max(Math.ceil(kept), BOTTOM_GAP_PX);
  return Math.max(Math.floor(room), MIN_PANEL_PX);
}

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
 * and a rem above and below. Under it is left what the page itself keeps
 * there, so the page ends at the bottom of the screen. Costs nothing but a
 * measurement: the map is resized, not loaded.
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
    // Read when the page can have changed shape, not at every scroll: it is the same from the top of the page to its foot.
    let kept = keptUnder(panel);
    const measure = () => {
      const sticksAt = parseFloat(getComputedStyle(panel).top) || 0;
      const height = `${panelHeight({ screen: window.innerHeight, top: panel.getBoundingClientRect().top, sticksAt, kept })}px`;
      if (panel.style.getPropertyValue('--panel-height') === height) return;
      panel.style.setProperty('--panel-height', height);
      changed.current?.();
    };
    const measureThePage = () => {
      kept = keptUnder(panel);
      measure();
    };
    measure();
    // As the page scrolls, in the same frame: a frame late, its foot trailed the scroll.
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measureThePage);
    // What is above it can change height with no scroll and no resize: the buttons wrap when the sidebar opens.
    // On the next frame, not inside the observer, which is not to change the sizes it is reporting.
    const soon = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureThePage();
      });
    };
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    if (panel.parentElement) watcher?.observe(panel.parentElement);
    watcher?.observe(document.body);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measureThePage);
      watcher?.disconnect();
    };
  }, []);
  return ref;
}
