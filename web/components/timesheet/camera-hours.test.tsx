import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CameraHours, CameraMatching, CameraShift, TimesheetWeek } from '@texasrenters/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TimesheetPage from '@/app/(admin)/timesheet/page';
import { ConsoleShellProvider } from '@/components/console-shell-context';

/**
 * The body cameras' shifts beside the timesheet (2026-12-30), read through the
 * page itself: what is pinned is that the timesheet's own hours are never
 * touched by it, and what counts as far apart.
 */

const requests = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: requests.api }));
const permissions = vi.hoisted(() => ({ held: new Set<string>() }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => permissions.held.has(key) }) }));

/** Wednesday morning in Texas; the page is read for the Tuesday. */
const NOW = new Date('2026-12-30T15:05:00.000Z');
const at = (time: string, day = '2026-12-29') => new Date(`${day}T${time}:00.000-06:00`).toISOString();
const HOUR = 3_600;

const total = (technicianId: string, technician: string, totalSeconds: number) => ({ technicianId, technician, onsiteSeconds: totalSeconds, drivingSeconds: 0, generalSeconds: 0, stopSeconds: 0, totalSeconds, quietSeconds: 0 });
const visit = (technicianId: string, technician: string, from: string, to: string) => ({
  key: `${technicianId}:${from}`,
  technicianId,
  technician,
  buildingId: 'b-1',
  inspectionId: null,
  address: '1902 Mockup Dr',
  arrivedAt: at(from),
  leftAt: at(to),
  onsiteSeconds: 0,
  quietSeconds: 0,
  stays: 1,
  segmentIds: [],
  adjusted: false,
  addedByHand: false,
  jobs: [],
});
const SHEET = {
  date: '2026-12-29',
  totals: [
    total('t-1', 'Kyle Hart', 7 * HOUR + 50 * 60),
    total('t-2', 'Marco Reyes', 8 * HOUR + 22 * 60),
    total('t-3', 'Luis Ortega', 6 * HOUR + 5 * 60),
    total('t-4', 'Dana Whitfield', 5 * HOUR + 10 * 60),
  ],
  visits: [
    visit('t-1', 'Kyle Hart', '08:14', '10:00'),
    visit('t-1', 'Kyle Hart', '11:00', '16:04'),
    visit('t-2', 'Marco Reyes', '07:59', '16:21'),
    visit('t-3', 'Luis Ortega', '08:41', '14:46'),
    visit('t-4', 'Dana Whitfield', '09:20', '14:30'),
  ],
  stops: [],
  drives: [],
};

const shift = (technicianId: string | null, personName: string, cameraId: string, from: string, to: string | null, day = '2026-12-29'): CameraShift & { date: string } => ({
  id: `${cameraId}:${day}:${from}`,
  cameraId,
  cameraName: `Camera ${cameraId}`,
  personName,
  technicianId,
  startedAt: at(from, day),
  // A minute earlier it was off: the start was seen.
  startedAfter: new Date(Date.parse(at(from, day)) - 60_000).toISOString(),
  lastOnAt: to ? new Date(Date.parse(at(to, day)) - 60_000).toISOString() : NOW.toISOString(),
  endedAt: to ? at(to, day) : null,
  date: day,
});
const HOURS: CameraHours = {
  since: '2026-12-28',
  matchedTechnicianIds: ['t-1', 't-2', 't-3'],
  shifts: [
    shift('t-1', 'Kyle Hart', '01', '07:56', '16:25'),
    shift('t-2', 'Marco Reyes', '02', '07:51', '11:58'),
    shift('t-2', 'Marco Reyes', '02', '12:34', '16:24'),
    shift('t-3', 'Luis Ortega', '04', '08:36', '14:48'),
    shift(null, 'D Whitfield', '03', '09:15', '14:35'),
  ],
};
const MATCHING: CameraMatching = {
  toMatch: [{ holderKey: 'person:d whitfield', cameraName: 'Camera 03', personName: 'D Whitfield', suggestedTechnicianId: 't-4' }],
  technicians: [
    { id: 't-1', name: 'Kyle Hart' },
    { id: 't-4', name: 'Dana Whitfield' },
  ],
};

