import type { JobberDayRow, JobberScheduleEdits, JobberVisitEditable } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleEditsContext } from '@/lib/jobber-visit-changes';

import { JobberVisitPopup, VisitWindows, type VisitWindow } from './jobber-visit-popup';

/**
 * The Schedule's visit windows once they change something (2026-12-01): the
 * team picker, Completed, Edit visit. Each is one request to this app's own
 * API for one visit, made on a click -- nothing here reaches Jobber or a map
 * provider, and with the switch off nothing is asked at all.
 */

const JOBBER = '/api/v1/admin/integrations/jobber';
const calls = vi.hoisted(() => ({ made: [] as Array<{ path: string; method: string; body: unknown }> }));
const server = vi.hoisted(() => ({ editable: null as unknown, refuse: null as string | null }));

vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET';
    calls.made.push({ path, method, body: init.body ? JSON.parse(init.body) : undefined });
    if (method !== 'GET' && server.refuse) throw new Error(server.refuse);
    if (path.endsWith('/day/people'))
      return [
        { jobberUserId: 'u-ada', name: 'Ada Lane', email: 'ada@example.test' },
        { jobberUserId: 'u-ben', name: 'Ben Sample', email: 'ben@example.test' },
        { jobberUserId: 'u-cy', name: 'Cy Placeholder', email: null },
      ];
    if (path.endsWith('/editable')) return server.editable;
    return {};
  },
}));
vi.mock('@/lib/queries', () => ({
  useJobberVisitDetails: () => ({ isPending: false, isError: false, data: undefined }),
}));

const editable = (over: Partial<JobberVisitEditable> = {}): JobberVisitEditable => ({
  jobberVisitId: 'v-1',
  title: '12 Sample St - Zone 1 - General Maintenance',
  instructions: 'The kitchen tap drips.',
  schedule: { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null },
  team: [{ jobberUserId: 'u-ada', name: 'Ada Lane', email: 'ada@example.test' }],
  completed: false,
  inspectionId: null,
  change: null,
  ...over,
});

const row = (over: Partial<JobberDayRow> = {}): JobberDayRow => ({
  key: 'work:v-1',
  inspectionId: null,
  jobberVisitId: 'v-1',
  property: '12 Sample St',
  inspectionType: null,
  status: null,
  technicianId: 't-ada',
  here: null,
  jobber: {
    startAt: null,
    technician: 'Ada Lane',
    title: '12 Sample St - Zone 1 - General Maintenance',
    completed: false,
    jobNumber: '100',
    details: 'The kitchen tap drips.',
    address: '12 Sample St, Springfield, TX 77000',
  },
  state: 'MATCHES',
  differences: [],
  waitingToSend: false,
  importNote: null,
  jobberWork: true,
  ...over,
});

/** The popup with its two windows beside it, as a card on the calendar draws them. */
function PopupAndWindows({ visit }: { visit: JobberDayRow }) {
  const [shown, setShown] = useState<VisitWindow | null>(null);
  return (
    <>
      <JobberVisitPopup
        date="2026-12-01"
        done={false}
        onClose={() => undefined}
        onHandle={() => undefined}
        onWindow={setShown}
        row={visit}
        team={['Ada Lane']}
        time={null}
      />
      <VisitWindows date="2026-12-01" onShown={setShown} row={visit} shown={shown} />
    </>
  );
}

function mount(mode: JobberScheduleEdits, visit: JobberDayRow = row()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ScheduleEditsContext.Provider value={mode}>
        <PopupAndWindows visit={visit} />
      </ScheduleEditsContext.Provider>
    </QueryClientProvider>,
  );
}

/** The popup once it has read who is on the visit: until then its team buttons wait. */
const ready = async () => {
  await screen.findByRole('button', { name: 'Remove Ada Lane' });
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Remove Ada Lane' }) as HTMLButtonElement).disabled).toBe(false),
  );
  return screen.getByRole('button', { name: 'Remove Ada Lane' });
};

const writes = () => calls.made.filter((call) => call.method !== 'GET');

beforeEach(() => {
  calls.made = [];
  server.editable = editable();
  server.refuse = null;
});

describe('with the switch off', () => {
  it('asks the server nothing, and its buttons say where it is done for now', async () => {
    mount('off');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ada Lane' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    expect(screen.getByRole('status').textContent).toContain('Do it in Jobber for now');
    expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull();
    expect(calls.made).toEqual([]);
  });
});

