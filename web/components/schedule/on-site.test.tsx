import type { JobberDayRow, TechnicianPhone, TechnicianPosition } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lastSeenOf } from './column-last-seen';
import { OnSiteCardLine, OnSiteDay, OnSitePopupLine } from './on-site';

/**
 * The location timer and the map's "last seen", on the Schedule (the office,
 * 2026-12-29). Both are read from what the app already keeps: one read of the
 * day's timesheet however many cards the day has, and none for a day that has
 * not come or an account that may not read it. People and addresses invented.
 */

const asked = vi.hoisted(() => ({ paths: [] as string[], may: true }));
vi.mock('@/lib/api', () => ({
  api: async (path: string) => {
    asked.paths.push(path);
    return {
      date: '2026-11-04',
      totals: [],
      drives: [],
      visits: [
        {
          key: 'tech-a:b-1:2026-11-04',
          technicianId: 'tech-a',
          technician: 'Ada Lane',
          buildingId: 'b-1',
          inspectionId: 'insp-1',
          address: '12 Sample St',
          arrivedAt: '2026-11-04T15:14:00.000Z',
          leftAt: '2026-11-04T16:02:00.000Z',
          onsiteSeconds: 48 * 60,
          quietSeconds: 0,
          stays: 1,
          segmentIds: ['seg-1'],
          adjusted: false,
          addedByHand: false,
          jobs: [],
        },
      ],
    };
  },
}));
// The map's two reads, as the socket and the minute's fetch keep them: the same list until one changes.
const map = vi.hoisted(() => ({
  positions: [
    { technicianId: 'tech-live', latitude: 29.9, longitude: -95.5, recordedAt: new Date(Date.now() - 20_000).toISOString(), app: { connected: false, lastSeenAt: null } },
  ],
  phones: [] as unknown[],
}));
vi.mock('@/lib/queries', () => ({
  useTechnicianLocations: () => ({ data: map.positions }),
  useTechnicianPhones: () => ({ data: map.phones }),
}));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => asked.may }) }));

const row = (over: Partial<JobberDayRow> = {}) =>
  ({ key: 'insp-1', inspectionId: 'insp-1', buildingId: 'b-1', technicianId: 'tech-a', ...over }) as JobberDayRow;

const within = (children: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>);

beforeEach(() => {
  asked.paths = [];
  asked.may = true;
});

describe('the location timer on the Day view', () => {
  it('says on each card when its technician was at the property, from one read of the day', async () => {
    within(
      <OnSiteDay date="2026-11-04">
        <OnSiteCardLine row={row()} />
        <OnSiteCardLine row={row({ key: 'insp-2', inspectionId: 'insp-2' })} />
        <OnSiteCardLine row={row({ key: 'insp-3', buildingId: 'b-9' })} />
      </OnSiteDay>,
    );
    expect(await screen.findAllByText('On site 9:14 AM – 10:02 AM')).toHaveLength(2);
    expect(asked.paths).toEqual(['/api/v1/admin/time-tracking/timesheet?date=2026-11-04']);
  });

  it('says nothing on a card outside the Day view, and asks nothing', () => {
    const { container } = within(<OnSiteCardLine row={row()} />);
    expect(container.textContent).toBe('');
    expect(asked.paths).toEqual([]);
  });

  it('asks nothing for a day that has not come, or for an account that may not read the timesheet', () => {
    within(
      <OnSiteDay date="2999-01-01">
        <OnSiteCardLine row={row()} />
      </OnSiteDay>,
    );
    asked.may = false;
    within(
      <OnSiteDay date="2026-11-04">
        <OnSiteCardLine row={row()} />
      </OnSiteDay>,
    );
    expect(asked.paths).toEqual([]);
  });
});

describe('the location timer in a visit’s popup', () => {
  it('says when and how long', async () => {
    within(<OnSitePopupLine date="2026-11-04" row={row()} />);
    expect(await screen.findByText('On site 9:14 AM – 10:02 AM · 48 min')).toBeDefined();
  });

  it('says nothing for a visit nobody went to', async () => {
    const { container } = within(<OnSitePopupLine date="2026-11-04" row={row({ buildingId: 'b-9' })} />);
    await vi.waitFor(() => expect(asked.paths).toHaveLength(1));
    expect(container.textContent).toBe('');
  });
});

describe('last seen on a column', () => {
  // Tuesday 2026-12-08, 3:27 PM in Texas.
  const NOW = Date.parse('2026-12-08T21:27:00.000Z');
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const position = (technicianId: string, ageMs: number) =>
    ({ technicianId, latitude: 29.9, longitude: -95.5, recordedAt: ago(ageMs), app: { connected: false, lastSeenAt: null } }) as unknown as TechnicianPosition;
  const phone = (technicianId: string, app: Partial<TechnicianPhone['app']>) =>
    ({ technicianId, displayName: 'Amy Example', app: { connected: false, lastSeenAt: null, ...app }, tracking: null }) as TechnicianPhone;

  it('is what the Technician map says of the same phone', () => {
    const seen = lastSeenOf(
      [position('tech-live', 20_000), position('tech-gone', 5 * 60 * 60_000)],
      [phone('tech-open', { connected: true })],
      new Map(),
      NOW,
    );
    expect(seen.get('tech-live')).toMatchObject({ status: 'LIVE_STILL', chip: 'Live · not driving' });
    expect(seen.get('tech-gone')?.status).toBe('OFFLINE');
    expect(seen.get('tech-gone')?.detail).toMatch(/10:27 AM/);
    expect(seen.get('tech-open')).toMatchObject({ status: 'APP_OPEN', chip: 'App open, no location' });
  });

  it('is nothing for somebody the app has heard nothing from', () => {
    expect(lastSeenOf([], [], new Map(), NOW).get('tech-nobody')).toBeUndefined();
  });
});

describe('last seen, drawn on today’s columns', () => {
  it('shows the chip and when the phone was last heard from, and nothing when it is off', async () => {
    const { LastSeenToday, ColumnLastSeen } = await import('./column-last-seen');
    const { rerender } = within(
      <LastSeenToday enabled>
        <ColumnLastSeen technicianId="tech-live" />
      </LastSeenToday>,
    );
    expect(await screen.findByText('Live · not driving')).toBeDefined();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <LastSeenToday enabled={false}>
          <ColumnLastSeen technicianId="tech-live" />
        </LastSeenToday>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('Live · not driving')).toBeNull();
  });
});