const worked = (day: string, from: string, to: string, minutes: number) => ({ [day]: { arrivedAt: at(from, day), leftAt: at(to, day), totalSeconds: minutes * 60 } });
const WEEK: TimesheetWeek = {
  days: ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
  technicians: [
    { technicianId: 't-1', technician: 'Kyle Hart', days: { ...worked('2026-12-28', '08:00', '16:00', 480), ...worked('2026-12-29', '08:14', '16:04', 470) } },
    { technicianId: 't-2', technician: 'Marco Reyes', days: { ...worked('2026-12-28', '08:00', '16:00', 480), ...worked('2026-12-29', '07:59', '16:21', 502) } },
  ],
};
const WEEK_HOURS: CameraHours = { ...HOURS, shifts: [...HOURS.shifts.slice(0, 3), shift('t-1', 'Kyle Hart', '01', '07:55', '16:03', '2026-12-28')] };

let answers: Record<string, unknown>;
const asked = (fragment: string) => requests.api.mock.calls.filter(([path]) => String(path).includes(fragment));

async function open(jobber = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConsoleShellProvider shell={jobber ? 'jobber' : 'classic'}>
        <TimesheetPage />
      </ConsoleShellProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'The day before' }));
  await screen.findByText('Tuesday, December 29');
}
const comparison = () => screen.findByRole('table', { name: 'Camera shift against the timesheet' });
const rowOf = (table: HTMLElement, name: string) => within(table).getByText(name).closest('tr')!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  window.HTMLElement.prototype.hasPointerCapture = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  permissions.held = new Set(['inspections:read', 'inspections:manage', 'cameras:read']);
  answers = { '/timesheet?': SHEET, '/timesheet/week': WEEK, 'span=day': HOURS, 'span=week': WEEK_HOURS, '/matching': MATCHING };
  requests.api.mockReset().mockImplementation((path: string) => {
    const answer = Object.entries(answers).find(([part]) => path.includes(part))?.[1];
    return answer instanceof Error ? Promise.reject(answer) : answer ? Promise.resolve(answer) : Promise.reject(new Error(`no answer for ${path}`));
  });
});
afterEach(() => vi.useRealTimers());

describe.each([
  ['classic', false],
  ['Jobber-style', true],
])('a day, in the %s layout', (_name, jobber) => {
  it('sets each camera beside the timesheet, and says where the difference comes from', async () => {
    await open(jobber);
    const table = await comparison();

    const kyle = within(rowOf(table, 'Kyle Hart'));
    expect(kyle.getByText('2 properties')).toBeInTheDocument();
    expect(kyle.getByText('8h 29m')).toBeInTheDocument();
    expect(kyle.getByText('7:56 AM to 4:25 PM')).toBeInTheDocument();
    expect(kyle.getByText('7h 50m')).toBeInTheDocument();
    expect(kyle.getByText('39m longer')).toHaveClass('text-warning');
    expect(kyle.getByText('18m before the first property, 21m after the last')).toBeInTheDocument();

    const marco = within(rowOf(table, 'Marco Reyes'));
    expect(marco.getByText('25m shorter')).toHaveClass('text-warning');
    expect(marco.getByText('36m camera break, 11m either side')).toBeInTheDocument();

    const luis = within(rowOf(table, 'Luis Ortega'));
    expect(luis.getByText('7m longer')).not.toHaveClass('text-warning');
    expect(luis.getByText('5m before, 2m after')).toBeInTheDocument();

    expect(within(rowOf(table, 'Dana Whitfield')).getByText('Camera not matched yet')).toBeInTheDocument();
    const everyone = within(rowOf(table, 'Everyone'));
    // Matched cameras only; the timesheet's own total as it was.
    expect(everyone.getByText('22h 38m')).toBeInTheDocument();
    expect(everyone.getByText('27h 27m')).toBeInTheDocument();
    expect(screen.getByText('Three matched cameras')).toBeInTheDocument();
  });
});

