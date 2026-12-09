import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleShellProvider } from '@/components/console-shell-context';

import SchedulePage from './page';

/**
 * The Schedule (console-development): every visit beside Jobber, the
 * differences under the grid with a way down to them from the top, and the
 * reason a Jobber action is off said where it can be read.
 */

const url = vi.hoisted(() => ({
  state: { date: '2026-10-07', view: 'day' } as Record<string, string>,
  set: vi.fn(),
}));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [url.state, url.set] }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }), useAuth: () => ({ profile: { id: 'user-1' } }) }));
// The calendar's map is its own test's business.
vi.mock('@/components/schedule/schedule-map', () => ({ ScheduleMap: () => null }));
// The New job panel is the shell's; the calendar only asks it to open.
vi.mock('@/components/jobs/new-job-context', () => ({ useNewJob: () => () => undefined }));

const held = vi.hoisted(() => ({
  comparison: null as unknown,
  /** The work order "Create job" was pressed for, as its one read answers. */
  chosen: (() => ({ data: undefined })) as (id: string) => { data?: unknown; isError?: boolean },
}));
vi.mock('@/lib/queries', () => ({
  jobberDayQuery: (date: string) => ({
    queryKey: ['jobber-day', date],
    queryFn: async () => ({ ...(held.comparison as object), date }),
  }),
  useJobberDayAction: () => ({ mutate: vi.fn(), isPending: false }),
  useUnassignedCount: () => ({ data: 0 }),
  useJobberUnscheduled: () => ({ data: { visits: [], more: false, readAt: '' } }),
  useAssignSuggestedWorkOrder: () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false, isError: false }),
  useInspections: () => ({ isError: false, isLoading: false, data: { items: [] } }),
  useInspection: (id: string) => held.chosen(id),
}));

function row(over: Partial<JobberDayRow> = {}): JobberDayRow {
  return {
    key: 'insp-1',
    inspectionId: 'insp-1',
    jobberVisitId: 'v-1',
    property: '1 Any St',
    inspectionType: 'OCCUPIED',
    status: 'SCHEDULED',
    technicianId: 't-1',
    here: { startAt: '2026-10-07T18:00:00.000Z', technician: 'Amy W.' },
    jobber: { startAt: '2026-10-07T19:30:00.000Z', technician: 'Amy W.', title: 'Occupied Inspection', completed: false },
    state: 'TIME_DIFFERS',
    differences: ['Here 1:00 PM, Jobber 2:30 PM'],
    waitingToSend: false,
    importNote: null,
    ...over,
  };
}

function comparison(over: Partial<JobberDayComparison> = {}): Omit<JobberDayComparison, 'date'> {
  return {
    syncedAt: null,
    pushesEnabled: true,
    actionsEnabled: true,
    connected: true,
    technicians: [{ technicianId: 't-1', name: 'Amy Wilson', here: 1, inJobber: 1, done: 0, differences: 1 }],
    rows: [row()],
    otherWork: [],
    ...over,
  };
}

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SchedulePage />
    </QueryClientProvider>,
  );

beforeEach(() => {
  // The comparison, chosen in the address: the calendar opens first otherwise.
  url.state = { date: '2026-10-07', view: 'day', mode: 'compare' };
  url.set.mockReset();
  held.comparison = comparison();
});

