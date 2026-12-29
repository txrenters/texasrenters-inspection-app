import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CameraMatching, CameraRecordingDay, CamerasDay, CameraShift, ConsoleCamera } from '@texasrenters/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CamerasPage from './page';

/**
 * The office's body cameras (2026-12-30). What is pinned is what the approved
 * canvas draws, what each permission shows, and that a button pressed only
 * ever says "asked": the page changes when the camera reports back.
 */

const requests = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: requests.api }));
const permissions = vi.hoisted(() => ({ held: new Set<string>() }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (key: string) => permissions.held.has(key) }) }));

/** 1:42 in the afternoon in Texas. */
const NOW = new Date('2026-12-30T19:42:00.000Z');
const at = (time: string, day = '2026-12-30') => new Date(`${day}T${time}:00.000-06:00`).toISOString();

const camera = (over: Partial<ConsoleCamera> & Pick<ConsoleCamera, 'id' | 'name'>): ConsoleCamera => ({
  holderKey: `camera:${over.id}`,
  personName: null,
  technicianId: null,
  onShift: false,
  silent: false,
  recording: false,
  recordingSince: null,
  charging: false,
  batteryLevel: 80,
  lastSeenAt: at('13:41'),
  ...over,
});
const shift = (over: Partial<CameraShift> & Pick<CameraShift, 'id' | 'cameraId'>): CameraShift => ({
  cameraName: 'Camera 01',
  personName: null,
  technicianId: null,
  startedAt: at('08:02'),
  startedAfter: at('08:01'),
  lastOnAt: at('13:41'),
  endedAt: null,
  ...over,
});

const MARCO = { personName: 'Marco Reyes', technicianId: 't-1' };
const DANA = { personName: 'Dana Whitfield', technicianId: 't-2' };
const LUIS = { personName: 'Luis Ortega', technicianId: 't-3' };

const day = (over: Partial<CamerasDay> = {}): CamerasDay => ({
  date: '2026-12-30',
  asOf: NOW.toISOString(),
  since: '2026-12-28',
  connection: { state: 'WORKING', lastReadAt: at('13:41'), problem: null },
  cameras: [
    camera({ id: 'c-1', name: 'Camera 01', holderKey: 'person:marco reyes', ...MARCO, onShift: true, recording: true, recordingSince: at('13:10'), batteryLevel: 64 }),
    camera({ id: 'c-2', name: 'Camera 02', holderKey: 'person:dana whitfield', ...DANA, onShift: true }),
    camera({ id: 'c-3', name: 'Camera 03', holderKey: 'person:luis ortega', ...LUIS, silent: true, batteryLevel: 6, lastSeenAt: at('12:47') }),
    camera({ id: 'c-4', name: 'Camera 04', charging: true, batteryLevel: 100 }),
  ],
  shifts: [
    shift({ id: 's-1', cameraId: 'c-1', ...MARCO }),
    shift({ id: 's-2', cameraId: 'c-2', cameraName: 'Camera 02', ...DANA, startedAt: at('07:58'), startedAfter: at('07:57'), lastOnAt: at('12:04'), endedAt: at('12:05') }),
    shift({ id: 's-3', cameraId: 'c-2', cameraName: 'Camera 02', ...DANA, startedAt: at('12:31'), startedAfter: at('12:30') }),
    shift({ id: 's-4', cameraId: 'c-3', cameraName: 'Camera 03', ...LUIS, startedAt: at('08:47'), startedAfter: at('08:46'), lastOnAt: at('12:47') }),
  ],
  live: { usedSeconds: 14 * 60, views: 3, people: 2, dailyMinutes: 120, viewMinutes: 10 },
  ...over,
});

