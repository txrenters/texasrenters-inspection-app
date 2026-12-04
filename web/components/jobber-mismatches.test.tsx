import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { JobberMismatch, JobberMismatchCheck } from '@texasrenters/shared';

import { JobberMismatches } from './jobber-mismatches';

/**
 * The Jobber page's "Out of step" tab (2026-12-04): the daily check's list of
 * work here and in Jobber that disagrees. Invented streets and people.
 */

const mismatch = (over: Partial<JobberMismatch> = {}): JobberMismatch => ({
  key: 'wo-1',
  date: '2026-12-03',
  state: 'DONE_IN_JOBBER',
  differences: ['Completed in Jobber, still open here'],
  property: '18 Lantern Row',
  inspectionId: 'wo-1',
  jobberVisitId: 'v-1',
  inspectionType: 'MAINTENANCE',
  workOrder: true,
  here: { startAt: null, technician: null },
  jobber: { startAt: null, technician: 'Moses R.', title: 'General Maintenance - #40001', completed: true },
  waitingToSend: false,
  since: '2026-12-01',
  ...over,
});

const check = (over: Partial<JobberMismatchCheck> = {}): JobberMismatchCheck => ({
  checkedAt: '2026-12-04T12:00:00.000Z',
  trigger: 'SCHEDULE',
  from: '2026-11-27',
  to: '2026-12-18',
  syncCompletedAt: '2026-12-04T11:55:06.000Z',
  syncStale: false,
  mismatches: [mismatch()],
  otherWork: 0,
  ...over,
});

function show(props: Partial<Parameters<typeof JobberMismatches>[0]> = {}) {
  const onCheck = vi.fn();
  render(
    <JobberMismatches
      canCheck
      check={check()}
      checkError={null}
      checking={false}
      onCheck={onCheck}
      {...props}
    />,
  );
  return { onCheck };
}

describe('the Out of step tab', () => {
  it('lists each difference with what differs, who each side has, and since when', () => {
    show();

    const table = screen.getByRole('table', { name: 'Work out of step with Jobber' });
    expect(table).toBeTruthy();
    expect(screen.getByText('Completed in Jobber, open here')).toBeTruthy();
    expect(screen.getByText('Completed in Jobber, still open here')).toBeTruthy();
    expect(screen.getByText('Work order')).toBeTruthy();
    expect(screen.getByText('Nobody')).toBeTruthy();
    expect(screen.getAllByText('Moses R.').length).toBeGreaterThan(0);
  });

  it('links the work to its page and the day to the Day view against Jobber', () => {
    show();

    expect(screen.getByRole('link', { name: '18 Lantern Row' }).getAttribute('href')).toBe('/inspections/wo-1');
    const day = screen.getAllByRole('link').find((link) => link.getAttribute('href')?.startsWith('/schedule'));
    expect(day?.getAttribute('href')).toBe('/schedule?mode=compare&view=day&date=2026-12-03');
  });

  it('says when everything matches, over which days', () => {
    show({ check: check({ mismatches: [] }) });

    expect(screen.getByText('Everything here matches Jobber')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('warns that a check made while the sync had stopped compares what Jobber said then', () => {
    show({ check: check({ syncStale: true }) });

    expect(screen.getByText(/The Jobber sync had not finished a run since/)).toBeTruthy();
  });

  it("counts Jobber's other work instead of listing it", () => {
    show({ check: check({ otherWork: 12 }) });

    expect(screen.getByText(/12 more visits in Jobber on these days are not an inspection here/)).toBeTruthy();
  });

  it('runs the check on Check now, and only for somebody who may', () => {
    const { onCheck } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('offers no Check now to somebody who may only read', () => {
    show({ canCheck: false });
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });

  it('says there is no check yet before the first morning', () => {
    const { onCheck } = show({ check: null });

    expect(screen.getByText('Not checked yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it('says why Check now failed', () => {
    show({ checkError: new Error('Request failed') });
    expect(screen.getByText('The check could not be run: Request failed')).toBeTruthy();
  });
});
