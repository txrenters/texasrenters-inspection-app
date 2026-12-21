import type { WorkOrderSuggestion } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createHoverStore, ScheduleHoverContext } from '@/lib/schedule-hover';

import { AiSuggestionsButton, AiSuggestionsCard, dayWords } from './ai-suggestions-card';
import { WaitingDragProvider } from './waiting-drag';

// Whoever is looking may assign: what the drag onto the calendar is offered to.
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));

/**
 * The Schedule's "AI suggestions" card (2026-12-01), where Jobber has
 * Unscheduled: who the matcher would send to each work order nobody is on.
 * It reads the stored suggestions once when opened and on Refresh -- never
 * while closed, never on a timer -- and it assigns nobody.
 */

const calls = vi.hoisted(() => ({ made: [] as Array<{ path: string; method: string }> }));
const server = vi.hoisted(() => ({ items: [] as unknown[], more: false, fail: false }));

vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string } = {}) => {
    calls.made.push({ path, method: init.method ?? 'GET' });
    if (server.fail) throw new Error('The suggestions could not be read just now.');
    // What a suggestion's popup reads as it opens: the visit, its work order, and Jobber's unscheduled visits.
    if (path.endsWith('/work-order')) return { number: 9001, description: 'The kitchen tap drips under the sink.', address: null };
    if (path.includes('/admin/inspections/'))
      return {
        id: path.split('/').pop(),
        status: 'SCHEDULED',
        inspectionType: 'MAINTENANCE',
        scheduledAt: '2026-12-02T00:00:00.000Z',
        workOrderNumber: 9001,
        jobberJobId: 'job 1',
        jobberJobNumber: '90210',
        propertywareBuilding: { id: 'b-1', name: '12 Sample St', addressLine1: '12 Sample St', city: 'Humble', state: 'TX' },
        propertywareUnit: null,
        assignments: [],
      };
    if (path.endsWith('/unscheduled'))
      return { visits: [{ jobberVisitId: 'v-1', inspectionId: 'insp-1', jobId: 'job 1', team: ['Grace Poe'], technicianIds: ['tech-g'] }], more: false };
    return { mode: 'suggest', items: server.items, more: server.more };
  },
}));
// The windows the popup opens are their own; here each only says it opened.
vi.mock('@/components/work-order-dialog', () => ({
  isWorkOrderVisit: (row: { inspectionType?: string | null }) => row.inspectionType === 'MAINTENANCE',
  WorkOrderDialog: ({ inspectionId }: { inspectionId: string }) => <div>work order window for {inspectionId}</div>,
}));
vi.mock('@/components/assignment-dialog', () => ({
  AssignmentDialog: ({ inspectionId, subject }: { inspectionId: string; subject?: string }) => (
    <div>
      assigning {subject} {inspectionId}
    </div>
  ),
}));
vi.mock('@/components/inspection-actions-dialogs', () => ({
  InspectionEditDialog: ({ inspection }: { inspection: { id: string } }) => <div>editing {inspection.id}</div>,
}));
vi.mock('@/components/inspection-workflow', () => ({
  MarkCompleteDialog: ({ inspectionId }: { inspectionId: string }) => <div>marking {inspectionId} done</div>,
}));

const suggestion = (over: Partial<WorkOrderSuggestion> = {}): WorkOrderSuggestion => ({
  inspectionId: 'insp-1',
  workOrderNumber: 9001,
  property: '12 Sample St',
  buildingId: 'b-1',
  date: '2026-12-02',
  kind: 'SUGGESTED',
  technician: { id: 'tech-ada', name: 'Ada Lane' },
  reason: 'Ada Lane holds Plumbing at Major and is 4 miles away.',
  summary: 'The kitchen tap drips.',
  confidence: 88,
  scope: 'MINOR',
  approved: true,
  estimate: 120,
  emergency: false,
  created: '2026-11-30',
  suggestedDate: '2026-12-03',
  dueBy: '2026-12-04',
  overdue: false,
  dayRule: 'CLUSTER',
  near: { buildingId: 'b-near', property: '9 Near Rd', miles: 3.1 },
  ...over,
});