const RECORDINGS: CameraRecordingDay = {
  date: '2026-12-30',
  recordings: [
    { id: 'r-1', cameraId: 'c-1', cameraName: 'Camera 01', personName: 'Marco Reyes', title: null, kind: 'RECORDING', startedAt: at('08:15'), endedAt: at('08:52'), plixUrl: 'https://app.plix.example/r-1' },
    { id: 'r-2', cameraId: 'c-2', cameraName: 'Camera 02', personName: 'Dana Whitfield', title: null, kind: 'RECORDING', startedAt: at('09:00'), endedAt: at('09:30'), plixUrl: null },
  ],
  more: false,
};
const MATCHING: CameraMatching = {
  toMatch: [{ holderKey: 'camera:c-4', cameraName: 'Camera 04', personName: null, suggestedTechnicianId: null }],
  technicians: [
    { id: 't-1', name: 'Marco Reyes' },
    { id: 't-9', name: 'Priya Nair' },
  ],
};

let answers: Record<string, unknown>;
const asked = (fragment: string) => requests.api.mock.calls.filter(([path]) => String(path).includes(fragment));

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CamerasPage />
    </QueryClientProvider>,
  );
}
/** The button that opens somebody's day: the one that says whether it is pressed. */
const who = (name: string) => screen.getAllByRole('button', { name: new RegExp(name) }).find((each) => each.hasAttribute('aria-pressed'))!;
const row = (name: string) => who(name).closest('tr')!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  window.HTMLElement.prototype.hasPointerCapture = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  permissions.held = new Set(['cameras:read', 'cameras:watch', 'cameras:control', 'inspections:manage']);
  answers = {
    'GET /day': day(),
    'GET /recordings': RECORDINGS,
    'GET /matching': MATCHING,
    'POST /command': { asked: true },
    'POST /matching': { ...MATCHING, toMatch: [] },
    'POST /recordings/play': { videoUrl: 'https://video.example/r-1.mp4', transcript: [{ at: 0, text: 'Good morning.' }, { at: 63, text: 'The filter is changed.' }] },
  };
  requests.api.mockReset().mockImplementation((path: string, init?: RequestInit) => {
    const key = Object.keys(answers)
      .filter((each) => {
        const [method, part] = each.split(' ') as [string, string];
        return method === (init?.method ?? 'GET') && path.includes(part);
      })
      .sort((left, right) => right.length - left.length)[0];
    const answer = key ? answers[key] : undefined;
    return answer instanceof Error ? Promise.reject(answer) : answer === undefined ? Promise.reject(new Error(`no answer for ${path}`)) : Promise.resolve(answer);
  });
});
afterEach(() => vi.useRealTimers());

describe('today', () => {
  it('draws everyone as the canvas does: recording, on shift, silent and off', async () => {
    open();
    expect(await screen.findByText('Read from Plix a minute ago')).toBeInTheDocument();

    expect(within(row('Marco Reyes')).getByText('Recording')).toBeInTheDocument();
    expect(within(row('Marco Reyes')).getByText('On shift since 8:02 AM')).toBeInTheDocument();
    expect(within(row('Dana Whitfield')).getByText('Since 12:31 PM')).toBeInTheDocument();
    expect(within(row('Luis Ortega')).getByText('Camera silent')).toBeInTheDocument();
    expect(within(row('Luis Ortega')).getByText('Last heard 12:47 PM, on shift')).toBeInTheDocument();
    // Counted to when it was last heard, not to now.
    expect(within(row('Luis Ortega')).getByText('4h')).toBeInTheDocument();
    expect(within(row('Nobody named in Plix')).getByText('No shift today')).toBeInTheDocument();
    expect(within(row('Nobody named in Plix')).getByText('None')).toBeInTheDocument();
    expect(within(row('Nobody named in Plix')).getByLabelText('Charging')).toBeInTheDocument();
  });

  it('counts the shift time of the day, breaks left out', async () => {
    open();
    // 8:02 to 1:41, 7:58 to 12:05, 12:31 to 1:41, 8:47 to 12:47.
    expect(await screen.findByText('14h 56m')).toBeInTheDocument();
    expect(screen.getByText('Three technicians')).toBeInTheDocument();
    expect(screen.getByText('of 4 cameras')).toBeInTheDocument();
    expect(screen.getByText('14 min')).toBeInTheDocument();
    expect(screen.getByText('of 120 min allowed a day')).toBeInTheDocument();
  });

  it('counts a shift left open overnight from midnight', async () => {
    answers['GET /day'] = day({ shifts: [shift({ id: 's-1', cameraId: 'c-1', ...MARCO, startedAt: at('22:00', '2026-12-29') })] });
    open();
    expect((await screen.findAllByText('13h 41m')).length).toBeGreaterThan(0);
  });

  it('opens on whoever is recording, with the recording still running and their finished ones', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Marco Reyes, today' })).toBeInTheDocument();
    const lines = screen.getByRole('table', { name: 'Marco Reyes’s shifts and recordings' });
    expect(within(lines).getByText('Still on')).toBeInTheDocument();
    expect(within(lines).getByText('Still recording')).toBeInTheDocument();
    expect(await within(lines).findByText('37m')).toBeInTheDocument();

    fireEvent.click(who('Dana Whitfield'));
    expect(screen.getByRole('heading', { name: 'Dana Whitfield, today' })).toBeInTheDocument();
  });

  it('says so when a camera stopped answering, and what its shift is counted to', async () => {
    open();
    await screen.findByText('Camera silent', { selector: 'td span' });
    fireEvent.click(who('Luis Ortega'));
    expect(screen.getByText('Luis Ortega’s camera did not answer.')).toBeInTheDocument();
    expect(screen.getByText(/It was last heard at 12:47 PM with 6% battery. Its shift is counted to 12:47 PM until it is heard again./)).toBeInTheDocument();
  });
});

