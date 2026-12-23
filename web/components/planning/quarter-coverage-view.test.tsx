import type { CoverageVisit, QuarterCoverage, QuarterCoverageProperty } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { coverageCsv, daysLeftInQuarter, extraNotes, groupDetail, coverageCounts, nextStep } from './quarter-coverage';
import { QuarterCoverageView } from './quarter-coverage-view';

/**
 * The plan's Coverage tab (the office, 2026-11-20): every property in the
 * benefit package in one of four groups, with what to do next. Places invented.
 */

const csv = vi.hoisted(() => ({ downloadCsv: vi.fn() }));
vi.mock('@/lib/csv', async (importOriginal) => ({ ...(await importOriginal<object>()), downloadCsv: csv.downloadCsv }));

afterEach(() => csv.downloadCsv.mockReset());

const visit = (overrides: Partial<CoverageVisit> = {}): CoverageVisit => ({
  stopId: 'stop-1',
  inspectionId: 'insp-1',
  inspectionType: 'HVAC',
  scheduledOn: '2026-10-06',
  technician: 'Sam Tech',
  inspectionStatus: 'REVIEW_REQUIRED',
  finishedOn: '2026-10-06',
  stopStatus: 'PUBLISHED',
  bookedInJobber: true,
  fromJobber: false,
  previousLease: false,
  note: null,
  doneInJobber: null,
  jobberSend: null,
  ...overrides,
});

const property = (buildingId: string, overrides: Partial<QuarterCoverageProperty> = {}): QuarterCoverageProperty => ({
  buildingId,
  address: `${buildingId} Oak St`,
  city: 'Houston',
  zone: '2',
  leases: 1,
  firstOnReport: '2026-09-04T13:00:00.000Z',
  group: 'COMPLETED',
  detail: 'IN_REVIEW',
  visit: visit({ stopId: `stop-${buildingId}`, inspectionId: `insp-${buildingId}` }),
  previousLeaseOpen: 0,
  missingLeases: 0,
  missingLeaseAction: null,
  ...overrides,
});

const COVERAGE: QuarterCoverage = {
  planId: 'plan-1',
  quarterYear: 2026,
  quarterNumber: 4,
  today: '2026-11-20',
  properties: [
    property('1', { visit: visit({ previousLease: true, inspectionId: 'insp-1' }) }),
    // Visited for its old tenant; the new one has no visit.
    property('2', {
      detail: 'FINISHED',
      missingLeases: 1,
      missingLeaseAction: 'ADD',
      visit: visit({ inspectionStatus: 'COMPLETED', inspectionId: 'insp-2' }),
    }),
    property('3', {
      group: 'SCHEDULED',
      detail: 'PAST_DUE',
      visit: visit({ inspectionId: 'insp-3', inspectionStatus: 'SCHEDULED', scheduledOn: '2026-11-16', bookedInJobber: false }),
    }),
    property('4', {
      group: 'SCHEDULED',
      detail: 'UPCOMING',
      leases: 3,
      visit: visit({ inspectionId: 'insp-4', inspectionStatus: 'SCHEDULED', scheduledOn: '2026-12-01' }),
      previousLeaseOpen: 1,
    }),
    property('5', {
      group: 'NOT_SCHEDULED',
      detail: 'NO_DAY',
      city: 'Conroe',
      zone: '1',
      visit: visit({ stopId: 'stop-5', inspectionId: null, inspectionStatus: null, stopStatus: 'UNSCHEDULED', scheduledOn: null, technician: null }),
    }),
    property('6', {
      group: 'NONE',
      detail: 'NOT_PLANNED',
      visit: null,
      firstOnReport: '2026-10-20T13:00:00.000Z',
      zone: '3',
      missingLeases: 1,
      missingLeaseAction: 'ADD',
    }),
    property('7', {
      group: 'NONE',
      detail: 'EXCLUDED',
      visit: visit({ stopId: 'stop-7', inspectionId: null, inspectionStatus: null, stopStatus: 'EXCLUDED', scheduledOn: null, note: 'Its Jobber visit was deleted on 2026-11-12.' }),
    }),
  ],
  leftWithOpenVisit: [
    { buildingId: 'gone', address: '9 Gone Ct', city: 'Houston', visit: visit({ inspectionStatus: 'SCHEDULED', scheduledOn: '2026-11-25' }) },
  ],
  notSentToJobber: [],
};

const rows = () => screen.getAllByRole('row').slice(1);

