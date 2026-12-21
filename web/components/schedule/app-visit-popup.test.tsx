import type { JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarVisit } from './calendar-visit';

/**
 * The popup of a visit only this app has (the office, 2026-12-21: "i want all
 * pop up to be the same we cant rely on jobber since we are trying to remove
 * it, the reason we are syncing because they are still using jobber now").
 * It is the popup a Jobber visit has, and what it changes is saved in this
 * app, through the requests the visit's own page already makes. Everything
 * here is invented.
 */

const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string | undefined; body: unknown }> }));
vi.mock('@/lib/api', () => ({
  queryString: () => '',
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    if (!init.method) return { team: [{ technicianId: 't-ada', name: 'Ada Lane' }, { technicianId: 't-zoe', name: 'Zoe Park' }] };
    sent.calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return {};
  },
}));
vi.mock('sonner', () => ({ toast: { success: () => undefined, error: () => undefined } }));

const row = (over: Partial<JobberDayRow> = {}): JobberDayRow => ({
  key: 'visit-1',
  inspectionId: 'visit-1',
  jobberVisitId: null,
  property: '12 Sample St',
  buildingId: 'b-1',
  inspectionType: 'MAINTENANCE',
  status: 'SCHEDULED',
  technicianId: 't-ada',
  here: { startAt: null, technician: 'Ada Lane', details: 'Water is not getting hot', address: '12 Sample St, Houston, TX 77002' },
  jobber: null,
  state: 'NOT_IN_JOBBER',
  differences: ['Not booked in Jobber'],
  waitingToSend: false,
  importNote: null,
  ...over,
});

const open = (visit: JobberDayRow) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CalendarVisit date="2026-12-21" row={visit} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /12 Sample St/ }));
  return screen.getByRole('dialog');
};

beforeEach(() => {
  sent.calls = [];
});

describe('the popup of a visit only this app has', () => {
  it('shows what this app knows of it: the notes under Details, and the whole address as its Location', () => {
    const popup = open(row());
    expect(within(popup).getByText('Water is not getting hot')).toBeInTheDocument();
    expect(within(popup).getByRole('heading', { name: 'Location' })).toBeInTheDocument();
    expect(within(popup).getByText('12 Sample St, Houston, TX 77002')).toBeInTheDocument();
    expect(within(popup).getByText('Ada Lane')).toBeInTheDocument();
    // Opening it changes nothing.
    expect(sent.calls).toEqual([]);
  });

  it('puts another technician on it from the +, as a reassignment saved here', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Add a technician' }));
    fireEvent.click(await screen.findByRole('button', { name: /Zoe Park/ }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/reassign',
      method: 'POST',
      body: { technicianId: 't-zoe', reason: 'Changed on the Schedule' },
    });
  });

  it('assigns, not reassigns, a visit nobody is on', async () => {
    const popup = open(row({ technicianId: null, here: { startAt: null, technician: null } }));
    expect(within(popup).getByText('Unassigned')).toBeInTheDocument();
    fireEvent.click(within(popup).getByRole('button', { name: 'Add a technician' }));
    fireEvent.click(await screen.findByRole('button', { name: /Ada Lane/ }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/assign', body: { technicianId: 't-ada' } });
  });

  it('takes the technician off with the ×', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Remove Ada Lane' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/unassign',
      body: { reason: 'Removed on the Schedule' },
    });
  });

  it('asks before Completed closes the visit, and sends nothing when that is cancelled', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('checkbox', { name: 'Completed' }));
    const asking = await screen.findByRole('alertdialog');
    expect(within(asking).getByText(/without the review/)).toBeInTheDocument();
    fireEvent.click(within(asking).getByRole('button', { name: 'Cancel' }));
    expect(sent.calls).toEqual([]);

    fireEvent.click(within(popup).getByRole('checkbox', { name: 'Completed' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Mark completed' }));
    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({
      path: '/api/v1/admin/inspections/visit-1/complete',
      body: { reason: 'Marked completed on the Schedule' },
    });
  });

  it('opens a completed visit again when Completed is unticked', async () => {
    const popup = open(row({ status: 'COMPLETED' }));
    const box = within(popup).getByRole('checkbox', { name: 'Completed' });
    expect(box).toBeChecked();
    fireEvent.click(box);

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toMatchObject({ path: '/api/v1/admin/inspections/visit-1/reopen', method: 'POST' });
  });

  it('saves a new day and new instructions from Edit, and only what was changed', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    const window = await screen.findByRole('dialog', { name: 'Edit visit' });
    expect(within(window).getByLabelText('Day')).toHaveValue('2026-12-21');
    fireEvent.change(within(window).getByLabelText('Instructions'), { target: { value: 'Water heater pilot is out' } });
    fireEvent.click(within(window).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sent.calls).toHaveLength(1));
    expect(sent.calls[0]).toEqual({
      path: '/api/v1/admin/inspections/visit-1',
      method: 'PATCH',
      body: { internalNotes: 'Water heater pilot is out' },
    });
  });

  it('sends nothing from Edit when nothing was changed', async () => {
    const popup = open(row());
    fireEvent.click(within(popup).getByRole('button', { name: 'Edit' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit visit' })).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull());
    expect(sent.calls).toEqual([]);
  });
});
