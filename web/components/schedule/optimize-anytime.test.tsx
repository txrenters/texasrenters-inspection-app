import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OptimizeAnytime, dayChip } from './optimize-anytime';

/**
 * Jobber's "Optimize anytime appointments" window on the Day view (the office, 2026-12-28, with Jobber's
 * own window: "then it auto optimize for the route"). Everything here is invented.
 */

const ADA = '30000000-0000-4000-8000-0000000000a1';
const ZOE = '30000000-0000-4000-8000-0000000000a2';
const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }>, reads: [] as string[], fail: false }));
const days = vi.hoisted(() => ({ byDate: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({
  queryString: (query: Record<string, string>) => `?date=${query.date}`,
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    if (!init.method) {
      sent.reads.push(path);
      return days.byDate[path.split('date=')[1] ?? ''] ?? { rows: [], otherWork: [], technicians: [], team: [], items: [] };
    }
    sent.calls.push({ path, body: init.body ? JSON.parse(init.body) : null });
    if (sent.fail) throw new Error('The server is away.');
    const { routes } = JSON.parse(init.body ?? '{}') as { routes: { technicianId: string; date: string }[] };
    return { routes: routes.map((route) => ({ ...route, inspectionIds: ['a', 'b', 'c'], placed: 3, unplaced: 0, meters: 1609.344, reused: false })) };
  },
}));
const toasts = vi.hoisted(() => ({ success: [] as unknown[][], error: [] as unknown[][] }));
vi.mock('sonner', () => ({ toast: { success: (...said: unknown[]) => toasts.success.push(said), error: (...said: unknown[]) => toasts.error.push(said) } }));

const visit = (id: string, technicianId: string, order: number | null = null): JobberDayRow => ({
  key: id,
  inspectionId: id,
  jobberVisitId: null,
  property: `${id} St`,
  inspectionType: 'MAINTENANCE',
  status: 'SCHEDULED',
  technicianId,
  here: { startAt: null, technician: 'Somebody', order },
  jobber: null,
  state: 'MATCHES',
  differences: [],
  waitingToSend: false,
  importNote: null,
});
const dayOf = (rows: JobberDayRow[]) => ({ rows, otherWork: [], technicians: [], team: [], items: [] }) as unknown as JobberDayComparison;
const people = [
  { id: ADA, name: 'Ada Lane' },
  { id: ZOE, name: 'Zoe Park' },
];
const shown = dayOf([visit('ada-2', ADA, 1), visit('ada-1', ADA, 0), visit('ada-3', ADA, 2), visit('zoe-1', ZOE)]);

function open(day: JobberDayComparison | undefined = shown) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OptimizeAnytime date="2026-12-28" day={day} people={people} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Optimize anytime appointments' }));
  return screen.getByRole('dialog', { name: 'Optimize anytime appointments' });
}
const pick = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Select Team Member' }));
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
};

beforeEach(() => {
  sent.calls = [];
  sent.reads = [];
  sent.fail = false;
  days.byDate = {};
  toasts.success = [];
  toasts.error = [];
});

