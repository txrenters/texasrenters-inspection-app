import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { keptOnScreen, outsideOf } from './popup-placement';

/**
 * Where the Schedule's small windows may go (2026-12-07). On the office's
 * screens, 1528 by 686, a visit's popup could be dragged off the screen and
 * left there, and followed its card out of the calendar when that was slid
 * sideways.
 */

const screen = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => {
  Object.assign(window, { innerWidth: 1528, innerHeight: 686 });
});
afterEach(() => {
  Object.assign(window, { innerWidth: screen.width, innerHeight: screen.height });
});

describe('a window dragged by its handle', () => {
  // A 300px popup standing at 600, 100.
  const popup = { left: 600, right: 900, top: 100 };

  it('goes where the pointer does while it stays on the screen', () => {
    expect(keptOnScreen(popup, { x: 50, y: 30 })).toEqual({ x: 50, y: 30 });
    expect(keptOnScreen(popup, { x: -200, y: -40 })).toEqual({ x: -200, y: -40 });
  });

  it('stops at the left, right and top edges', () => {
    expect(keptOnScreen(popup, { x: -5000, y: -5000 })).toEqual({ x: -600, y: -100 });
    expect(keptOnScreen(popup, { x: 5000, y: 0 })).toEqual({ x: 628, y: 0 });
  });

  it('keeps its handle above the bottom edge, so it can be taken hold of again', () => {
    // Its top may go to 32px short of the bottom: 686 - 100 - 32.
    expect(keptOnScreen(popup, { x: 0, y: 5000 })).toEqual({ x: 0, y: 554 });
  });

  it('does not push a window wider than the screen off the left to bring its right edge in', () => {
    expect(keptOnScreen({ left: 0, right: 1600, top: 0 }, { x: 40, y: 0 })).toEqual({ x: 0, y: 0 });
  });
});

describe('a card scrolled out of the calendar', () => {
  const calendar = { left: 300, right: 1100, top: 200, bottom: 600 };

  it('is outside once none of it is left in the box, on any side', () => {
    expect(outsideOf({ left: 100, right: 250, top: 300, bottom: 330 }, calendar)).toBe(true);
    expect(outsideOf({ left: 1150, right: 1300, top: 300, bottom: 330 }, calendar)).toBe(true);
    expect(outsideOf({ left: 400, right: 550, top: 100, bottom: 130 }, calendar)).toBe(true);
    expect(outsideOf({ left: 400, right: 550, top: 650, bottom: 680 }, calendar)).toBe(true);
  });

  it('is not outside while any of it shows, or it only touches the edge', () => {
    expect(outsideOf({ left: 400, right: 550, top: 300, bottom: 330 }, calendar)).toBe(false);
    expect(outsideOf({ left: 250, right: 310, top: 300, bottom: 330 }, calendar)).toBe(false);
    expect(outsideOf({ left: 150, right: 300, top: 300, bottom: 330 }, calendar)).toBe(false);
  });

  it('is never outside where nothing has a size, as under test: a popup there is not hidden', () => {
    const nothing = { left: 0, right: 0, top: 0, bottom: 0 };
    expect(outsideOf(nothing, nothing)).toBe(false);
  });
});
