import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { businessToday, shiftDay } from '@/lib/clock';

import { useWaitingDrag, waitingCardDrag, WaitingDragProvider, waitingGround, type WaitingWork } from './waiting-drag';

/**
 * A waiting work order's card dragged from the AI suggestions or the
 * Unscheduled panel onto the calendar (the office, 2026-12-16: "can we make it
 * like able to drag? in ai suggestion and unscheduled section?"). A drop asks
 * before it assigns, then makes one request, to this app. Everything invented.
 */

const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string; body: unknown }>, refuse: false }));
const may = vi.hoisted(() => ({ assign: true }));
const toasts = vi.hoisted(() => ({ info: [] as string[], success: [] as string[], error: [] as string[] }));
vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    sent.calls.push({ path, method: init.method ?? 'GET', body });
    if (sent.refuse) throw new Error('Somebody is already on this work order.');
    return { inspectionId: 'insp-w', technician: { id: body.technicianId, name: 'Zoe Park' }, date: body.date, sentToJobber: false };
  },
}));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (name: string) => name !== 'inspections:assign' || may.assign }) }));
vi.mock('sonner', () => ({
  toast: {
    info: (words: string) => toasts.info.push(words),
    success: (words: string) => toasts.success.push(words),
    error: (words: string) => toasts.error.push(words),
  },
}));

const TODAY = businessToday();
const TOMORROW = shiftDay(TODAY, 1);
const ADA = { id: 'tech-a', name: 'Ada Lane' };

function Card({ work }: { work: WaitingWork | null }) {
  const waiting = useWaitingDrag();
  return <div {...waitingCardDrag(waiting, work)}>the card</div>;
}
function Ground({ name, person, date }: { name: string; person: { technicianId: string; name: string } | null; date: string }) {
  const ground = waitingGround(useWaitingDrag(), name, person, date);
  return (
    <div data-lit={ground?.lit ? '' : undefined} data-testid={name} onDragOver={ground?.onDragOver} onDrop={ground?.onDrop}>
      {name}
    </div>
  );
}
const work = (over: Partial<WaitingWork> = {}): WaitingWork => ({
  inspectionId: 'insp-w',
  title: '12 Sample St · WO#9001',
  suggested: { technician: ADA, date: TODAY },
  ...over,
});
const mount = (card: WaitingWork | null = work()) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WaitingDragProvider>
        <Card work={card} />
        <Ground date={TOMORROW} name="zoe" person={{ technicianId: 'tech-z', name: 'Zoe Park' }} />
        <Ground date={TOMORROW} name="a-day" person={null} />
        <Ground date={shiftDay(TODAY, -1)} name="yesterday" person={{ technicianId: 'tech-z', name: 'Zoe Park' }} />
      </WaitingDragProvider>
    </QueryClientProvider>,
  );
const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
const dropOn = (name: string) => {
  fireEvent.dragStart(screen.getByText('the card'), data());
  fireEvent.dragOver(screen.getByTestId(name), data());
  fireEvent.drop(screen.getByTestId(name), data());
};

beforeEach(() => {
  sent.calls = [];
  sent.refuse = false;
  may.assign = true;
  toasts.info = [];
  toasts.success = [];
  toasts.error = [];
});

describe('a waiting card dragged onto the calendar', () => {
  it("lights the ground it is over, asks before anything is sent, and then puts that technician on it for that day -- one request, to this app", async () => {
    mount();
    expect(screen.getByText('the card').getAttribute('draggable')).toBe('true');

    fireEvent.dragStart(screen.getByText('the card'), data());
    fireEvent.dragOver(screen.getByTestId('zoe'), data());
    expect(screen.getByTestId('zoe').hasAttribute('data-lit')).toBe(true);
    expect(screen.getByTestId('a-day').hasAttribute('data-lit')).toBe(false);

    fireEvent.drop(screen.getByTestId('zoe'), data());
    const asked = await screen.findByRole('alertdialog');
    expect(asked.textContent).toContain('Put Zoe Park on it');
    expect(asked.textContent).toContain('12 Sample St · WO#9001');
    expect(asked.textContent).toContain('Jobber is sent the day and');
    // Not who the matcher picked: the question says who that was.
    expect(asked.textContent).toContain('The matcher suggested Ada Lane');
    expect(sent.calls).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(toasts.success).toHaveLength(1));
    expect(sent.calls).toEqual([
      {
        path: '/api/v1/admin/work-order-matching/waiting/insp-w/place',
        method: 'POST',
        body: { technicianId: 'tech-z', date: TOMORROW },
      },
    ]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('sends nothing when the question is answered Cancel', async () => {
    mount();
    dropOn('zoe');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(sent.calls).toEqual([]);
  });

  it('goes to whoever the matcher suggested when it is let go on a day, which is nobody’s', async () => {
    mount();
    dropOn('a-day');

    expect((await screen.findByRole('alertdialog')).textContent).toContain('Put Ada Lane on it');
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]!.body).toEqual({ technicianId: 'tech-a', date: TOMORROW });
  });

  it('asks nothing and sends nothing for one with nobody suggested let go on a day, and says where to drop it', () => {
    mount(work({ suggested: null }));
    dropOn('a-day');

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toasts.info).toEqual(['Drop it on a technician']);
    expect(sent.calls).toEqual([]);
  });

  // The office, 2026-12-16: "doesnt matter if approve or not".
  it('places one not approved yet too, and the question says it is not approved and that this does not approve it', async () => {
    mount(work({ unapproved: true }));
    dropOn('zoe');

    expect((await screen.findByRole('alertdialog')).textContent).toContain('not approved yet, and putting somebody on it does not approve it');
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
  });

  it('is not put on a day already past', () => {
    mount();
    dropOn('yesterday');

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toasts.info).toEqual(['That day is already past']);
    expect(sent.calls).toEqual([]);
  });

  it("says the server's reason when it is refused, and that nobody was assigned", async () => {
    sent.refuse = true;
    mount();
    dropOn('zoe');
    fireEvent.click(await screen.findByRole('button', { name: 'Assign' }));

    await waitFor(() => expect(toasts.error).toEqual(['Somebody is already on this work order.']));
    expect(toasts.success).toEqual([]);
  });

  it('cannot be picked up by somebody who may not assign, or when the card is not one to drag', () => {
    may.assign = false;
    const first = mount();
    expect(screen.getByText('the card').getAttribute('draggable')).toBeNull();
    first.unmount();

    may.assign = true;
    mount(null);
    expect(screen.getByText('the card').getAttribute('draggable')).toBeNull();
  });

  it('carries a small card with the work order’s name, not a picture of the whole card it was picked up from', async () => {
    mount();
    const shown: Array<{ text: string | null; onPage: boolean }> = [];
    const setDragImage = vi.fn((picture: Element) => shown.push({ text: picture.textContent, onPage: document.body.contains(picture) }));
    fireEvent.dragStart(screen.getByText('the card'), { dataTransfer: { ...data().dataTransfer, setDragImage } });
    // Given to the browser while it is on the page, which is when the browser photographs it.
    expect(shown).toEqual([{ text: '12 Sample St · WO#9001', onPage: true }]);
    const picture = setDragImage.mock.calls[0]![0] as HTMLElement;
    expect(picture).not.toBe(screen.getByText('the card'));
    expect(picture.className).toContain('w-44');
    // And taken away again: nothing is left on the page.
    await waitFor(() => expect(document.body.contains(picture)).toBe(false));
  });
});