describe('in test', () => {
  it('reads the visit once, and takes a person off with the whole team that is left', async () => {
    server.editable = editable({
      team: [
        { jobberUserId: 'u-ada', name: 'Ada Lane', email: null },
        { jobberUserId: 'u-ben', name: 'Ben Sample', email: null },
      ],
    });
    mount('test');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ben Sample' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: `${JOBBER}/day/visits/v-1/team`,
      method: 'PUT',
      body: { jobberUserIds: ['u-ada'] },
    });
    expect(screen.queryByText(/Do it in Jobber for now/)).toBeNull();
  });

  it("opens Jobber's team list from the +: search, a tick on who is there, Select All and Clear", async () => {
    mount('test');
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Add a technician' }));
    const list = await screen.findByRole('listbox', { name: 'People' });
    await within(list).findByText('Ben Sample');
    expect(within(list).getByRole('option', { name: /Ada Lane/ }).getAttribute('aria-selected')).toBe('true');
    expect(within(list).getByRole('option', { name: /Ben Sample/ }).getAttribute('aria-selected')).toBe('false');

    fireEvent.change(screen.getByRole('textbox', { name: 'Search people' }), { target: { value: 'ben' } });
    expect(within(list).queryByText('Cy Placeholder')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: /Ben Sample/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ jobberUserIds: ['u-ada', 'u-ben'] });

    fireEvent.change(screen.getByRole('textbox', { name: 'Search people' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select All' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]?.body).toEqual({ jobberUserIds: ['u-ada', 'u-ben', 'u-cy'] });

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(writes()).toHaveLength(3));
    expect(writes()[2]?.body).toEqual({ jobberUserIds: [] });
    // The people are read once however often the list is used.
    expect(calls.made.filter((call) => call.path.endsWith('/day/people'))).toHaveLength(1);
  });

  it('ticks Completed with one request', async () => {
    mount('test');
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: `${JOBBER}/day/visits/v-1/complete`, method: 'POST', body: { completed: true } });
  });

  it('says a test change is only here, and takes it back with "Use Jobber’s"', async () => {
    const change = { mode: 'test', kinds: ['TEAM', 'DETAILS'], status: 'PENDING', error: null, deleted: false } as const;
    server.editable = editable({ change: { ...change, kinds: [...change.kinds] } });
    mount('test', row({ change: { ...change, kinds: [...change.kinds] } }));
    const note = await screen.findByText(/saved in this app only, not sent to Jobber/);
    expect(within(note).queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(within(note).getByRole('button', { name: 'Use Jobber’s' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      `DELETE ${JOBBER}/day/visits/v-1/changes/TEAM`,
      `DELETE ${JOBBER}/day/visits/v-1/changes/DETAILS`,
    ]);
  });

  it('shows why a change was refused', async () => {
    server.refuse = 'Somebody chosen is not a person Jobber has put on a visit.';
    mount('test');
    fireEvent.click(await ready());
    expect((await screen.findByRole('alert')).textContent).toContain('not a person Jobber has put on a visit');
  });
});

