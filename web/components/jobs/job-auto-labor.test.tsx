import type { JobAutoLabor as JobAutoLaborData } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A job's labor from the automatic timesheet (the office, 2026-12-15:
 * "Automatic time first. If the phone was at the property that day, Labor
 * shows that: arrival, departure, hours inside"). One GET to this app, and
 * nothing else. People invented.
 */

const server = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string }>,
  labor: null as unknown,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string } = {}) => {
    server.calls.push({ path, method: init.method ?? 'GET' });
    return server.labor;
  },
}));

const { JobAutoLabor } = await import('./job-auto-labor');

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <JobAutoLabor inspectionId="job-1" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  server.calls = [];
  server.labor = {
    rows: [
      {
        technicianId: 't1',
        technician: 'Ada Lane',
        date: '2026-12-15',
        // 12:02 PM to 4:12 PM in Texas.
        arrivedAt: '2026-12-15T18:02:00.000Z',
        leftAt: '2026-12-15T22:12:00.000Z',
        seconds: 4 * 3600 + 9 * 60,
        quietSeconds: 0,
        corrected: false,
      },
    ],
    totalSeconds: 4 * 3600 + 9 * 60,
    sharedWithJobs: 0,
  } satisfies JobAutoLaborData;
});

describe("a job's labor, from the timesheet", () => {
  it('shows who was at the property, when they arrived and left, how long inside, and the total, from one read', async () => {
    mount();
    const table = await screen.findByRole('table', { name: 'Time at the property' });
    expect(within(table).getByText('Ada Lane')).toBeTruthy();
    expect(within(table).getByText('12:02 PM – 4:12 PM')).toBeTruthy();
    expect(within(table).getAllByText('4 hr 9 min')).toHaveLength(2);
    expect(screen.getByRole('note').textContent).toContain("inside the property's circle");
    expect(server.calls).toEqual([{ path: '/api/v1/admin/time-tracking/jobs/job-1/labor', method: 'GET' }]);
  });

  it('says so when another job shares the stay, and marks a time the office corrected', async () => {
    const data = server.labor as JobAutoLaborData;
    server.labor = { ...data, rows: [{ ...data.rows[0]!, corrected: true }], sharedWithJobs: 1 };
    mount();
    expect(await screen.findByText(/corrected by the office/)).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Another job was at this property the same day');
  });

  it('says how the time gets here for a job nobody has been at yet', async () => {
    server.labor = { rows: [], totalSeconds: 0, sharedWithJobs: 0 };
    mount();
    expect((await screen.findByTestId('no-auto-labor')).textContent).toContain('while their shift is on');
  });
});
