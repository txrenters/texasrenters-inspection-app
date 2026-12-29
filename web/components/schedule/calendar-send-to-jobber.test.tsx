import type { JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarVisit } from './calendar-visit';

/**
 * A work order with a technician and a day here and no visit in Jobber (the
 * office, 2026-12-18, shown one that read "Not booked in Jobber": "just sync to
 * jobber ... not booked in jobber should be not like that because we are
 * syncingn unless there is an sync error"). Its card says where the send
 * stands, with Jobber's reason when it was refused, and offers to send it.
 * Everything here is invented.
 */

const sent = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string | undefined }>, refuse: null as string | null }));
vi.mock('@/lib/api', () => ({
  queryString: () => '',
  api: async (path: string, init: { method?: string } = {}) => {
    // The tenant's contact and the codes for its Details (2026-12-21): a read as the card opens, not a change.
    if (!init.method && path.endsWith('/on-file')) return { tenants: [], access: [] };
// The day's timesheet, for when the technician was on site (2026-12-29): a read of this app's own, not a change.
    if (!init.method && path.includes('/time-tracking/timesheet')) return { visits: [] };
    sent.calls.push({ path, method: init.method });
    if (sent.refuse) throw new Error(sent.refuse);
    return { inspectionId: 'order-1', queued: true };
  },
}));
// Whether the timesheet may be read for the on-site line (2026-12-29): it may.
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }) }));
const toasts = vi.hoisted(() => ({ success: [] as string[], error: [] as string[] }));
vi.mock('sonner', () => ({
  toast: { success: (words: string) => toasts.success.push(words), error: (words: string) => toasts.error.push(words) },
}));

const row = (over: Partial<JobberDayRow> = {}): JobberDayRow => ({
  key: 'order-1',
  inspectionId: 'order-1',
  jobberVisitId: null,
  property: '12 Sample St',
  buildingId: 'b-1',
  inspectionType: 'MAINTENANCE',
  status: 'SCHEDULED',
  technicianId: 't-ada',
  here: { startAt: null, technician: 'Ada Lane' },
  jobber: null,
  state: 'NOT_IN_JOBBER',
  differences: ['Not booked in Jobber'],
  waitingToSend: false,
  importNote: null,
  ...over,
});

const open = (visit: JobberDayRow) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CalendarVisit date="2026-12-18" row={visit} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /12 Sample St/ }));
};

beforeEach(() => {
  sent.calls = [];
  sent.refuse = null;
  toasts.success = [];
  toasts.error = [];
});

describe('a work order’s card against Jobber', () => {
  it('says Jobber’s reason when the send was refused, and sends it again on a press: one request, to this app', async () => {
    open(row({ state: 'NOT_SENT_TO_JOBBER', differences: ['Not sent to Jobber: Jobber refused it: no such user'], canSendToJobber: true }));
    expect(screen.getByText('Not sent to Jobber')).toBeInTheDocument();
    expect(screen.getByText('Not sent to Jobber: Jobber refused it: no such user')).toBeInTheDocument();
    // Opening the card changes nothing.
    expect(sent.calls).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Send to Jobber' }));
    await waitFor(() => expect(toasts.success).toEqual(['Being sent to Jobber']));
    expect(sent.calls.filter((call) => call.method === 'POST')).toEqual([
      { path: '/api/v1/admin/work-order-matching/waiting/order-1/send-to-jobber', method: 'POST' },
    ]);
  });

  it('offers the send for one assigned before sends, and says the server’s reason when it cannot', async () => {
    sent.refuse = 'Sending to Jobber from the Schedule is switched off on this server.';
    open(row({ canSendToJobber: true }));
    expect(screen.getByText('Not booked in Jobber')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send to Jobber' }));
    await waitFor(() => expect(toasts.error).toEqual(['Sending to Jobber from the Schedule is switched off on this server.']));
  });

  it('says it is going to Jobber while it is on its way, with nothing to press', () => {
    open(row({ state: 'SENDING_TO_JOBBER', differences: ['Being sent to Jobber'], canSendToJobber: false }));
    expect(screen.getByText('Going to Jobber')).toBeInTheDocument();
    expect(screen.getByText('Being sent to Jobber')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Jobber' })).toBeNull();
  });

  it('offers nothing for a job with no Jobber job to send to', () => {
    open(row());
    expect(screen.getByText('Not booked in Jobber')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Jobber' })).toBeNull();
  });
});