describe('the quarter’s coverage tab', () => {
  it('counts the four groups, with their reasons, and how much of the package is visited', () => {
    render(<QuarterCoverageView coverage={COVERAGE} />);

    expect(screen.getByRole('status').textContent).toBe('7 properties are in the benefit package · 29% visited for Q4 2026 · 41 days left');
    expect(screen.getByText('1 in review · 1 finished')).toBeTruthy();
    expect(screen.getByText('1 past their day · 1 upcoming')).toBeTruthy();
    expect(screen.getByText('1 with no day')).toBeTruthy();
    expect(screen.getByText('1 not in the plan · 1 excluded')).toBeTruthy();
    expect(rows()).toHaveLength(7);
  });

  it('narrows the list to one group, and to what is searched', () => {
    render(<QuarterCoverageView coverage={COVERAGE} />);

    fireEvent.click(screen.getByRole('button', { name: /No Q4 2026 visit/ }));
    expect(rows().map((row) => within(row).getAllByRole('link')[0]!.textContent)).toEqual(['6 Oak St', '7 Oak St']);

    fireEvent.click(screen.getByRole('button', { name: /^All/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search properties' }), { target: { value: 'conroe zone 1' } });
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]!).getByText('On Jobber’s Unscheduled list: give it a day')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search properties' }), { target: { value: 'nowhere' } });
    expect(screen.getByText('No property here matches the search.')).toBeTruthy();
  });

  it('says what to do about each, and links to the visit, the plan or the Group maker', () => {
    const onOpenStop = vi.fn();
    render(<QuarterCoverageView coverage={COVERAGE} onOpenStop={onOpenStop} />);

    const [first, , late, units, noDay, joiner] = rows();
    expect(within(first!).getByText('Visited for the previous lease; waiting for the office’s review')).toBeTruthy();
    expect(within(late!).getByText('Never booked in Jobber, so the technician never saw it')).toBeTruthy();
    expect(within(late!).getByText('Past its day')).toBeTruthy();
    expect(within(late!).getByRole('link', { name: 'Open visit' }).getAttribute('href')).toBe('/inspections/insp-3');
    expect(within(units!).getByText('A visit for an ended lease still waiting in Jobber: cancel it · 3 enrolled leases')).toBeTruthy();

    fireEvent.click(within(noDay!).getByRole('button', { name: 'Open in the plan' }));
    expect(onOpenStop).toHaveBeenCalledWith('stop-5');
    expect(within(noDay!).queryByRole('link', { name: 'Open visit' })).toBeNull();

    expect(within(joiner!).getByText('On the tenant report since Oct 20, 2026, after the quarter was built')).toBeTruthy();
    // Nobody can add it here, so the Group maker is the way in.
    expect(within(joiner!).getByRole('link', { name: 'Find it a group' }).getAttribute('href')).toBe('/group-maker');
    expect(within(joiner!).getByRole('link', { name: '6 Oak St' }).getAttribute('href')).toBe('/properties/6');
    expect(screen.queryByRole('button', { name: 'Add to Q4 2026' })).toBeNull();
  });

  it('adds a property with no visit to the quarter, and says when one with a visit has a lease without', () => {
    const onAdd = vi.fn();
    const { rerender } = render(<QuarterCoverageView coverage={COVERAGE} onAdd={onAdd} />);

    const finished = rows()[1]!;
    expect(within(finished).getByText('Its current lease has no visit this quarter')).toBeTruthy();
    const joiner = rows()[5]!;
    expect(within(joiner).queryByRole('link', { name: 'Find it a group' })).toBeNull();
    fireEvent.click(within(joiner).getByRole('button', { name: 'Add to Q4 2026' }));
    expect(onAdd).toHaveBeenCalledWith('6');
    // Only where a lease has no stop: not the excluded one, whose lease has.
    expect(screen.getAllByRole('button', { name: 'Add to Q4 2026' })).toHaveLength(2);

    rerender(<QuarterCoverageView adding="6" coverage={COVERAGE} onAdd={onAdd} />);
    const busy = within(rows()[5]!).getByRole('button', { name: 'Adding…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves an ended lease’s waiting visit to the new lease rather than offering a second, and offers nothing beside one booked', () => {
    const onAdd = vi.fn();
    const onOpenStop = vi.fn();
    const carry = property('carry', {
      group: 'NOT_SCHEDULED',
      detail: 'NO_DAY',
      missingLeases: 1,
      missingLeaseAction: 'CARRY_OVER',
      visit: visit({ stopId: 'stop-old', inspectionId: null, inspectionStatus: null, stopStatus: 'UNSCHEDULED', scheduledOn: null, previousLease: true }),
    });
    const booked = property('booked', {
      group: 'SCHEDULED',
      detail: 'UPCOMING',
      missingLeases: 1,
      missingLeaseAction: 'ALREADY_BOOKED',
      visit: visit({ inspectionId: 'insp-old', inspectionStatus: 'SCHEDULED', scheduledOn: '2026-11-25', previousLease: true }),
    });
    render(<QuarterCoverageView coverage={{ ...COVERAGE, properties: [carry, booked] }} onAdd={onAdd} onOpenStop={onOpenStop} />);

    const [carried, alreadyBooked] = rows();
    expect(within(carried!).getByText('Planned for the previous lease, with no booking: move it to the new lease, then give it a day')).toBeTruthy();
    // Its window would give the old lease's visit a day.
    expect(within(carried!).queryByRole('button', { name: 'Open in the plan' })).toBeNull();
    expect(within(carried!).queryByRole('button', { name: 'Add to Q4 2026' })).toBeNull();
    fireEvent.click(within(carried!).getByRole('button', { name: 'Move to the new lease' }));
    expect(onAdd).toHaveBeenCalledWith('carry');

    expect(within(alreadyBooked!).getByText('Booked for the previous lease; its current lease has no visit of its own')).toBeTruthy();
    expect(within(alreadyBooked!).queryByRole('button', { name: /Add to|Move to/ })).toBeNull();
    expect(within(alreadyBooked!).getByRole('link', { name: 'Open visit' })).toBeTruthy();
  });

  it('warns of a property that left the package with its visit still booked', () => {
    render(<QuarterCoverageView coverage={COVERAGE} />);

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Left the package, still in Jobber (1)')).toBeTruthy();
    expect(within(alert).getByRole('link', { name: '9 Gone Ct' }).getAttribute('href')).toBe('/properties/gone');
    expect(alert.textContent).toContain('booked Wed, Nov 25');
  });

  /**
   * The Q1 2027 draft (2026-12-23): ten properties read "still in Jobber ...
   * booked Tue, Dec 22", with nothing published and so nothing there to cancel.
   */
  describe('a visit Jobber does not have', () => {
    const NOT_LINKED = 'This property is not linked to a Jobber property.';
    const TWO_LINKED = 'This property is linked to more than one Jobber property.';
    const unbooked = (overrides: Partial<CoverageVisit>) =>
      visit({ inspectionStatus: 'SCHEDULED', finishedOn: null, scheduledOn: '2026-12-01', bookedInJobber: false, ...overrides });
    const step = (detail: QuarterCoverageProperty['detail'], overrides: Partial<CoverageVisit>) =>
      nextStep(property('8', { group: 'SCHEDULED', detail, visit: unbooked(overrides) }));

    it('says on its row how its booking stands, and why it was refused', () => {
      expect(step('UPCOMING', {})).toBe('Not booked in Jobber yet');
      expect(step('UPCOMING', { jobberSend: { state: 'WAITING', reason: null } })).toBe('Waiting to be sent to Jobber');
      expect(step('UPCOMING', { jobberSend: { state: 'RETRYING', reason: NOT_LINKED } })).toBe(
        `Not in Jobber yet, and will be tried again: ${NOT_LINKED}`,
      );
      expect(step('UPCOMING', { jobberSend: { state: 'GAVE_UP', reason: TWO_LINKED } })).toBe(`Sending to Jobber stopped: ${TWO_LINKED}`);
      expect(step('UPCOMING', { jobberSend: { state: 'GAVE_UP', reason: null } })).toBe('Sending to Jobber stopped: no reason was kept');
    });

    it('says why, for one whose day has passed and one with no day', () => {
      expect(step('PAST_DUE', {})).toBe('Never booked in Jobber, so the technician never saw it');
      expect(step('PAST_DUE', { jobberSend: { state: 'GAVE_UP', reason: NOT_LINKED } })).toBe(
        `Its day has passed. Sending to Jobber stopped: ${NOT_LINKED}`,
      );
      const noDay = { inspectionId: null, inspectionStatus: null, stopStatus: 'UNSCHEDULED', scheduledOn: null };
      expect(step('NO_DAY', { ...noDay, jobberSend: { state: 'GAVE_UP', reason: NOT_LINKED } })).toBe(`Sending to Jobber stopped: ${NOT_LINKED}`);
      expect(step('NO_DAY', { ...noDay, jobberSend: { state: 'WAITING', reason: null } })).toBe('Waiting to be sent to Jobber');
      expect(step('NO_DAY', { ...noDay, previousLease: true, jobberSend: { state: 'GAVE_UP', reason: NOT_LINKED } })).toBe(
        `Planned for the previous lease, with no day. Sending to Jobber stopped: ${NOT_LINKED}`,
      );
    });

    it('does not call one made here "booked in Jobber" while Jobber does not have it', () => {
      const notes = (overrides: Partial<CoverageVisit>) => extraNotes(property('8', { visit: unbooked({ fromJobber: true, ...overrides }) }));
      expect(notes({ bookedInJobber: true })).toEqual(['Booked in Jobber, not by the plan']);
      expect(notes({ bookedInJobber: false })).toEqual(['Not made by the plan']);
    });

    it('lists the ones given up on above the table, two units of one property apart', () => {
      const entry = (stopId: string, scheduledOn: string | null, reason: string) => ({
        buildingId: '8',
        address: '8 Oak St',
        city: 'Houston',
        visit: unbooked({ stopId, scheduledOn, jobberSend: { state: 'GAVE_UP', reason } }),
      });
      render(
        <QuarterCoverageView
          coverage={{
            ...COVERAGE,
            leftWithOpenVisit: [],
            notSentToJobber: [entry('unit-1', '2026-12-01', NOT_LINKED), entry('unit-2', null, TWO_LINKED)],
          }}
        />,
      );

      const alert = screen.getByRole('alert');
      expect(within(alert).getByText('Sending to Jobber stopped (2)')).toBeTruthy();
      expect(within(alert).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        `8 Oak St · planned Tue, Dec 1 · ${NOT_LINKED}`,
        `8 Oak St · no day · ${TWO_LINKED}`,
      ]);
      // Jobber may hold a job, or the visit itself, from a try that failed part way.
      expect(alert.textContent).toContain('look for the job in Jobber');
      expect(alert.textContent).toContain('a day and a technician');
    });

    it('does not say "still in Jobber" of one that left the package before Jobber had it', () => {
      const left = (buildingId: string, overrides: Partial<CoverageVisit>) => ({
        buildingId,
        address: `${buildingId} Oak St`,
        city: 'Houston',
        visit: visit({ stopId: `stop-${buildingId}`, inspectionStatus: 'SCHEDULED', scheduledOn: '2026-12-01', ...overrides }),
      });
      render(
        <QuarterCoverageView
          coverage={{
            ...COVERAGE,
            leftWithOpenVisit: [
              left('1', {}),
              left('2', { bookedInJobber: false, jobberSend: { state: 'GAVE_UP', reason: NOT_LINKED } }),
              left('3', { bookedInJobber: false, jobberSend: { state: 'WAITING', reason: null } }),
            ],
          }}
        />,
      );

      const [inJobber, notSent] = screen.getAllByRole('alert');
      expect(within(inJobber!).getByText('Left the package, still in Jobber (1)')).toBeTruthy();
      expect(within(inJobber!).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['1 Oak St · booked Tue, Dec 1']);
      expect(within(notSent!).getByText('Left the package, sending to Jobber not finished (2)')).toBeTruthy();
      expect(within(notSent!).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        `2 Oak St · planned Tue, Dec 1 · Sending to Jobber stopped: ${NOT_LINKED}`,
        '3 Oak St · planned Tue, Dec 1 · Waiting to be sent to Jobber',
      ]);
    });

    it('says nothing above the table when Jobber took them all, or an older server does not say', () => {
      const { rerender } = render(<QuarterCoverageView coverage={{ ...COVERAGE, leftWithOpenVisit: [] }} />);
      expect(screen.queryByRole('alert')).toBeNull();

      const older: Partial<QuarterCoverage> = { ...COVERAGE, leftWithOpenVisit: [] };
      delete older.notSentToJobber;
      rerender(<QuarterCoverageView coverage={older as QuarterCoverage} />);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('carries the reason into the export', () => {
      const refused = property('8', {
        group: 'SCHEDULED',
        detail: 'UPCOMING',
        visit: unbooked({ jobberSend: { state: 'GAVE_UP', reason: TWO_LINKED } }),
      });
      expect(coverageCsv([refused], COVERAGE)).toContain(`Sending to Jobber stopped: ${TWO_LINKED}`);
    });
  });

  describe('a property that left the package with its visit only planned', () => {
    const planned = (overrides: Partial<CoverageVisit> = {}) =>
      visit({ inspectionId: null, inspectionStatus: null, finishedOn: null, bookedInJobber: false, stopStatus: 'PLANNED', scheduledOn: '2026-11-25', ...overrides });
    const left = (buildingId: string, leaverVisit: CoverageVisit) => ({ buildingId, address: `${buildingId} Gone Ct`, city: 'Houston', visit: leaverVisit });

    it('says it is planned, and that the plan has booked nothing in Jobber', () => {
      render(<QuarterCoverageView coverage={{ ...COVERAGE, leftWithOpenVisit: [left('1', planned()), left('2', planned({ stopStatus: 'BLOCKED', scheduledOn: null }))] }} />);

      const alert = screen.getByRole('alert');
      expect(within(alert).getByText('Left the package, not booked (2)')).toBeTruthy();
      expect(alert.textContent).toContain('this plan has booked nothing for them in Jobber');
      expect(alert.textContent).not.toContain('Cancel it');
      expect(within(alert).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['1 Gone Ct · planned Wed, Nov 25', '2 Gone Ct · no day yet']);
      expect(screen.queryByText(/still in Jobber/)).toBeNull();
    });

    it('is listed apart from the ones Jobber still has', () => {
      render(
        <QuarterCoverageView
          coverage={{
            ...COVERAGE,
            leftWithOpenVisit: [
              left('1', planned()),
              left('2', visit({ inspectionStatus: 'SCHEDULED', scheduledOn: '2026-11-26' })),
              // Sent with no day: on Jobber's list even before its number comes back.
              left('3', planned({ stopStatus: 'UNSCHEDULED', scheduledOn: null })),
            ],
          }}
        />,
      );

      const [inJobber, onlyPlanned] = screen.getAllByRole('alert');
      expect(within(inJobber!).getByText('Left the package, still in Jobber (2)')).toBeTruthy();
      expect(within(inJobber!).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
        '2 Gone Ct · booked Thu, Nov 26',
        '3 Gone Ct · on Jobber’s Unscheduled list',
      ]);
      expect(within(onlyPlanned!).getByText('Left the package, not booked (1)')).toBeTruthy();
    });
  });

  it('exports the rows shown as a spreadsheet', () => {
    render(<QuarterCoverageView coverage={COVERAGE} />);

    fireEvent.click(screen.getByRole('button', { name: /Not scheduled/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(csv.downloadCsv).toHaveBeenCalledTimes(1);
    const [name, text] = csv.downloadCsv.mock.calls[0]!;
    expect(name).toBe('q4-2026-coverage-not-scheduled.csv');
    expect((text as string).split('\r\n')).toEqual([
      'Group,Visit,Address,City,Zone,Type,Day,Technician,Booked in Jobber,Next step,Notes',
      'Not scheduled,No day,5 Oak St,Conroe,Zone 1,HVAC,,,Yes,On Jobber’s Unscheduled list: give it a day,',
    ]);
  });

  it('says so when no property is in the package', () => {
    render(<QuarterCoverageView coverage={{ ...COVERAGE, properties: [], leftWithOpenVisit: [] }} />);

    expect(screen.getByText('No property in the package')).toBeTruthy();
  });
});

describe('the coverage words', () => {
  it('lists only the reasons a group has', () => {
    const { details } = coverageCounts(COVERAGE.properties.slice(0, 2));

    expect(groupDetail('COMPLETED', details)).toBe('1 in review · 1 finished');
    expect(groupDetail('NONE', details)).toBeUndefined();
  });

  it('names when a property not in the plan joined', () => {
    expect(nextStep(COVERAGE.properties[5]!)).toBe('On the tenant report since Oct 20, 2026, after the quarter was built');
    expect(nextStep({ ...COVERAGE.properties[5]!, firstOnReport: null })).toBe('Not in this quarter’s plan');
  });

  it('says a visit done only in Jobber is done there, with its job', () => {
    const done = (jobNumber: string | null) =>
      property('9', {
        detail: 'FINISHED',
        visit: visit({ stopId: null, inspectionId: null, inspectionType: null, inspectionStatus: null, fromJobber: true, doneInJobber: { jobNumber } }),
      });

    expect(nextStep(done('21079'))).toBe('Done in Jobber (job #21079), with no inspection here');
    expect(nextStep(done(null))).toBe('Done in Jobber, with no inspection here');
  });

  it('counts the days to the quarter’s end, and none after it', () => {
    expect(daysLeftInQuarter('2026-11-20', 2026, 4)).toBe(41);
    expect(daysLeftInQuarter('2026-12-31', 2026, 4)).toBe(0);
    expect(daysLeftInQuarter('2027-01-02', 2026, 4)).toBe(0);
  });

  it('keeps a formula-looking address from running in a spreadsheet', () => {
    const text = coverageCsv([{ ...COVERAGE.properties[5]!, address: '=HYPERLINK("x")' }], COVERAGE);

    expect(text.split('\r\n')[1]).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