describe('a day', () => {
  it('asks once whose camera it is, with the likely one chosen and nothing done until Match', async () => {
    await open();
    expect(await screen.findByText('Camera 03, held by “D Whitfield” in Plix')).toBeInTheDocument();
    expect(screen.getByText('1 left')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Technician for Camera 03' })).toHaveTextContent('Dana Whitfield');
    expect(asked('/matching').filter(([, init]) => init?.method === 'POST')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Match' }));
    await waitFor(() => expect(requests.api).toHaveBeenCalledWith('/api/v1/admin/cameras/matching', { method: 'POST', body: JSON.stringify({ holderKey: 'person:d whitfield', technicianId: 't-4' }) }));
  });

  it('asks nothing about cameras for somebody who may not see them, and leaves the page as it was', async () => {
    permissions.held = new Set(['inspections:read']);
    await open();
    expect((await screen.findAllByText('Kyle Hart')).length).toBeGreaterThan(0);
    expect(asked('/cameras')).toHaveLength(0);
    expect(screen.queryByText('Camera shift')).not.toBeInTheDocument();
  });

  it('shows somebody who may not match cameras the hours, without the question', async () => {
    permissions.held = new Set(['inspections:read', 'cameras:read']);
    await open();
    await comparison();
    expect(asked('/matching')).toHaveLength(0);
  });

  it('says nothing of cameras before the first has been read', async () => {
    answers['span=day'] = { since: null, matchedTechnicianIds: [], shifts: [] };
    await open();
    await waitFor(() => expect(asked('span=day').length).toBeGreaterThan(1));
    expect((await screen.findAllByText('Kyle Hart')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Camera shift')).not.toBeInTheDocument();
    expect(asked('/matching')).toHaveLength(0);
  });

  it('says when shift times start, on a day from before them', async () => {
    answers['span=day'] = { ...HOURS, since: '2026-12-30', shifts: [] };
    await open();
    expect(await screen.findByText('Camera shift times start on Wednesday, December 30.')).toBeInTheDocument();
    expect(screen.queryByText('No camera shift')).not.toBeInTheDocument();
  });

  it('does not call a day far apart while the camera is still on', async () => {
    answers['span=day'] = { ...HOURS, shifts: [shift('t-1', 'Kyle Hart', '01', '07:56', null)] };
    await open();
    const kyle = within(rowOf(await comparison(), 'Kyle Hart'));
    expect(kyle.getByText('7:56 AM, still on')).toBeInTheDocument();
    expect(kyle.queryByText(/longer|shorter/)).not.toBeInTheDocument();
  });

  it('says when a camera that went quiet was last heard, not that it is still on: its hours stop there', async () => {
    answers['span=day'] = { ...HOURS, shifts: [{ ...shift('t-1', 'Kyle Hart', '01', '07:56', null), lastOnAt: at('11:07') }] };
    await open();
    const kyle = within(rowOf(await comparison(), 'Kyle Hart'));
    expect(kyle.getByText('7:56 AM, last heard 11:07 AM')).toBeInTheDocument();
    expect(kyle.getByText('3h 11m')).toBeInTheDocument();
    expect(kyle.queryByText(/still on|longer|shorter/)).not.toBeInTheDocument();
  });

  it('keeps the table’s sticky head off its first row: the panel is not the head’s scroll container', async () => {
    await open();
    const panel = (await comparison()).closest('section');
    expect(panel).toHaveClass('overflow-clip');
    expect(panel).not.toHaveClass('overflow-hidden');
  });

  it('does not call it far apart when the camera was already on at the first read there ever was', async () => {
    answers['span=day'] = { ...HOURS, shifts: [{ ...shift('t-1', 'Kyle Hart', '01', '12:00', '16:05'), startedAfter: null }] };
    await open();
    const kyle = within(rowOf(await comparison(), 'Kyle Hart'));
    expect(kyle.getByText('3h 45m shorter')).not.toHaveClass('text-warning');
    expect(kyle.getByText('It was already on when it was first read')).toBeInTheDocument();
  });

  it('shows somebody whose camera was on and who has no hours at all', async () => {
    answers['span=day'] = { ...HOURS, matchedTechnicianIds: ['t-9'], shifts: [shift('t-9', 'Priya Nair', '05', '10:00', '14:00')] };
    await open();
    expect(within(rowOf(await comparison(), 'Priya Nair')).getByText('No hours')).toBeInTheDocument();
  });

  it('still shows the hours when the cameras’ cannot be read', async () => {
    answers['span=day'] = new Error('Something went wrong.');
    await open();
    expect(await screen.findByText('The cameras’ shift times could not be read: Something went wrong.')).toBeInTheDocument();
    expect(screen.getByText('Hours by technician')).toBeInTheDocument();
  });
});

describe('a week', () => {
  const openWeek = async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    expect(await screen.findByText('December 27 to January 2')).toBeInTheDocument();
  };

  it('sets each day beside the camera, and the week beside the week', async () => {
    await openWeek();
    const table = await comparison();
    // The weekend is not drawn: nobody worked it.
    expect(within(table).getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['Technician', 'Mon 28', 'Tue 29', 'Wed 30', 'Thu 31', 'Fri 1', 'Week']);

    const kyle = within(rowOf(table, 'Kyle Hart'));
    expect(kyle.getByText('2 days worked')).toBeInTheDocument();
    expect(kyle.getByText('8m longer')).not.toHaveClass('text-warning');
    expect(kyle.getByText('39m longer')).toHaveClass('text-warning');
    // 16h 37m against 15h 50m: under an hour in the week.
    expect(kyle.getByText('16h 37m')).toBeInTheDocument();
    expect(kyle.getByText('Timesheet 15h 50m')).toBeInTheDocument();
    expect(kyle.getByText('47m longer')).not.toHaveClass('text-warning');

    // Marco worked Monday with no camera on: said, and counted against the week.
    const marco = within(rowOf(table, 'Marco Reyes'));
    expect(marco.getByText('No camera shift')).toHaveClass('text-warning');
    expect(marco.getByText('8h 25m shorter')).toHaveClass('text-warning');
    expect(screen.getByText('Marco Reyes, Monday')).toBeInTheDocument();
    expect(asked('span=week')[0]![0]).toContain('date=2026-12-27');
  });

  it('does not blame anybody for days before the cameras were read', async () => {
    answers['span=week'] = { ...WEEK_HOURS, since: '2026-12-29', shifts: WEEK_HOURS.shifts.filter((each) => each.date === '2026-12-29') };
    await openWeek();
    const marco = within(rowOf(await comparison(), 'Marco Reyes'));
    expect(marco.queryByText('No camera shift')).not.toBeInTheDocument();
    expect(marco.getByText('25m shorter, on the days with both')).not.toHaveClass('text-warning');
  });

  it('is the hours alone for somebody who may not see the cameras', async () => {
    permissions.held = new Set(['inspections:read']);
    await openWeek();
    const table = await screen.findByRole('table', { name: 'Hours by technician' });
    expect(within(rowOf(table, 'Kyle Hart')).getByText('Timesheet 15h 50m')).toBeInTheDocument();
    expect(within(table).queryByText(/longer|shorter|camera/)).not.toBeInTheDocument();
    expect(asked('/cameras')).toHaveLength(0);
  });

  it('steps a week at a time, and never past this one', async () => {
    await openWeek();
    expect(screen.getByRole('button', { name: 'The week after' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'The week before' }));
    expect(await screen.findByText('December 20 to 26')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(await screen.findByText('December 27 to January 2')).toBeInTheDocument();
  });
});