describe('the Schedule', () => {
  it('points down to the differences from the top of the page', async () => {
    mount();

    const link = await screen.findByRole('link', { name: /1 difference/ });
    expect(link.getAttribute('href')).toBe('#schedule-differences');
    expect(document.getElementById('schedule-differences')).toBeTruthy();
  });

  it('says once, in words, that Jobber actions are off while sending to Jobber is switched off', async () => {
    held.comparison = comparison({ pushesEnabled: false });
    mount();

    expect(await screen.findByText('Sending changes to Jobber is switched off — make the change in Jobber.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send ours to Jobber' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says nothing about it while sending is on', async () => {
    mount();

    await screen.findByRole('link', { name: /1 difference/ });
    expect(screen.queryByText(/Sending changes to Jobber is switched off/)).toBeNull();
    expect(screen.queryByText(/not switched on yet/)).toBeNull();
  });

  /** JOBBER_DAY_ACTIONS_ENABLED (2026-10-10): off until one has been tried on a demo visit. */
  it("hides the buttons that send to Jobber until the Schedule's switch is on, and says so once", async () => {
    held.comparison = comparison({ actionsEnabled: false });
    mount();

    expect(
      await screen.findByText('Sending changes to Jobber from this page is not switched on yet — make the change in Jobber.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send ours to Jobber' })).toBeNull();
    expect(screen.getByRole('button', { name: "Take Jobber's" })).toBeTruthy();
  });

  it('writes a difference’s day as every scheduled day is written, with its weekday', async () => {
    mount();

    expect(await screen.findByText(/· Wed, Oct 7, 2026/)).toBeTruthy();
  });

  it('chooses the day or the week with the console’s one toggle', () => {
    mount();

    const view = screen.getByRole('group', { name: 'View' });
    expect(within(view).getByRole('button', { name: 'Day' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(view).getByRole('button', { name: 'Week' }));
    expect(url.set).toHaveBeenCalledWith({ view: 'week' });
  });

  it('keeps the technicians’ names in view while the week scrolls sideways', async () => {
    url.state = { date: '2026-10-07', view: 'week', mode: 'compare' };
    mount();

    const name = await screen.findByText('Amy Wilson');
    expect(name.parentElement!.className).toContain('sticky');
    expect(screen.getByText('Technician').parentElement!.className).toContain('sticky');
  });
});

describe('the two ways of reading it', () => {
  // Nothing chosen in the address: what opens is the default.
  beforeEach(() => {
    url.state = { date: '2026-10-07', view: 'day' };
  });
  const mountIn = (shell: 'classic' | 'jobber') =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConsoleShellProvider shell={shell}>
          <SchedulePage />
        </ConsoleShellProvider>
      </QueryClientProvider>,
    );
  const pressed = (name: string) =>
    within(screen.getByRole('group', { name: 'Schedule' })).getByRole('button', { name }).getAttribute('aria-pressed');

  /** The office, 2026-11-19: the calendar first in the classic console too; the comparison is a click away. */
  it('opens on the calendar in the classic console, with the comparison one click away', async () => {
    mountIn('classic');
    expect(await screen.findByRole('button', { name: 'October 2026, choose a day' })).toBeTruthy();
    expect(pressed('Calendar')).toBe('true');

    fireEvent.click(within(screen.getByRole('group', { name: 'Schedule' })).getByRole('button', { name: 'Against Jobber' }));
    expect(url.set).toHaveBeenCalledWith({ mode: 'compare' });
  });

  /** The office, 2026-11-04: the Jobber-style shell is for people who live in Jobber. */
  it('opens on the calendar in the Jobber-style shell, with the comparison one click away', async () => {
    mountIn('jobber');
    expect(await screen.findByRole('button', { name: 'October 2026, choose a day' })).toBeTruthy();
    expect(pressed('Calendar')).toBe('true');

    fireEvent.click(within(screen.getByRole('group', { name: 'Schedule' })).getByRole('button', { name: 'Against Jobber' }));
    expect(url.set).toHaveBeenCalledWith({ mode: 'compare' });
  });

  it('keeps a choice made in the address, whichever shell it is opened in', async () => {
    url.state = { date: '2026-10-07', view: 'day', mode: 'compare' };
    mountIn('jobber');
    expect(await screen.findByRole('link', { name: /1 difference/ })).toBeTruthy();
  });
});

/** The office, 2026-12-02: "he select day instead of week, but when he return again to schedule page it goes back to week". */
describe('the Schedule as it was left', () => {
  const open = (state: Record<string, string>) => {
    url.state = state;
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConsoleShellProvider shell="jobber">
          <SchedulePage />
        </ConsoleShellProvider>
      </QueryClientProvider>,
    );
  };
  const view = (name: string) => within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name });
  const stored = () => JSON.parse(window.localStorage.getItem('tr.schedule.v1:user-1') ?? '{}');

  it('opens on the week the first time, and on the view chosen last after that', () => {
    const first = open({ date: '2026-10-07' });
    expect(view('Week').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view('Day'));
    expect(url.set).toHaveBeenCalledWith({ view: 'day' });
    expect(stored().view).toBe('day');
    first.unmount();

    // Back from another page: nothing about the view in the address.
    open({});
    expect(view('Day').getAttribute('aria-pressed')).toBe('true');
  });

  it('follows a link that names a view, whatever was left', () => {
    window.localStorage.setItem('tr.schedule.v1:user-1', JSON.stringify({ view: 'day' }));
    open({ view: 'month' });
    expect(view('Month').getAttribute('aria-pressed')).toBe('true');
    // Following a link is not choosing: what was left is still there.
    expect(stored().view).toBe('day');
  });

  it('keeps the map on or off, and an address that says off is off', () => {
    const first = open({ date: '2026-10-07', view: 'day' });
    const map = () => screen.getByRole('button', { name: /map/i, pressed: false });
    fireEvent.click(map());
    expect(url.set).toHaveBeenCalledWith({ map: '1' });
    expect(stored().map).toBe(true);
    first.unmount();

    const back = open({ view: 'day' });
    expect(screen.getByRole('button', { name: /map/i, pressed: true })).toBeTruthy();
    back.unmount();

    open({ view: 'day', map: '0' });
    expect(screen.getByRole('button', { name: /map/i, pressed: false })).toBeTruthy();
  });

  it('does not keep the day: the address carries it, and nothing else does', () => {
    open({ date: '2026-10-07', view: 'day' });
    fireEvent.click(view('Week'));
    expect(Object.keys(stored()).sort()).toEqual(['hidden', 'map', 'view']);
  });
});

