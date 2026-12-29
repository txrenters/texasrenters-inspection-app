import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { CameraLiveView, ConsoleCamera } from '@texasrenters/shared';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { LiveView } from './live-view';

/**
 * Watching a camera live (2026-12-30). Live minutes are Plix's to count and
 * the office's to spend, so what is pinned is that a view is never left
 * running: closed, forgotten, refused or out of time, it stops.
 */

const calls = vi.hoisted(() => ({ startLiveView: vi.fn(), keepLiveView: vi.fn(), stopLiveView: vi.fn() }));
vi.mock('@/lib/cameras', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...calls }));
/** Stands in for the player: no browser here can show a stream. */
vi.mock('hls.js', () => ({ default: { isSupported: () => false } }));

const NOW = new Date('2026-12-30T19:42:00.000Z');
const CAMERA: ConsoleCamera = {
  id: 'c-1',
  name: 'Camera 01',
  holderKey: 'person:marco reyes',
  personName: 'Marco Reyes',
  technicianId: 't-1',
  onShift: true,
  silent: false,
  recording: false,
  recordingSince: null,
  charging: false,
  batteryLevel: 64,
  lastSeenAt: '2026-12-30T19:41:30.000Z',
};
const view = (endsInSeconds: number, over: Partial<CameraLiveView> = {}): CameraLiveView => ({
  viewId: 'v-1',
  streamUrl: 'https://stream.example/live.m3u8',
  keepEverySeconds: 30,
  endsAt: new Date(Date.now() + endsInSeconds * 1_000).toISOString(),
  endsInSeconds,
  ...over,
});

