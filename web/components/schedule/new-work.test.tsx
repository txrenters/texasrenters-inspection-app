import type { JobberDayComparison, JobberScheduleEdits, ScheduleDayItem } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleEditsContext } from '@/lib/jobber-visit-changes';
import { ITEM_TYPE, calendarRows, dayColumns, statusGroup, typeKeyOf } from '@/lib/schedule-calendar';

import { NewWorkGround } from './new-work-popover';
import { ScheduleItemPopup, durationWords } from './schedule-item-popup';

/**
 * A click on a person's empty ground on the Day view (2026-12-01): Jobber's
 * small window, with Job, Request, Task and Event. A task and an event are the
 * app's own records -- one request to this app when Save is pressed, none to
 * Jobber or a map provider -- and with the switch off the ground does nothing.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const ADA = '30000000-0000-4000-8000-000000000001';
const BEN = '30000000-0000-4000-8000-000000000002';
const calls = vi.hoisted(() => ({ made: [] as Array<{ path: string; method: string; body: any }> }));
const server = vi.hoisted(() => ({ refuse: null as string | null }));

vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET';
    calls.made.push({ path, method, body: init.body ? JSON.parse(init.body) : undefined });
    if (method !== 'GET' && server.refuse) throw new Error(server.refuse);
    if (path.endsWith('/day/assignees'))
      return [
        { technicianId: '30000000-0000-4000-8000-000000000001', name: 'Ada Lane' },
        { technicianId: '30000000-0000-4000-8000-000000000002', name: 'Ben Sample' },
      ];
    return {};
  },
}));

const writes = () => calls.made.filter((call) => call.method !== 'GET');
const newJob = vi.fn();

function mountGround(mode: JobberScheduleEdits, enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ScheduleEditsContext.Provider value={mode}>
        <NewWorkGround
          data-testid="ground"
          date="2026-12-01"
          enabled={enabled}
          onNewJob={newJob}
          technician={{ id: ADA, name: 'Ada Lane' }}
        >
          <button type="button">A visit card</button>
        </NewWorkGround>
      </ScheduleEditsContext.Provider>
    </QueryClientProvider>,
  );
}

const openOn = async (tab: 'Job' | 'Request' | 'Task' | 'Event') => {
  fireEvent.click(screen.getByTestId('ground'));
  const window_ = await screen.findByRole('dialog', { name: 'New work' });
  const trigger = within(window_).getByRole('tab', { name: tab });
  fireEvent.mouseDown(trigger);
  fireEvent.focus(trigger);
  await waitFor(() => expect(trigger.getAttribute('aria-selected')).toBe('true'));
  return window_;
};

beforeEach(() => {
  calls.made = [];
  server.refuse = null;
  newJob.mockClear();
});

describe('the ground of a column', () => {
  it('does nothing with the switch off, or for somebody who may not make work', () => {
    const off = mountGround('off');
    fireEvent.click(screen.getByTestId('ground'));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();
    off.unmount();
    mountGround('test', false);
    fireEvent.click(screen.getByTestId('ground'));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();
    expect(calls.made).toEqual([]);
  });

  it('opens Jobber’s four tabs on a click on empty space, and not on a click on a visit', async () => {
    mountGround('test');
    fireEvent.click(screen.getByRole('button', { name: 'A visit card' }));
    expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull();

    fireEvent.click(screen.getByTestId('ground'));
    const window_ = await screen.findByRole('dialog', { name: 'New work' });
    expect(within(window_).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Job', 'Request', 'Task', 'Event']);
    expect(within(window_).getByRole('tab', { name: 'Job' }).getAttribute('aria-selected')).toBe('true');
    // Opening it asks the server nothing.
    expect(calls.made).toEqual([]);
  });

  it('hands a job to the New job window, for the person and the day of the column', async () => {
    mountGround('test');
    const window_ = await openOn('Job');
    fireEvent.click(within(window_).getByRole('button', { name: 'New job' }));
    expect(newJob).toHaveBeenCalledWith('2026-12-01', ADA);
    expect(writes()).toEqual([]);
  });

  it('says requests are still to come', async () => {
    mountGround('test');
    const window_ = await openOn('Request');
    expect(window_.textContent).toContain('Make one in Jobber for now');
  });
});

describe('a task', () => {
  it('starts on the column’s person and day, Anytime, an hour, and saves with one request', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    expect(within(window_).getByText('Ada Lane')).toBeTruthy();
    expect(within(window_).getByRole('checkbox', { name: 'Anytime' }).getAttribute('aria-checked')).toBe('true');
    expect((within(window_).getByLabelText('Duration in hours') as HTMLInputElement).value).toBe('1');

    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Deliver the tall ladder' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Add Instructions' }));
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Instructions' }), { target: { value: 'To the north gate' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      path: `${JOBBER}/day/items`,
      method: 'POST',
      body: {
        kind: 'TASK',
        title: 'Deliver the tall ladder',
        details: 'To the north gate',
        date: '2026-12-01',
        startTime: null,
        durationHours: 1,
        technicianIds: [ADA],
      },
    });
    expect(writes()[0]?.body.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New work' })).toBeNull());
  });

  it('takes a time, a length and more people', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '14:30' } });
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '1.5' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Assign' }));
    const list = await screen.findByRole('listbox', { name: 'Technicians' });
    fireEvent.click(await within(list).findByRole('button', { name: /Ben Sample/ }));
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ startTime: '14:30', durationHours: 1.5, technicianIds: [ADA, BEN] });
  });

  it('refuses no title and no length here, without asking the server', async () => {
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('Give it a title.');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.change(within(window_).getByLabelText('Duration in hours'), { target: { value: '0' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(window_).getByRole('alert').textContent).toContain('How long, in hours.'));
    expect(writes()).toEqual([]);
  });

  it('keeps one key for the form, so a second Save after a refusal cannot make a second task', async () => {
    server.refuse = 'It could not be reached.';
    mountGround('test');
    const window_ = await openOn('Task');
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Pick up keys' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('It could not be reached.');
    server.refuse = null;
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]?.body.requestKey).toBe(writes()[0]?.body.requestKey);
  });
});

describe('an event', () => {
  it('has no Assign: it is for everyone', async () => {
    mountGround('test');
    const window_ = await openOn('Event');
    expect(within(window_).queryByRole('button', { name: 'Assign' })).toBeNull();
    expect(within(window_).getByRole('button', { name: 'Add Details' })).toBeTruthy();
    fireEvent.change(within(window_).getByRole('textbox', { name: 'Title' }), { target: { value: 'Team meeting' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ kind: 'EVENT', title: 'Team meeting', technicianIds: [] });
  });
});

/* ------------------------------------------------------------ on the day */