const picks = vi.hoisted(() => ({ made: [] as string[] }));
function Harness({ withMap = false }: { withMap?: boolean }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      <AiSuggestionsButton onToggle={() => setOpen((now) => !now)} open={open} />
      {open ? (
        <AiSuggestionsCard
          onClose={() => setOpen(false)}
          onPick={
            withMap
              ? (item) => {
                  picks.made.push(item.inspectionId);
                  setPicked(item.inspectionId);
                }
              : undefined
          }
          pickedId={picked}
        />
      ) : null}
    </>
  );
}
const mount = (withMap = false) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Harness withMap={withMap} />
    </QueryClientProvider>,
  );
/** A suggestion's popup, once the visit it shows has been read. */
const visitPopup = async () => {
  await screen.findByText('Location');
  return within(screen.getByRole('dialog'));
};
const open = async () => {
  fireEvent.click(screen.getByRole('button', { name: /AI suggestions/ }));
  return screen.findByRole('region', { name: 'AI suggestions' });
};

beforeEach(() => {
  calls.made = [];
  server.items = [suggestion()];
  server.more = false;
  server.fail = false;
  picks.made = [];
});

/** The office, 2026-12-21: "when cursor is point to card in section unscheduled and ai ... highlight and point the map icon". */
describe('a suggestion the pointer is on', () => {
  const withMap = (store: ReturnType<typeof createHoverStore> | null) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ScheduleHoverContext.Provider value={store}>
          <Harness withMap />
        </ScheduleHoverContext.Provider>
      </QueryClientProvider>,
    );

  it('tells the map which property to mark, with the day suggested, and lets go as the pointer leaves', async () => {
    const store = createHoverStore();
    server.items = [suggestion(), suggestion({ inspectionId: 'insp-2', property: '77 Stuck Ln', buildingId: 'b-7', kind: 'NO_FIT', technician: null })];
    withMap(store);
    const region = await open();
    const card = (await within(region).findByText(/12 Sample St/)).closest('li')!;

    fireEvent.mouseEnter(card);
    expect(store.get()).toMatchObject({ key: 'suggestion:insp-1', buildingId: 'b-1', label: 'Suggested Thu 3', waiting: true });
    // Hovering asks the server nothing, and points the map nowhere: only a click does that.
    expect(calls.made).toHaveLength(1);
    expect(picks.made).toEqual([]);

    fireEvent.mouseEnter(within(region).getByText(/77 Stuck Ln/).closest('li')!);
    expect(store.get()).toMatchObject({ key: 'suggestion:insp-2', buildingId: 'b-7', label: 'Needs a person' });
    fireEvent.mouseLeave(within(region).getByText(/77 Stuck Ln/).closest('li')!);
    expect(store.get()).toBeNull();
  });

  it('marks nothing for a work order with no property, or with no map beside it', async () => {
    const store = createHoverStore();
    server.items = [suggestion({ buildingId: null })];
    withMap(store);
    fireEvent.mouseEnter((await within(await open()).findByText(/12 Sample St/)).closest('li')!);
    expect(store.get()).toBeNull();
  });

  it('lets go of a suggestion that leaves the list while the pointer is on it', async () => {
    const store = createHoverStore();
    withMap(store);
    const region = await open();
    fireEvent.mouseEnter((await within(region).findByText(/12 Sample St/)).closest('li')!);
    expect(store.get()).not.toBeNull();
    fireEvent.change(within(region).getByRole('searchbox'), { target: { value: 'nowhere at all' } });
    await waitFor(() => expect(store.get()).toBeNull());
  });
});

