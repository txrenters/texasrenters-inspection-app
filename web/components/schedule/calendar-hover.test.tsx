import type { JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createHoverStore, ScheduleHoverContext, type HoverStore } from '@/lib/schedule-hover';

import { CalendarVisit } from './calendar-visit';

/**
 * A card on the calendar says when the pointer is on it, so the map beside it
 * can mark the same property as Jobber's does (the office, 2026-12-01: "when
 * the card is highlight it highlight the map pin also"). It only writes to the
 * calendar's small store: no request is made, and the calendar is not redrawn.
 */

vi.mock('@/lib/queries', () => ({
  useJobberVisitDetails: () => ({ isPending: false, isError: false, data: undefined }),
}));
const asked = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/api', () => ({
  api: async () => {
    asked.count += 1;
    return {};
  },
}));

const row = (over: Partial<JobberDayRow> = {}): JobberDayRow => ({
  key: 'insp-1',
  inspectionId: 'insp-1',
  jobberVisitId: null,
  property: '12 Sample St',
  buildingId: 'b-1',
  inspectionType: 'OCCUPIED',
  status: 'SCHEDULED',
  technicianId: 't-ada',
  here: { startAt: null, technician: 'Ada Lane' },
  jobber: null,
  state: 'MATCHES',
  differences: [],
  waitingToSend: false,
  importNote: null,
  ...over,
});

function mount(store: HoverStore | null, visit: JobberDayRow = row()) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ScheduleHoverContext.Provider value={store}>
        <CalendarVisit date="2026-11-30" row={visit} />
      </ScheduleHoverContext.Provider>
    </QueryClientProvider>,
  );
}

describe('a card the pointer is on', () => {
  it('says so while the pointer or the keyboard is on it, and lets go after', () => {
    const store = createHoverStore();
    mount(store);
    const card = screen.getByRole('button', { name: /12 Sample St/ });

    fireEvent.mouseEnter(card);
    expect(store.get()).toEqual({ key: 'insp-1|2026-11-30', buildingId: 'b-1', date: '2026-11-30', time: null, done: false, person: 'Ada Lane' });
    fireEvent.mouseLeave(card);
    expect(store.get()).toBeNull();

    fireEvent.focus(card);
    expect(store.get()?.buildingId).toBe('b-1');
    fireEvent.blur(card);
    expect(store.get()).toBeNull();
    expect(asked.count).toBe(0);
  });

  it('says a finished visit is done, and its time when it has one', () => {
    const store = createHoverStore();
    mount(store, row({ status: 'COMPLETED', here: { startAt: '2026-11-30T15:00:00.000Z', technician: 'Ada Lane' } }));
    fireEvent.mouseEnter(screen.getByRole('button', { name: /12 Sample St/ }));
    expect(store.get()).toMatchObject({ done: true, time: '9:00 AM' });
  });

  it('says nothing for a visit with no place, or where no map is listening', () => {
    const store = createHoverStore();
    const first = mount(store, row({ buildingId: null }));
    fireEvent.mouseEnter(screen.getByRole('button', { name: /12 Sample St/ }));
    expect(store.get()).toBeNull();
    first.unmount();

    mount(null);
    // No store at all: hovering must simply do nothing.
    fireEvent.mouseEnter(screen.getByRole('button', { name: /12 Sample St/ }));
    fireEvent.mouseLeave(screen.getByRole('button', { name: /12 Sample St/ }));
  });

  it('tells its listeners once a change, not once a pointer move', () => {
    const store = createHoverStore();
    const heard = vi.fn();
    store.subscribe(heard);
    mount(store);
    const card = screen.getByRole('button', { name: /12 Sample St/ });
    fireEvent.mouseEnter(card);
    fireEvent.mouseEnter(card);
    fireEvent.focus(card);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('an emergency work order on the calendar (2026-12-01)', () => {
  const standing = { approved: true, estimate: null };

  it('is drawn red, and says so in words', () => {
    mount(null, row({ inspectionType: 'MAINTENANCE', workOrder: { ...standing, emergency: true } }));
    const card = screen.getByRole('button', { name: /12 Sample St/ });
    expect(card.className).toContain('bg-destructive/15');
    expect(card.className).toContain('border-l-destructive');
    // Red in place of its type's colour, not on top of it.
    expect(card.className).not.toContain('bg-muted ');
    expect(screen.getByLabelText('Emergency')).toBeTruthy();
  });

  it('is left as it was for any other work order, and for a visit that is not one', () => {
    const first = mount(null, row({ inspectionType: 'MAINTENANCE', workOrder: { ...standing, emergency: false } }));
    expect(screen.getByRole('button', { name: /12 Sample St/ }).className).not.toContain('destructive');
    expect(screen.queryByLabelText('Emergency')).toBeNull();
    first.unmount();

    mount(null, row({ workOrder: null }));
    expect(screen.getByRole('button', { name: /12 Sample St/ }).className).not.toContain('destructive');
  });
});