describe('what each permission shows', () => {
  it('offers only the times to somebody who may read and nothing more', async () => {
    permissions.held = new Set(['cameras:read']);
    open();
    await screen.findByText('Read from Plix a minute ago');
    await screen.findByText('37m');
    expect(screen.queryByRole('button', { name: /Watch/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Play/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /shift/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /More for/ })).not.toBeInTheDocument();
  });

  it('lets go of watching once the day’s minutes are used, and says when it opens again', async () => {
    answers['GET /day'] = day({ live: { usedSeconds: 7_200, views: 12, people: 3, dailyMinutes: 120, viewMinutes: 10 } });
    open();
    expect(await screen.findByText('Live view is used up for today')).toBeInTheDocument();
    expect(screen.getByText('All 120 minutes are used. It opens again at midnight, Texas time. Shift times and recordings still work.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Watch Marco Reyes live' })).toBeDisabled();
  });
});

describe('asking a camera', () => {
  it('asks before ending a shift, and changes nothing until the camera reports back', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'End shift' }));
    const question = await screen.findByRole('alertdialog');
    expect(within(question).getByText('End Marco Reyes’s shift?')).toBeInTheDocument();
    expect(asked('/command')).toHaveLength(0);

    fireEvent.click(within(question).getByRole('button', { name: 'End shift' }));
    await waitFor(() => expect(asked('/c-1/command')).toHaveLength(1));
    expect(asked('/c-1/command')[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ command: 'END_SHIFT' }) });
    expect(await screen.findByRole('button', { name: 'Asked to end the shift…' })).toBeDisabled();
    expect(within(row('Marco Reyes')).getByText('Recording')).toBeInTheDocument();
  });

  it('leaves the shift alone when the answer is to keep it on', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'End shift' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep it on' }));
    expect(asked('/command')).toHaveLength(0);
  });

  it('gives the button back when Plix would not take it', async () => {
    answers['POST /command'] = new Error('Plix has not turned shifts on for this account.');
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop recording' }));
    await waitFor(() => expect(asked('/command')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop recording' })).toBeEnabled());
  });
});