/** The office, 2026-12-03: "create a job button then it goes to calendar make it manual first". */
describe('a work order held for a job', () => {
  const open = (state: Record<string, string>) => {
    url.state = state;
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConsoleShellProvider shell="jobber">
          <SchedulePage />
        </ConsoleShellProvider>
      </QueryClientProvider>,
    );
  };
  const asked: string[] = [];
  beforeEach(() => {
    asked.length = 0;
    held.chosen = (id) => {
      asked.push(id);
      return id ? { data: { id, workOrderNumber: 44829, propertywareBuilding: { id: 'b-1', name: '409 Invented Creek Ln' } } } : { data: undefined };
    };
  });

  it('says which one and what to do, reads it by its id, and lets it go on Cancel', () => {
    open({ view: 'day', wo: 'insp-9' });
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Creating a job for work order #44829 · 409 Invented Creek Ln.');
    expect(banner.textContent).toContain("click an empty space in a technician's column");
    expect(banner.textContent).toContain('Nothing is made until you press Save');
    expect(asked.every((id) => id === 'insp-9')).toBe(true);

    fireEvent.click(within(banner).getByRole('button', { name: 'Cancel' }));
    expect(url.set).toHaveBeenCalledWith({ wo: '' });
  });

  it('says nothing, and asks for no work order, when none is held', () => {
    open({ view: 'day' });
    expect(screen.queryByText(/Creating a job for work order/)).toBeNull();
    // The hook is asked with no id, which reads nothing.
    expect(asked.every((id) => !id)).toBe(true);
  });

  it('says so when it cannot be read, and can still be let go', () => {
    held.chosen = () => ({ data: undefined, isError: true });
    open({ view: 'day', wo: 'gone' });
    expect(screen.getByRole('status').textContent).toContain('That work order could not be read.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(url.set).toHaveBeenCalledWith({ wo: '' });
  });
});