describe('the AI suggestions card', () => {
  it('reads nothing until it is opened, then once', async () => {
    mount();
    expect(calls.made).toEqual([]);
    const card = await open();
    await within(card).findByText('12 Sample St');
    expect(calls.made).toEqual([{ path: '/api/v1/admin/work-order-matching/suggestions', method: 'GET' }]);
  });

  it('says who would be sent to each work order and why', async () => {
    mount();
    const card = await open();
    const list = await within(card).findByRole('list', { name: 'Suggested' });
    expect(within(list).getByText('· WO#9001')).toBeTruthy();
    expect(within(list).getByText('Ada Lane')).toBeTruthy();
    expect(within(list).getByText(/Minor job · 88% sure/)).toBeTruthy();
    // The day to do it, and why that day.
    expect(within(list).getByText('Dec 3, 2026')).toBeTruthy();
    // Each day said for what it is (2026-12-02): when it was created, and the day suggested.
    const days = within(list).getAllByRole('term').map((term) => `${term.textContent} ${term.nextElementSibling?.textContent}`);
    expect(days).toEqual(['Created: Nov 30, 2026', 'Suggested: Dec 3, 2026']);
    expect(within(list).getByText(/Ada Lane is 3.1 mi away that day, at 9 Near Rd · due by Dec 4, 2026/)).toBeTruthy();
    expect(within(list).getByText('The kitchen tap drips.')).toBeTruthy();
    expect(within(list).getByText('Ada Lane holds Plumbing at Major and is 4 miles away.')).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Open the work order' })).toBeTruthy();
    expect(card.textContent).toContain('Nothing is assigned from here');
  });

  it('keeps apart the ones that need a person, with why nobody was picked', async () => {
    server.items = [
      suggestion(),
      suggestion({ inspectionId: 'insp-2', kind: 'NO_FIT', technician: null, reason: 'Nobody holds Roofing at Major.' }),
      suggestion({ inspectionId: 'insp-3', kind: 'LOW_CONFIDENCE', technician: null, confidence: 40, reason: 'The AI was 40% sure.' }),
    ];
    mount();
    const card = await open();
    const stuck = await within(card).findByRole('list', { name: 'Needs a person' });
    expect(within(stuck).getByText('Nobody fits')).toBeTruthy();
    expect(within(stuck).getByText('Not sure what the job is')).toBeTruthy();
    expect(within(stuck).getByText('Nobody holds Roofing at Major.')).toBeTruthy();
    expect(within(card).getByText(/· 3/)).toBeTruthy();
  });

  it('says an emergency is same day, and what is late', async () => {
    server.items = [
      suggestion({ emergency: true, suggestedDate: '2026-11-30', dueBy: '2026-11-30', dayRule: 'EMERGENCY', near: null }),
      suggestion({ inspectionId: 'insp-2', overdue: true, dayRule: 'EARLIEST', near: null, suggestedDate: '2026-12-14' }),
    ];
    mount();
    const card = await open();
    expect(await within(card).findByText('Emergency · same day')).toBeTruthy();
    expect(within(card).getByText('Late')).toBeTruthy();
    expect(within(card).getByText(/An emergency is done the day it is created/)).toBeTruthy();
    expect(within(card).getByText(/Was due by Dec 4, 2026: the first day now possible/)).toBeTruthy();
  });

  it('draws an emergency red, and only an emergency (2026-12-01)', async () => {
    server.items = [
      suggestion({ emergency: true, dayRule: 'EMERGENCY', near: null }),
      suggestion({ inspectionId: 'insp-2', near: null }),
    ];
    mount();
    const card = await open();
    const tag = await within(card).findByText('Emergency · same day');
    expect(tag.closest('li')?.className).toContain('bg-destructive/10');
    expect(within(card).getAllByRole('listitem').filter((item) => item.className.includes('bg-destructive'))).toHaveLength(1);
  });

  it('finds a suggestion by its address, its work order number or who is suggested, without asking the server (2026-12-02)', async () => {
    server.items = [
      suggestion({ inspectionId: 'insp-1', property: '12 Sample St', workOrderNumber: 44801 }),
      suggestion({ inspectionId: 'insp-2', property: '9 Other Way', workOrderNumber: 44902, technician: { id: 'tech-ben', name: 'Ben Sample' } }),
      suggestion({ inspectionId: 'insp-3', property: '3 Stuck Ct', workOrderNumber: 44903, kind: 'NO_FIT', technician: null }),
    ];
    mount();
    const card = await open();
    const box = await within(card).findByRole('searchbox', { name: 'Search AI suggestions' });
    const shown = () => within(card).getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(shown()).toHaveLength(3);
    const asked = calls.made.length;

    fireEvent.change(box, { target: { value: 'other' } });
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toContain('9 Other Way');

    fireEvent.change(box, { target: { value: '#44903' } });
    expect(shown()[0]).toContain('3 Stuck Ct');
    // The group it is in is still said, with its own count.
    expect(within(card).getByText('Needs a person · 1')).toBeTruthy();

    fireEvent.change(box, { target: { value: 'ben' } });
    expect(shown()[0]).toContain('9 Other Way');

    fireEvent.change(box, { target: { value: 'nowhere' } });
    expect(within(card).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(card).getByRole('status').textContent).toContain('No suggestion matches “nowhere”.');

    fireEvent.change(box, { target: { value: '' } });
    expect(shown()).toHaveLength(3);
    expect(calls.made.length).toBe(asked);
  });

  it('says why the day in each case', () => {
    expect(dayWords(suggestion({ dayRule: 'EARLIEST', near: null }))).toBe(
      'The first day the rules allow, with nothing of theirs nearby · due by Dec 4, 2026',
    );
    expect(dayWords(suggestion({ emergency: true, overdue: true, dayRule: 'EMERGENCY', near: null }))).toBe(
      'Created Nov 30, 2026: an emergency is done the same day',
    );
    expect(dayWords(suggestion({ technician: null }))).toContain('The technician is 3.1 mi away that day');
  });

  it('tags a work order not approved yet, as the calendar does', async () => {
    server.items = [suggestion({ approved: false })];
    mount();
    const card = await open();
    expect(await within(card).findByText('Not approved')).toBeTruthy();
  });

  it('has no way to assign: the only request it ever makes is the read', async () => {
    mount();
    const card = await open();
    await within(card).findByText('12 Sample St');
    expect(within(card).queryByRole('button', { name: /assign/i })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls.made).toHaveLength(2));
    expect(calls.made.every((call) => call.method === 'GET')).toBe(true);
  });

  it('says so when nothing is waiting, when there are more, and when it could not be read', async () => {
    server.items = [];
    const first = mount();
    expect(await within(await open()).findByText('No work order is waiting for somebody.')).toBeTruthy();
    first.unmount();

    server.items = [suggestion()];
    server.more = true;
    const second = mount();
    const card = await open();
    expect((await within(card).findByRole('link', { name: 'All of them on Work orders' })).getAttribute('href')).toBe('/work-orders');
    second.unmount();

    server.fail = true;
    mount();
    expect((await within(await open()).findByRole('alert')).textContent).toContain('could not be read just now');
  });

  it('points the map to a suggestion when it is clicked -- anywhere on it, or its button -- and asks the server nothing for that', async () => {
    mount(true);
    const card = await open();
    const item = (await within(card).findByText('12 Sample St')).closest('li')!;
    expect(item.getAttribute('aria-current')).toBeNull();

    fireEvent.click(within(item).getByText('The kitchen tap drips.'));
    expect(picks.made).toEqual(['insp-1']);
    expect(item.getAttribute('aria-current')).toBe('true');
    expect(within(item).getByRole('button', { name: 'Show on the map' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(item).getByRole('button', { name: 'Show on the map' }));
    expect(picks.made).toEqual(['insp-1', 'insp-1']);
    expect(calls.made).toHaveLength(1);
    // "Open the work order" opens its popup and does not pick; nor does a click inside the popup.
    fireEvent.click(within(item).getByRole('button', { name: 'Open the work order' }));
    const popup = await visitPopup();
    fireEvent.click(popup.getByText('Location'));
    expect(picks.made).toHaveLength(2);
  });

  it('opens the work order in the visit popup, beside the card, where it was a link that left the Schedule', async () => {
    mount(true);
    const card = await open();
    const item = (await within(card).findByText('12 Sample St')).closest('li')!;
    // Nothing of the visit is read while the popup is closed.
    expect(calls.made).toHaveLength(1);
    expect(within(item).queryByRole('link', { name: 'Open the work order' })).toBeNull();

    fireEvent.click(within(item).getByRole('button', { name: 'Open the work order' }));
    const popup = await visitPopup();
    // Jobber's layout, as an Unscheduled card's popup: the title, Visit, Completed, Details, Team, Location, Start.
    expect(await popup.findByText('12 Sample St - Maintenance - #9001')).toBeTruthy();
    expect(popup.getByText('Visit')).toBeTruthy();
    expect(popup.getByText('Completed')).toBeTruthy();
    expect(await popup.findByText('The kitchen tap drips under the sink.')).toBeTruthy();
    expect(popup.getByRole('link', { name: 'Job #90210' })).toBeTruthy();
    // Who Jobber has on its unscheduled visit of the same work order.
    expect(await popup.findByText('Grace Poe')).toBeTruthy();
    // The matcher's pick, to act on from here.
    expect(popup.getByRole('button', { name: 'Assign as suggested' })).toBeTruthy();
    for (const name of ['Move', 'Close', 'More', 'Find a time', 'Edit', 'Details'])
      expect(popup.getByRole('button', { name })).toBeTruthy();
    // Our own server's reads, each once, and nothing but reads.
    expect(calls.made.map((call) => call.path).sort()).toEqual([
      '/api/v1/admin/inspections/insp-1',
      '/api/v1/admin/inspections/insp-1/work-order',
      '/api/v1/admin/integrations/jobber/unscheduled',
      '/api/v1/admin/work-order-matching/suggestions',
    ]);
    expect(calls.made.every((call) => call.method === 'GET')).toBe(true);

    // Details is the work order's window, over the Schedule; the popup is put away for it.
    fireEvent.click(popup.getByRole('button', { name: 'Details' }));
    expect(await screen.findByText('work order window for insp-1')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no "Assign as suggested" in the popup of one not approved yet', async () => {
    server.items = [suggestion({ approved: false })];
    mount();
    const card = await open();
    fireEvent.click(await within(card).findByRole('button', { name: 'Open the work order' }));
    const popup = await visitPopup();
    expect(popup.queryByRole('button', { name: 'Assign as suggested' })).toBeNull();
  });

  it('offers no "Show on the map" where there is no map to point', async () => {
    mount(false);
    const card = await open();
    await within(card).findByText('12 Sample St');
    expect(within(card).queryByRole('button', { name: 'Show on the map' })).toBeNull();
  });

  it('closes from its own cross, and reads nothing more once closed', async () => {
    mount();
    const card = await open();
    await within(card).findByText('12 Sample St');
    fireEvent.click(within(card).getByRole('button', { name: 'Close AI suggestions' }));
    expect(screen.queryByRole('region', { name: 'AI suggestions' })).toBeNull();
    expect(calls.made).toHaveLength(1);
  });
});

/** The office, 2026-12-16: "can we make it like able to drag? in ai suggestion and unscheduled section?". */
describe('a suggestion dragged onto the calendar', () => {
  const onSchedule = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <WaitingDragProvider>
          <AiSuggestionsCard onClose={() => {}} />
        </WaitingDragProvider>
      </QueryClientProvider>,
    );

  it('can be picked up on the Schedule -- one with nobody picked too -- and one not approved yet -- and picking it up asks the server nothing', async () => {
    server.items = [
      suggestion(),
      suggestion({ inspectionId: 'insp-2', property: '40 Stuck Rd', kind: 'NO_FIT', technician: null }),
      suggestion({ inspectionId: 'insp-3', property: '7 Unapproved Way', approved: false }),
    ];
    onSchedule();

    const cards = await screen.findAllByRole('listitem');
    const card = (address: string) => cards.find((entry) => entry.textContent?.includes(address))!;
    expect(card('12 Sample St').getAttribute('draggable')).toBe('true');
    expect(card('40 Stuck Rd').getAttribute('draggable')).toBe('true');
    // The office, 2026-12-16: "doesnt matter if approve or not". It stays tagged.
    expect(card('7 Unapproved Way').getAttribute('draggable')).toBe('true');
    expect(within(card('7 Unapproved Way')).getByText('Not approved')).toBeTruthy();
    expect(screen.getByText(/Drag one onto a technician/)).toBeTruthy();

    fireEvent.dragStart(card('12 Sample St'), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    expect(calls.made).toEqual([{ path: '/api/v1/admin/work-order-matching/suggestions', method: 'GET' }]);
  });

  it('stays where it is anywhere else: with no calendar to drop it on, nothing is assigned from the card', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /AI suggestions/ }));

    expect((await screen.findByRole('listitem')).getAttribute('draggable')).toBeNull();
    expect(screen.getByText(/Nothing is assigned from here/)).toBeTruthy();
  });
});
