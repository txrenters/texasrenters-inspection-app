import { fireEvent, render, screen } from '@testing-library/react';
import type { AdminInspection } from '@texasrenters/shared';
import { describe, expect, it, vi } from 'vitest';

import { JobHeadline, jobFacts } from './job-headline';

/**
 * What a job is, under its address (the office, 2026-11-06): the job type,
 * occupied or not, TBP or not. Everything invented.
 */

const job = (over: Partial<AdminInspection> = {}) =>
  ({
    id: 'insp-1',
    status: 'SCHEDULED',
    inspectionType: 'OCCUPIED',
    scheduledAt: '2026-11-06T00:00:00.000Z',
    assignments: [],
    tbpVisit: true,
    occupancy: 'OCCUPIED',
    quarter: 'Q4 2026',
    zone: '1',
    tbp: 'ENROLLED',
    jobberJobNumber: '20636',
    jobberVisitDetails: 'Filter Change: 20x30x1 + Pest Control + Occupied Inspection',
    propertywareUnit: null,
    ...over,
  }) as AdminInspection;

describe("a job's headline", () => {
  it('says TBP, occupied, the quarter, the zone and the job number, then what it is for', () => {
    render(<JobHeadline item={job()} />);
    expect(screen.getByTestId('job-facts').textContent).toBe('TBP·Occupied·Q4 2026·Zone 1·Job #20636');
    expect(screen.getByText('AC filter change + Pest control + Occupied inspection')).toBeInTheDocument();
  });

  it('says so when it is not TBP, and leaves out the quarter that only means something there', () => {
    expect(jobFacts(job({ tbpVisit: false, occupancy: 'VACANT', zone: null, jobberJobNumber: null }))).toEqual(['Not TBP', 'Vacant']);
  });

  it('names the unit of a job on one, and says nothing of occupancy it does not know', () => {
    const unit = { id: 'u1', name: 'Unit 2' } as AdminInspection['propertywareUnit'];
    expect(jobFacts(job({ occupancy: null, propertywareUnit: unit }))).toEqual(['TBP', 'Q4 2026', 'Zone 1', 'Job #20636', 'Unit 2']);
  });

  const building = (over: Partial<NonNullable<AdminInspection['propertywareBuilding']>> = {}) =>
    ({ id: 'b-1', name: '12 Elm Ct', addressLine1: '12 Elm Ct', city: 'Katy', state: 'TX', ...over }) as AdminInspection['propertywareBuilding'];

  it('adds the town the title leaves out', () => {
    expect(jobFacts(job({ propertywareBuilding: building() }))[0]).toBe('Katy, TX');
  });

  it('gives the whole address when the title is a name, not the street', () => {
    expect(jobFacts(job({ propertywareBuilding: building({ name: 'Oak Villas' }) }))[0]).toBe('12 Elm Ct, Katy, TX');
  });

  it('says nothing of a place it does not know', () => {
    const none = building({ addressLine1: null, city: null, state: null });
    expect(jobFacts(job({ propertywareBuilding: none }))[0]).toBe('TBP');
  });

  it('leaves TBP as the fact that stands out, wherever it falls', () => {
    render(<JobHeadline item={job({ propertywareBuilding: building() })} />);
    expect(screen.getByText('TBP').className).toContain('font-medium');
    expect(screen.getByText('Katy, TX').className).not.toContain('font-medium');
  });

  it('says occupancy is as of today, since a done job may have been lived in on the day', () => {
    render(<JobHeadline item={job()} />);
    expect(screen.getByText('Occupied')).toHaveAttribute('title', 'Today, from Propertyware');
  });

  it("warns when the tenant's enrolment disagrees with a TBP visit, and only then", () => {
    const { unmount } = render(<JobHeadline item={job({ tbp: 'NOT_ENROLLED' })} />);
    expect(screen.getByText('The tenant is not enrolled in TBP today.')).toBeInTheDocument();
    unmount();

    for (const over of [{ tbp: 'ENROLLED' }, { tbp: 'NOT_VERIFIED' }, { tbp: null }, { tbpVisit: false, tbp: 'NOT_ENROLLED' }] as const) {
      const { unmount: gone } = render(<JobHeadline item={job(over)} />);
      expect(screen.queryByText('The tenant is not enrolled in TBP today.')).not.toBeInTheDocument();
      gone();
    }
  });

  it("leads with the job it was booked in, as a link to the job page, and calls Jobber's number Jobber's (2026-11-20)", () => {
    render(<JobHeadline item={job({ job: { id: 'job-1', number: 'J-00042', title: 'Occupied + HVAC' } })} />);

    expect(screen.getByRole('link', { name: 'Job J-00042' })).toHaveAttribute('href', '/jobs/job-1');
    expect(screen.getByTestId('job-facts').textContent).toBe('Job J-00042·TBP·Occupied·Q4 2026·Zone 1·Jobber #20636');
  });

  it("shows the office's own title, with a pencil beside it for whoever may change it (2026-12-15)", () => {
    const onEditTitle = vi.fn();
    render(<JobHeadline item={job({ reportTitle: 'Occupied, unit B' })} onEditTitle={onEditTitle} />);
    expect(screen.getByText('Occupied, unit B')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change the title' }));
    expect(onEditTitle).toHaveBeenCalledOnce();
  });

  it('has no pencil for whoever may not change the title', () => {
    render(<JobHeadline item={job()} />);
    expect(screen.queryByRole('button', { name: 'Change the title' })).toBeNull();
  });
});
