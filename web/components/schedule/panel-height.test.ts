import { afterEach, describe, expect, it } from 'vitest';

import { keptUnder, panelHeight } from './panel-height';

describe('how tall a panel beside the calendar is (2026-12-07)', () => {
  it("ends with the page's own padding at the bottom of the screen", () => {
    // v2.5.304 on a 1528x732 window: the map stood at 178 and was 538 tall, 16px short of the
    // bottom. The page keeps 24px under it, so the page was 741px and a short week scrolled 9px.
    const height = panelHeight({ screen: 732, top: 178, sticksAt: 76, kept: 24 });
    expect(height).toBe(530);
    expect(178 + height + 24).toBe(732);
  });

  it('is rounded down, so a top between two pixels does not put the page a pixel over', () => {
    const height = panelHeight({ screen: 732, top: 177.6, sticksAt: 76, kept: 24.5 });
    expect(height).toBe(529);
    expect(177.6 + height + 24.5).toBeLessThanOrEqual(732);
  });

  it('leaves a rem where the page keeps less than that under it', () => {
    expect(panelHeight({ screen: 732, top: 178, sticksAt: 76, kept: 0 })).toBe(538);
    expect(panelHeight({ screen: 732, top: 178, sticksAt: 76, kept: 16 })).toBe(538);
  });

  it('is measured from where it sticks once the page has pushed it higher than that', () => {
    // At the foot of a long page a stuck panel is pushed above where it sticks: it must not grow for it.
    expect(panelHeight({ screen: 686, top: 68, sticksAt: 76, kept: 24 })).toBe(586);
    expect(panelHeight({ screen: 686, top: 76, sticksAt: 76, kept: 24 })).toBe(586);
  });

  it('is never shorter than 320px, however far down the page it starts', () => {
    expect(panelHeight({ screen: 400, top: 300, sticksAt: 76, kept: 24 })).toBe(320);
  });
});

describe('what the page keeps under a panel', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
  });

  it('is the bottom padding, border and margin of everything the panel is inside', () => {
    document.body.style.margin = '0';
    document.body.innerHTML =
      '<div style="padding-bottom: 24px"><div style="margin-bottom: 4px; border-bottom-style: solid; border-bottom-width: 1px">' +
      '<div style="padding-top: 40px"><section id="panel" style="padding-bottom: 9px"></section></div></div></div>';
    // Not the panel's own padding, and not what is over it.
    expect(keptUnder(document.getElementById('panel') as HTMLElement)).toBe(29);
  });

  it('is nothing where nothing is kept', () => {
    document.body.style.margin = '0';
    document.body.innerHTML = '<div><section id="panel"></section></div>';
    expect(keptUnder(document.getElementById('panel') as HTMLElement)).toBe(0);
  });
});