const onClose = vi.fn();
const tree = () => (
  <QueryClientProvider client={new QueryClient()}>
    <LiveView
      camera={CAMERA}
      commands={{ allowed: false, ask: vi.fn(), isAsked: () => false, question: null }}
      heardSecondsAgo={30}
      live={{ usedSeconds: 840, views: 3, people: 2, dailyMinutes: 120, viewMinutes: 10 }}
      onClose={onClose}
      shift={null}
    />
  </QueryClientProvider>
);
const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1_000));
const picture = () => fireEvent(document.querySelector('video')!, new Event('playing'));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  onClose.mockReset();
  calls.startLiveView.mockReset().mockImplementation(() => Promise.resolve(view(600)));
  calls.keepLiveView.mockReset().mockImplementation(() => Promise.resolve(view(600)));
  calls.stopLiveView.mockReset().mockResolvedValue({ stopped: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a live view', () => {
  it('says it is live only once there is a picture, and says when it will stop', async () => {
    render(tree());
    expect(screen.getByText('Asking the camera…')).toBeInTheDocument();
    await pass(0);
    expect(screen.getByText('Waiting for the picture…')).toBeInTheDocument();
    expect(screen.queryByText('Live')).not.toBeInTheDocument();

    picture();
    expect(screen.getByText('Live')).toBeInTheDocument();
    expect(screen.getByText('14 of 120 min')).toBeInTheDocument();
    expect(screen.getByText('This view stops at 1:52 PM unless you say you are still watching.')).toBeInTheDocument();
  });

  it('reports to the server in order, with what the player is doing', async () => {
    render(tree());
    await pass(0);
    picture();
    await pass(61);
    expect(calls.keepLiveView.mock.calls.map(([id, input]) => [id, input.playback.sequence, input.playback.state, input.stillWatching])).toEqual([
      ['v-1', 1, 'playing', undefined],
      ['v-1', 2, 'playing', undefined],
    ]);
  });

  it('asks whether anybody is still there, and goes on when they say so', async () => {
    calls.startLiveView.mockImplementation(() => Promise.resolve(view(40)));
    render(tree());
    await pass(0);
    picture();
    await pass(5);
    expect(screen.queryByText('Still watching Marco Reyes?')).not.toBeInTheDocument();
    await pass(6);
    expect(screen.getByText('Still watching Marco Reyes?')).toBeInTheDocument();
    expect(screen.getByText('The live view stops in 29 seconds.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keep watching' }));
    await pass(1);
    expect(calls.keepLiveView).toHaveBeenLastCalledWith('v-1', expect.objectContaining({ stillWatching: true }));
    expect(screen.queryByText('Still watching Marco Reyes?')).not.toBeInTheDocument();
    expect(calls.stopLiveView).not.toHaveBeenCalled();
  });

  it('stops by itself when nobody answers', async () => {
    calls.startLiveView.mockImplementation(() => Promise.resolve(view(40)));
    calls.keepLiveView.mockImplementation(() => Promise.resolve(view(10)));
    render(tree());
    await pass(0);
    picture();
    await pass(42);
    expect(calls.stopLiveView).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Nobody said they were still watching.');

    fireEvent.click(screen.getByRole('button', { name: 'Watch again' }));
    await pass(0);
    expect(calls.startLiveView).toHaveBeenCalledTimes(2);
  });

  it('gives up on a camera that sends no picture, rather than spend the day’s minutes waiting', async () => {
    render(tree());
    await pass(62);
    expect(screen.getByRole('alert')).toHaveTextContent('Marco Reyes’s camera did not answer');
    expect(screen.getByRole('alert')).toHaveTextContent('It was last heard at 1:41 PM with 64% battery.');
    expect(calls.stopLiveView).toHaveBeenCalledTimes(1);
  });

  it('stops when the window is closed', async () => {
    const { unmount } = render(tree());
    await pass(0);
    unmount();
    expect(calls.stopLiveView).toHaveBeenCalledTimes(1);
    expect(calls.stopLiveView).toHaveBeenCalledWith('v-1', expect.objectContaining({ state: 'closed' }));
    await pass(120);
    expect(calls.keepLiveView).not.toHaveBeenCalled();
  });

  it('stops when the tab goes', async () => {
    render(tree());
    await pass(0);
    window.dispatchEvent(new Event('pagehide'));
    expect(calls.stopLiveView).toHaveBeenCalledTimes(1);
  });

  it('stops a view that had not opened yet when it was closed', async () => {
    let answer: (value: CameraLiveView) => void = () => undefined;
    calls.startLiveView.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { unmount } = render(tree());
    unmount();
    expect(calls.stopLiveView).not.toHaveBeenCalled();
    await act(async () => answer(view(600)));
    expect(calls.stopLiveView).toHaveBeenCalledTimes(1);
  });

  it('leaves none running when React mounts it twice', async () => {
    let next = 0;
    calls.startLiveView.mockImplementation(() => Promise.resolve(view(600, { viewId: `v-${(next += 1)}` })));
    render(<StrictMode>{tree()}</StrictMode>);
    await pass(0);
    expect(calls.stopLiveView.mock.calls.map(([id]) => id)).toEqual(['v-1']);
  });

  it('says why when the server will not open one', async () => {
    calls.startLiveView.mockRejectedValue(new ApiError(409, 'LIVE_VIEW_USED_UP', 'All 120 minutes of live view are used for today.'));
    render(tree());
    await pass(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Live view is used up for today');
    expect(screen.queryByRole('button', { name: 'Watch again' })).not.toBeInTheDocument();
    expect(calls.stopLiveView).not.toHaveBeenCalled();
  });

  it('says to wait when Plix holds the next view back, and lets it be tried again', async () => {
    const message = 'Plix is not opening another live view yet, because an earlier one showed no picture. Try again in 4 minutes.';
    calls.startLiveView.mockRejectedValue(new ApiError(409, 'PLIX_LIVE_WAIT', message));
    render(tree());
    await pass(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Live view has to wait');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Watch again' })).toBeInTheDocument();
  });

  it('tries again through a lost connection, and gives up before Plix does', async () => {
    render(tree());
    await pass(0);
    picture();
    calls.keepLiveView.mockRejectedValue(new Error('Failed to fetch'));
    await pass(50);
    expect(calls.keepLiveView.mock.calls.length).toBeGreaterThan(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await pass(45);
    expect(screen.getByRole('alert')).toHaveTextContent('The connection was lost for too long.');
  });
});