describe('whose camera it is', () => {
  it('matches a camera Plix names nobody on', async () => {
    open();
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'More for Camera 04' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Match to a technician' }));
    const dialog = await screen.findByRole('dialog', { name: 'Whose camera is Camera 04?' });
    expect(await within(dialog).findByRole('button', { name: 'Match' })).toBeDisabled();

    fireEvent.keyDown(within(dialog).getByRole('combobox'), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'Priya Nair' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Match' }));
    await waitFor(() => expect(requests.api).toHaveBeenCalledWith('/api/v1/admin/cameras/matching', { method: 'POST', body: JSON.stringify({ holderKey: 'camera:c-4', technicianId: 't-9' }) }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('another day', () => {
  const PAST = day({
    date: '2026-12-29',
    shifts: [
      shift({ id: 's-1', cameraId: 'c-1', ...MARCO, startedAt: at('08:05', '2026-12-29'), startedAfter: at('08:04', '2026-12-29'), lastOnAt: at('13:05', '2026-12-29'), endedAt: at('13:39', '2026-12-29') }),
    ],
    live: { usedSeconds: 600, views: 1, people: 1, dailyMinutes: 120, viewMinutes: 10 },
  });
  const recordings: CameraRecordingDay = {
    ...RECORDINGS,
    date: '2026-12-29',
    recordings: [{ ...RECORDINGS.recordings[0]!, startedAt: at('09:00', '2026-12-29'), endedAt: at('09:45', '2026-12-29') }],
  };
  const goBack = async () => {
    await screen.findByText('Read from Plix a minute ago');
    answers['GET /day'] = PAST;
    answers['GET /recordings'] = recordings;
    fireEvent.click(screen.getByRole('button', { name: /previous|before/i }));
    await screen.findByRole('heading', { name: 'Everyone that day' });
  };

  it('lists only who wore one, and says when an end was not seen', async () => {
    open();
    await goBack();
    expect(screen.queryByText('Dana Whitfield')).not.toBeInTheDocument();
    expect(screen.getAllByText('Between 1:05 PM and 1:39 PM').length).toBeGreaterThan(0);
    expect(screen.getByText('counted to 1:05 PM')).toBeInTheDocument();
    // In the figure above and on the row.
    expect(await screen.findAllByText('1 recording')).toHaveLength(2);
    expect(screen.getByText('1 view, 1 person')).toBeInTheDocument();
  });

  it('asks Plix for a recording only when somebody presses play, and jumps by what was said', async () => {
    const play = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    open();
    await goBack();
    const button = await screen.findByRole('button', { name: 'Play the 9:00 AM recording' });
    expect(asked('/recordings/play')).toHaveLength(0);

    fireEvent.click(button);
    expect(await screen.findByText('The filter is changed.')).toBeInTheDocument();
    expect(asked('/recordings/play')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Open in Plix' })).toHaveAttribute('href', 'https://app.plix.example/r-1');

    fireEvent.click(screen.getByRole('button', { name: 'Go to 1:03' }));
    expect(document.querySelector('video')!.currentTime).toBe(63);
    expect(play).toHaveBeenCalled();
    play.mockRestore();
  });
});

describe('when the cameras cannot be read', () => {
  it('says what it is waiting for before there is a key, and asks for no recordings', async () => {
    answers['GET /day'] = day({ connection: { state: 'NOT_CONFIGURED', lastReadAt: null, problem: null }, cameras: [], shifts: [], since: null });
    open();
    expect(await screen.findByText('The cameras are not connected yet')).toBeInTheDocument();
    expect(asked('/recordings')).toHaveLength(0);
  });

  it('keeps the last facts on the page when Plix stops answering, and dates them', async () => {
    answers['GET /day'] = day({ connection: { state: 'FAILING', lastReadAt: at('13:05'), problem: 'Plix did not answer.' } });
    open();
    expect(await screen.findByText('Plix has not answered since 1:05 PM')).toBeInTheDocument();
    expect(screen.getByText('Plix did not answer. Everyone is shown as of 1:05 PM. The server asks again every minute.')).toBeInTheDocument();
    expect(row('Marco Reyes')).toBeInTheDocument();
  });

  it('still shows the shifts when only the recordings fail', async () => {
    answers['GET /recordings'] = new Error('Plix is busy.');
    open();
    expect(await screen.findByText('The recordings could not be read')).toBeInTheDocument();
    expect(row('Marco Reyes')).toBeInTheDocument();
  });
});