describe('Edit visit', () => {
  const open = async (mode: JobberScheduleEdits = 'test') => {
    mount(mode);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const window_ = await screen.findByRole('dialog', { name: 'Edit visit' });
    await within(window_).findByLabelText('Title');
    return window_;
  };

  it("is laid out as Jobber's, with what is not here yet marked as coming next", async () => {
    const window_ = await open();
    expect((within(window_).getByLabelText('Title') as HTMLInputElement).value).toBe(
      '12 Sample St - Zone 1 - General Maintenance',
    );
    expect((within(window_).getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('The kitchen tap drips.');
    for (const heading of ['Job details', 'Schedule', 'Team', 'Checklists', 'Line items'])
      expect(within(window_).getByRole('heading', { name: heading })).toBeTruthy();
    expect(within(window_).getByRole('checkbox', { name: 'Anytime' }).getAttribute('aria-checked')).toBe('true');
    expect((within(window_).getByLabelText('Start time') as HTMLInputElement).disabled).toBe(true);
    expect(within(window_).getAllByText(/Coming next/).length).toBeGreaterThanOrEqual(4);
    for (const name of ['Delete', 'Cancel', 'Save']) expect(within(window_).getByRole('button', { name })).toBeTruthy();
    expect(within(window_).getByRole('note').textContent).toContain('Nothing is sent to Jobber');
  });

  it('saves only what was changed', async () => {
    const window_ = await open();
    fireEvent.change(within(window_).getByLabelText('Title'), { target: { value: 'A new title' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: `${JOBBER}/day/visits/v-1/details`,
      method: 'PUT',
      body: { title: 'A new title', instructions: 'The kitchen tap drips.' },
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull());
  });

  it('saves nothing when nothing was changed', async () => {
    const window_ = await open();
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull());
    expect(writes()).toEqual([]);
  });

  it('gives a timed visit both times, and refuses an end not after the start without asking the server', async () => {
    const window_ = await open();
    fireEvent.click(within(window_).getByRole('checkbox', { name: 'Anytime' }));
    fireEvent.change(within(window_).getByLabelText('Start time'), { target: { value: '14:00' } });
    fireEvent.change(within(window_).getByLabelText('End time'), { target: { value: '13:00' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('The end time is not after the start time.');
    expect(writes()).toEqual([]);

    fireEvent.change(within(window_).getByLabelText('End time'), { target: { value: '15:30' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: `${JOBBER}/day/visits/v-1/schedule`,
      method: 'PUT',
      body: { startDate: '2026-12-01', endDate: '2026-12-01', startTime: '14:00', endTime: '15:30' },
    });
  });

  it('refuses an empty title here', async () => {
    const window_ = await open();
    fireEvent.change(within(window_).getByLabelText('Title'), { target: { value: '   ' } });
    fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
    expect((await within(window_).findByRole('alert')).textContent).toContain('A visit needs a title.');
    expect(writes()).toEqual([]);
  });

  it('deletes only after a confirmation that names the visit and says what happens in Jobber', async () => {
    const window_ = await open('live');
    fireEvent.click(within(window_).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete this visit?' });
    expect(confirm.textContent).toContain('12 Sample St - Zone 1 - General Maintenance');
    expect(confirm.textContent).toContain('deleted in Jobber too');
    expect(writes()).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete the visit' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ path: `${JOBBER}/day/visits/v-1`, method: 'DELETE', body: undefined });
  });

  // The office, 2026-12-21, with the Edit visit window: "for schedule later, i think when click, it should go to
  // unscheduled card section".
  describe('Schedule later', () => {
    const later = (window_: HTMLElement) => within(window_).getByRole('checkbox', { name: /Schedule later/ });

    it('takes the visit off its day with one request, and puts the days and times out of reach while ticked', async () => {
      const window_ = await open();
      expect(later(window_).getAttribute('aria-checked')).toBe('false');
      fireEvent.click(later(window_));
      expect(later(window_).getAttribute('aria-checked')).toBe('true');
      expect((within(window_).getByRole('checkbox', { name: 'Anytime' }) as HTMLButtonElement).disabled).toBe(true);
      // In test it only leaves the calendar here; live, the note names Unscheduled.
      expect(within(window_).getByRole('status').textContent).toContain('leaves the calendar');

      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]).toEqual({
        path: `${JOBBER}/day/visits/v-1/schedule`,
        method: 'PUT',
        body: { startDate: '2026-12-01', endDate: '2026-12-01', startTime: null, endTime: null, later: true },
      });
    });

    it('saves nothing for a tick taken back', async () => {
      const window_ = await open();
      fireEvent.click(later(window_));
      fireEvent.click(later(window_));
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit visit' })).toBeNull());
      expect(writes()).toHaveLength(0);
    });

    it('opens ticked on a visit Jobber has on no day, and unticked gives it the day shown', async () => {
      server.editable = editable({ schedule: { startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null, later: true } });
      const window_ = await open();
      expect(later(window_).getAttribute('aria-checked')).toBe('true');
      fireEvent.click(later(window_));
      fireEvent.click(within(window_).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(writes()[0]!.body).toEqual({ startDate: '2026-12-21', endDate: '2026-12-21', startTime: null, endTime: null });
    });

    it('is not offered for a visit that is an inspection here, and says why', async () => {
      server.editable = editable({ inspectionId: 'insp-1' });
      const window_ = await open();
      expect((later(window_) as HTMLButtonElement).disabled).toBe(true);
      expect(within(window_).getByText(/An inspection has to be on a day/)).toBeTruthy();
    });
  });

  it('offers no Delete for a visit that is an inspection here', async () => {
    server.editable = editable({ inspectionId: 'insp-1' });
    const window_ = await open();
    expect(within(window_).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(window_).getByText(/cancel it from the inspection’s page/)).toBeTruthy();
  });
});

describe('live', () => {
  it('says a change is on its way, and offers Retry once Jobber has refused it', async () => {
    const refused = { mode: 'live', kinds: ['SCHEDULE'], status: 'FAILED', error: 'Jobber rejected the change.', deleted: false } as const;
    server.editable = editable({ change: { ...refused, kinds: [...refused.kinds] } });
    mount('live', row({ change: { ...refused, kinds: [...refused.kinds] } }));
    const note = await screen.findByText(/Jobber has not taken the change/);
    fireEvent.click(within(note).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'POST', path: `${JOBBER}/day/visits/v-1/changes/SCHEDULE/retry` });
  });
});

describe('what it costs', () => {
  it('asks only this app’s own Jobber routes for the one visit, whatever is clicked', async () => {
    mount('test');
    fireEvent.click(await ready());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Completed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a technician' }));
    await screen.findByRole('listbox', { name: 'People' });
    await waitFor(() => expect(calls.made.length).toBeGreaterThanOrEqual(4));
    for (const call of calls.made) expect(call.path.startsWith(`${JOBBER}/day/`)).toBe(true);
  });
});
