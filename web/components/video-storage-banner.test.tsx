import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { VideoStorageResponse } from '@texasrenters/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VideoStorageBanner } from './video-storage-banner';

/**
 * Cloudflare Stream's plan filled on 2026-12-04 and every room video was
 * refused; the office heard it from a technician. The console now says so on
 * every page, from 90% of the plan.
 */

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  api,
}));
const granted = vi.hoisted(() => ({ keys: new Set<string>(['inspections:read']) }));
vi.mock('@/lib/auth', () => ({
  usePermissions: () => ({ has: (key: string) => granted.keys.has(key) }),
}));

function usage(
  state: 'OK' | 'NEARLY_FULL' | 'FULL',
  minutesStored: number,
  minutesLimit: number | null = 1000,
): VideoStorageResponse {
  return {
    usage: { state, minutesStored, minutesLimit, videoCount: 372, checkedAt: '2026-12-04T16:10:00.000Z' },
  };
}

function renderBanner() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <VideoStorageBanner />
      <p>page</p>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.mockReset();
  granted.keys = new Set(['inspections:read']);
});

describe('VideoStorageBanner', () => {
  it('says storage is full, and that the phones keep the videos, once there is no room for a take', async () => {
    api.mockResolvedValue(usage('FULL', 1003));
    renderBanner();
    expect(await screen.findByText('Video storage is full')).toBeInTheDocument();
    expect(screen.getByText(/1,003 of 1,000 minutes of video stored/)).toBeInTheDocument();
    expect(screen.getByText(/Phones keep them and send them by themselves/)).toBeInTheDocument();
    expect(screen.getByText(/Do not delete old videos/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/api/v1/admin/video-storage', expect.anything());
  });

  it('warns before it is full', async () => {
    api.mockResolvedValue(usage('NEARLY_FULL', 925));
    renderBanner();
    expect(await screen.findByText('Video storage is nearly full')).toBeInTheDocument();
    expect(screen.getByText(/925 of 1,000 minutes/)).toBeInTheDocument();
  });

  it('shows nothing while there is room', async () => {
    api.mockResolvedValue(usage('OK', 400));
    renderBanner();
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.getByText('page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows nothing when Stream is not set up or did not answer', async () => {
    api.mockResolvedValueOnce({ usage: null });
    renderBanner();
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows nothing, and asks nothing, for someone who cannot read inspections', async () => {
    granted.keys = new Set();
    renderBanner();
    expect(screen.getByText('page')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