describe('Optimize anytime appointments', () => {
  it('writes a day as Jobber’s window does', () => {
    expect(dayChip('2026-12-28')).toBe('Mon, 28 December');
  });

  it('opens on the day shown, with Jobber’s words, and Optimize off until somebody is picked', async () => {
    const window = open();
    expect(within(window).getByText('Optimizing reorders team member appointments within selected dates for more efficient routes.')).toBeInTheDocument();
    expect(within(window).getByText('Mon, 28 December')).toBeInTheDocument();
    expect(within(window).getByLabelText('Keep first appointment(s) as start of route(s)')).not.toBeChecked();
    expect(within(window).getByLabelText('Keep last appointment(s) as end of route(s)')).not.toBeChecked();
    expect(within(window).getByRole('button', { name: 'Optimize' })).toBeDisabled();
    await pick('Ada Lane');
    expect(within(window).getByRole('button', { name: 'Optimize' })).toBeEnabled();
    // With no date left there is nothing to put in order.
    fireEvent.click(within(window).getByRole('button', { name: 'Remove Mon, 28 December' }));
    expect(within(window).getByRole('button', { name: 'Optimize' })).toBeDisabled();
  });

  it('sends the person picked and the day in one request, says what was done, and closes', async () => {
    const window = open();
    await pick('Ada Lane');
    fireEvent.click(within(window).getByRole('button', { name: 'Optimize' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/schedule/route-order/optimize-many',
      body: { routes: [{ technicianId: ADA, date: '2026-12-28' }] },
    });
    // No end kept: the day is not read for it.
    expect(sent.reads).toEqual([]);
    await waitFor(() => expect(toasts.success[0]?.[0]).toBe('1 route is in order'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Optimize anytime appointments' })).toBeNull());
  });

  it('picks everybody with Select All, takes one off by their chip, and Clear empties the list', async () => {
    const window = open();
    fireEvent.click(within(window).getByRole('button', { name: 'Select Team Member' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select All' }));
    expect(within(window).getByRole('list', { name: 'Team members picked' }).textContent).toContain('Ada Lane');
    expect(within(window).getByRole('list', { name: 'Team members picked' }).textContent).toContain('Zoe Park');
    fireEvent.click(within(window).getByRole('button', { name: 'Remove Zoe Park' }));
    expect(within(window).getByRole('list', { name: 'Team members picked' }).textContent).not.toContain('Zoe Park');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(within(window).queryByRole('list', { name: 'Team members picked' })).toBeNull();
    expect(within(window).getByRole('button', { name: 'Optimize' })).toBeDisabled();
  });

  it('names the visit first and the visit last on the day shown when those are kept, without reading the day again', async () => {
    const window = open();
    fireEvent.click(within(window).getByRole('button', { name: 'Select Team Member' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select All' }));
    fireEvent.click(within(window).getByLabelText('Keep first appointment(s) as start of route(s)'));
    fireEvent.click(within(window).getByLabelText('Keep last appointment(s) as end of route(s)'));
    fireEvent.click(within(window).getByRole('button', { name: 'Optimize' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]?.body).toEqual({
      routes: [
        { technicianId: ADA, date: '2026-12-28', keepFirstId: 'ada-1', keepLastId: 'ada-3' },
        { technicianId: ZOE, date: '2026-12-28', keepFirstId: 'zoe-1', keepLastId: 'zoe-1' },
      ],
    });
    expect(sent.reads).toEqual([]);
  });

  it('reads another day picked, once, to know its first visit, and sends each day of each person', async () => {
    days.byDate['2026-12-29'] = dayOf([visit('tue-b', ADA, 1), visit('tue-a', ADA, 0)]);
    const window = open();
    await pick('Ada Lane');
    fireEvent.click(within(window).getByRole('button', { name: 'Select Dates' }));
    fireEvent.click(await screen.findByRole('button', { name: /December 29/ }));
    expect(within(window).getByText('Tue, 29 December')).toBeInTheDocument();
    fireEvent.click(within(window).getByLabelText('Keep first appointment(s) as start of route(s)'));
    fireEvent.click(within(window).getByRole('button', { name: 'Optimize' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]?.body).toEqual({
      routes: [
        { technicianId: ADA, date: '2026-12-28', keepFirstId: 'ada-1' },
        { technicianId: ADA, date: '2026-12-29', keepFirstId: 'tue-a' },
      ],
    });
    expect(sent.reads).toHaveLength(1);
    expect(sent.reads[0]).toContain('date=2026-12-29');
  });

  it('stays open and says why when the server does not answer', async () => {
    sent.fail = true;
    const window = open();
    await pick('Ada Lane');
    fireEvent.click(within(window).getByRole('button', { name: 'Optimize' }));
    await waitFor(() => expect(toasts.error[0]).toEqual(['The routes could not be put in order', { description: 'The server is away.' }]));
    expect(screen.getByRole('dialog', { name: 'Optimize anytime appointments' })).toBeInTheDocument();
    expect(within(window).getByRole('button', { name: 'Optimize' })).toBeEnabled();
  });

  it('opens fresh the next time: the day shown, and nobody picked', async () => {
    const window = open();
    await pick('Ada Lane');
    fireEvent.click(within(window).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Optimize anytime appointments' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Optimize anytime appointments' }));
    const again = screen.getByRole('dialog', { name: 'Optimize anytime appointments' });
    expect(within(again).queryByRole('list', { name: 'Team members picked' })).toBeNull();
    expect(within(again).getByText('Mon, 28 December')).toBeInTheDocument();
  });
});
