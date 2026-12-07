import { QueryClient, QueryClientProvider, useQueries } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useJobberVisitDayDrop } from './jobber-visit-changes';
import { monthOf } from './schedule-calendar';

/**
 * A card dragged to another day on the Week view or the Month view
 * (2026-12-08). The Month view has every day of the month on screen, so what a
 * drop reads afterwards is counted here: the day it left and the day it landed
 * on, and none of the other twenty-eight.
 */

const sent = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  schedule: { startDate: '2026-11-04', endDate: '2026-11-04', startTime: null as string | null, endTime: null as string | null },
}));
vi.mock('@/lib/api', () => ({
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    sent.calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    if (path.endsWith('/editable'))
      return {
        jobberVisitId: 'v-9',
        title: '40 Jobber St - Zone 2',
        instructions: '',
        schedule: sent.schedule,
        team: [],
        completed: false,
        inspectionId: null,
        change: null,
      };
    return { queued: false };
  },
}));

const NOVEMBER = monthOf('2026-11-04').days;

/** The month on screen: a query a day, as the calendar holds them, and the drop. */
function mountMonth() {
  const read: string[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(
    () => {
      useQueries({
        queries: NOVEMBER.map((date) => ({
          queryKey: ['admin', 'jobber', 'day', date],
          queryFn: () => {
            read.push(date);
            return { date };
          },
        })),
      });
      return useJobberVisitDayDrop();
    },
    { wrapper },
  );
  return { hook, read };
}

beforeEach(() => {
  sent.calls = [];
  sent.schedule = { startDate: '2026-11-04', endDate: '2026-11-04', startTime: null, endTime: null };
});

describe('a card dropped on another day', () => {
  it('reads the visit once, writes its schedule once, and then reads the two days that changed', async () => {
    const { hook, read } = mountMonth();
    expect(NOVEMBER).toHaveLength(30);
    await waitFor(() => expect(read).toHaveLength(30));
    read.length = 0;

    await act(async () => {
      await hook.result.current.mutateAsync({ jobberVisitId: 'v-9', from: '2026-11-04', day: '2026-11-20' });
    });

    expect(sent.calls).toEqual([
      { path: '/api/v1/admin/integrations/jobber/day/visits/v-9/editable', method: 'GET', body: undefined },
      {
        path: '/api/v1/admin/integrations/jobber/day/visits/v-9/schedule',
        method: 'PUT',
        body: { startDate: '2026-11-20', endDate: '2026-11-20', startTime: null, endTime: null },
      },
    ]);
    // Read again before the drop is over, so the card is never seen back on its old day.
    expect([...read].sort()).toEqual(['2026-11-04', '2026-11-20']);
  });

  it('keeps the clock time where the day has no hours to drop on, and gives it up on an Anytime row', async () => {
    sent.schedule = { startDate: '2026-11-04', endDate: '2026-11-05', startTime: '09:00', endTime: '10:30' };
    const { hook } = mountMonth();
    // The Month view: no `start`.
    await act(async () => {
      await hook.result.current.mutateAsync({ jobberVisitId: 'v-9', from: '2026-11-04', day: '2026-11-20' });
    });
    expect(sent.calls.at(-1)!.body).toEqual({ startDate: '2026-11-20', endDate: '2026-11-21', startTime: '09:00', endTime: '10:30' });
    // The Week view's Anytime row.
    await act(async () => {
      await hook.result.current.mutateAsync({ jobberVisitId: 'v-9', from: '2026-11-04', day: '2026-11-06', start: null });
    });
    expect(sent.calls.at(-1)!.body).toEqual({ startDate: '2026-11-06', endDate: '2026-11-07', startTime: null, endTime: null });
  });

  it('writes nothing when the visit is already as the drop would leave it, and reads its one day', async () => {
    const { hook, read } = mountMonth();
    await waitFor(() => expect(read).toHaveLength(30));
    read.length = 0;
    // A stale card: the office had already moved the visit to the day it is dropped on.
    sent.schedule = { startDate: '2026-11-20', endDate: '2026-11-20', startTime: null, endTime: null };
    await act(async () => {
      const changed = await hook.result.current.mutateAsync({ jobberVisitId: 'v-9', from: '2026-11-20', day: '2026-11-20', start: null });
      expect(changed).toEqual({ day: false, schedule: false });
    });
    expect(sent.calls.map((call) => call.method)).toEqual(['GET']);
    expect(read).toEqual(['2026-11-20']);
  });
});