const item = (over: Partial<ScheduleDayItem> = {}): ScheduleDayItem => ({
  id: '50000000-0000-4000-8000-000000000001',
  kind: 'TASK',
  title: 'Deliver the tall ladder',
  details: 'To the north gate',
  date: '2026-12-01',
  startAt: null,
  durationMinutes: 90,
  team: [{ technicianId: BEN, name: 'Ben Sample' }],
  completed: false,
  mode: 'test',
  ...over,
});

const day = (items: ScheduleDayItem[]): JobberDayComparison => ({
  date: '2026-12-01',
  syncedAt: null,
  pushesEnabled: false,
  actionsEnabled: false,
  scheduleEdits: 'test',
  connected: true,
  technicians: [{ technicianId: ADA, name: 'Ada Lane', here: 1, inJobber: 1, done: 0, differences: 0 }],
  rows: [],
  otherWork: [],
  items,
});

describe('a task and an event on the calendar', () => {
  it('gives a task’s person a column, and puts the task in it', () => {
    const data = day([item()]);
    expect(dayColumns(data).map((column) => column.name)).toEqual(['Unassigned', 'Ada Lane', 'Ben Sample']);
    const [row] = calendarRows(data);
    expect(row).toMatchObject({ key: `item:${item().id}`, property: 'Deliver the tall ladder', technicianIds: [BEN] });
    expect(row?.jobber).toBeNull();
    expect(row?.inspectionId).toBeNull();
  });

  it('puts a task for nobody under Unassigned, and an event in every person’s column', () => {
    const data = day([item({ team: [] }), item({ id: 'e-1', kind: 'EVENT', title: 'Team meeting', team: [] }), item()]);
    const [nobody, event] = calendarRows(data);
    expect(nobody).toMatchObject({ technicianId: null, technicianIds: [] });
    expect(event?.technicianIds).toEqual([ADA, BEN]);
  });

  it('is to do until ticked, and is filed under its own entry in the Type filter', () => {
    const [open] = calendarRows(day([item()]));
    const [ticked] = calendarRows(day([item({ completed: true })]));
    expect(statusGroup(open!)).toBe('upcoming');
    expect(statusGroup(ticked!)).toBe('done');
    expect(typeKeyOf(open!)).toBe(ITEM_TYPE);
  });

  it('draws nothing for a day read before tasks existed', () => {
    const old: Partial<JobberDayComparison> = day([]);
    delete old.items;
    expect(calendarRows(old as JobberDayComparison)).toEqual([]);
  });
});

describe('a task’s popup', () => {
  const mountPopup = (shown: ScheduleDayItem) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <ScheduleItemPopup item={shown} onClose={onClose} />
      </QueryClientProvider>,
    );
    return onClose;
  };

  it('says what it is, who, when and how long, and that a test one is only here', () => {
    mountPopup(item());
    expect(screen.getByText('Task')).toBeTruthy();
    expect(screen.getByText('Ben Sample')).toBeTruthy();
    expect(screen.getByText('To the north gate')).toBeTruthy();
    expect(screen.getByText(/Anytime · 1.5 hours/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('saved in this app only');
    expect(durationWords(45)).toBe('45 minutes');
    expect(durationWords(60)).toBe('1 hour');
  });

  it('ticks it done with one request', async () => {
    mountPopup(item());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: `${JOBBER}/day/items/${item().id}/complete`, method: 'POST', body: { completed: true } });
  });

  it('deletes only after a confirmation that names it', async () => {
    const onClose = mountPopup(item());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete this task?' });
    expect(confirm.textContent).toContain('Deliver the tall ladder');
    expect(writes()).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ path: `${JOBBER}/day/items/${item().id}`, method: 'DELETE' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('has no Completed for an event', () => {
    mountPopup(item({ kind: 'EVENT', team: [] }));
    expect(screen.getByText('Event')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Completed' })).toBeNull();
  });
});
