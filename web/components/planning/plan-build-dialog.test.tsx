import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlanBuildChoice } from './plan-build-dialog';

/**
 * Building a quarter from the office's group template (2026-10-01): "it still
 * asks us how many visits a day even though I selected my TBP group template".
 * A template sets each day, so the dialog stops asking -- and the grouping is
 * chosen before the rest, because it decides what the rest is.
 */

const TEMPLATE = {
  id: '6f0c1d2e-0000-4000-8000-000000000001',
  name: 'Optimized Drive time',
  isActive: true,
  groupCount: 45,
  propertyCount: 393,
  revision: 692,
  updatedAt: '2026-10-01T12:00:00.000Z',
  archivedAt: null,
};

/** The template as opened: 45 groups by default, as listed. */
const group = (position: number) => ({
  id: `group-${position}`,
  position,
  name: `Group ${position}`,
  color: '#3366cc',
  target: 9,
  buildingIds: [`building-${position}`],
});
const detailOf = (count: number, revision = TEMPLATE.revision) => ({
  ...TEMPLATE,
  revision,
  groups: Array.from({ length: count }, (_, index) => group(index + 1)),
});
const queries = vi.hoisted(() => ({ technicians: [] as unknown[], detail: {} as Record<string, unknown>, notBooked: {} as Record<string, unknown> }));
const MOSES = { id: 'tech-moses', displayName: 'Moses Rodriguez', crewOrder: 1 };

beforeEach(() => {
  queries.technicians = [MOSES];
  queries.detail = { data: detailOf(45), isLoading: false, isFetching: false, refetch: vi.fn() };
  // Nothing booked yet: every group is still to lay out.
  queries.notBooked = { data: { buildingIds: Array.from({ length: 60 }, (_, index) => `building-${index + 1}`) }, isLoading: false };
});

vi.mock('@/lib/planning-queries', () => ({
  usePlanTechnicians: () => ({ isLoading: false, data: queries.technicians }),
  useGroupTemplates: () => ({ isLoading: false, data: [TEMPLATE] }),
  useGroupTemplate: (id: string | null) => (id ? queries.detail : { data: undefined, isLoading: false, isFetching: false, refetch: vi.fn() }),
  usePlanNotBooked: () => queries.notBooked,
}));

const { PlanBuildDialog } = await import('./plan-build-dialog');

const Q1 = { year: 2027, quarter: 1 as const };

function open(props: Partial<Parameters<typeof PlanBuildDialog>[0]> = {}) {
  const onBuild = vi.fn<(choice: PlanBuildChoice) => void>();
  render(
    <PlanBuildDialog label="Q1 2027" onBuild={onBuild} onOpenChange={() => {}} open quarter={Q1} rebuild={false} {...props} />,
  );
  const build = () => fireEvent.click(screen.getByRole('button', { name: /^(Build|Rebuild) / }));
  return { onBuild, build };
}

const legends = () => screen.getAllByRole('group').map((group) => group.querySelector('legend')?.textContent);

describe('building from a group template', () => {
  it('does not ask how many visits a day', () => {
    open({ groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 692, archivedAt: null } });

    expect(legends()).not.toContain('Visits a day');
  });

  it('sends no day size, so the template sets each day', () => {
    const { onBuild, build } = open();
    fireEvent.click(screen.getByRole('radio', { name: /Optimized Drive time/ }));
    build();

    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupTemplateId: TEMPLATE.id, stopsPerDay: null });
  });

  it('says the days are the template’s groups', () => {
    open({ groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 692, archivedAt: null } });

    expect(screen.getByText(/Each day is one of the groups of “Optimized Drive time”/)).toBeTruthy();
  });

  /**
   * The office (2026-10-02): "we don't need this zone selector if we use the
   * template cause we already removed zone 5". A template's groups already say
   * which properties a quarter has, so none is left out of it.
   */
  it('does not ask which zones, and leaves none out', () => {
    const { onBuild, build } = open();
    expect(legends()).toContain('Zones');

    fireEvent.click(screen.getByRole('radio', { name: /Optimized Drive time/ }));
    expect(legends()).not.toContain('Zones');
    build();

    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupTemplateId: TEMPLATE.id, excludedZones: [] });
  });

  it('asks for the grouping right after who gets the visits, before the crew and the dates', () => {
    open();

    expect(legends().slice(0, 4)).toEqual(['Who gets the visits', 'Grouping', 'Technicians', 'Start']);
  });
});

describe('building with the planner’s own grouping', () => {
  it('still asks how many visits a day, and sends the answer', () => {
    const { onBuild, build } = open();
    const sizes = screen.getAllByRole('group').find((group) => group.querySelector('legend')?.textContent === 'Visits a day')!;
    fireEvent.click(within(sizes).getByRole('radio', { name: /10 a day/ }));
    build();

    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupTemplateId: null, stopsPerDay: 10 });
  });

  it('reopens a rebuild on the quarter’s own day size rather than on nine', () => {
    const { onBuild, build } = open({ rebuild: true, stopsPerDay: 10 });
    build();

    expect(onBuild.mock.calls[0]![0].stopsPerDay).toBe(10);
  });

  it('opens on nine for a size it does not offer', () => {
    const { onBuild, build } = open({ rebuild: true, stopsPerDay: 7 });
    build();

    expect(onBuild.mock.calls[0]![0].stopsPerDay).toBe(9);
  });
});

/**
 * The office, 2026-12-19: "we should have a full control to the date like for
 * example we wanted to move the date start, it should have no problem, same
 * goes with the rebuild". Three fixed choices until then.
 */
describe('the day a quarter starts on', () => {
  const on = (today: string, run: () => void) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${today}T18:00:00.000Z`));
    try {
      run();
    } finally {
      vi.useRealTimers();
    }
  };
  const start = () => screen.getByRole('button', { name: 'First visit day' });
  /** The day's own button in the open calendar, as it is read out. */
  const day = (name: RegExp) => within(screen.getByRole('grid')).getByRole('button', { name }) as HTMLButtonElement;

  it('is any day on the calendar from today on', () =>
    on('2026-12-18', () => {
      const { onBuild, build } = open({ rebuild: true, startsOn: '2026-12-22' });

      fireEvent.click(start());
      expect(day(/December 17th/).disabled).toBe(true);
      fireEvent.click(day(/December 29th/));
      build();

      expect(onBuild.mock.calls[0]![0]).toMatchObject({ startsOn: '2026-12-29' });
    }));

  it('offers the usual starts at a click', () =>
    on('2026-12-18', () => {
      const { onBuild, build } = open({ rebuild: true });

      fireEvent.click(screen.getByRole('button', { name: /15 days late/ }));
      expect(start().textContent).toContain('January 16, 2027');
      build();

      expect(onBuild.mock.calls[0]![0]).toMatchObject({ startsOn: '2027-01-16' });
      expect(screen.queryByRole('button', { name: /15 days early/ })).toBeNull();
    }));

  it('opens a rebuild on the start the plan has, and keeps it when nothing is chosen', () =>
    on('2026-12-18', () => {
      const { onBuild, build } = open({ rebuild: true, startsOn: '2026-12-17' });

      expect(screen.getByText(/Days already gone are skipped/)).toBeTruthy();
      build();

      expect(onBuild.mock.calls[0]![0]).toMatchObject({ startsOn: '2026-12-17' });
    }));

  it('says a visit placed by hand before the new start is laid out again', () =>
    on('2026-12-18', () => {
      open({ rebuild: true, startsOn: '2026-12-17' });
      expect(screen.queryByText(/placed by hand/)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /On time/ }));

      expect(screen.getByText(/A visit placed by hand on an earlier day is laid out again/)).toBeTruthy();
    }));

  it('says roughly when the quarter is done from that start', () =>
    on('2026-12-18', () => {
      open({ rebuild: true, visitCount: 397, startsOn: '2027-01-04' });

      // 397 visits at nine a day are 45 days, one a day for the one technician.
      expect(screen.getByRole('status').textContent).toMatch(
        /^45 days of 9 visits, 1 a day: about Jan 4 – Mar \d+ \(45 working days; Mondays are kept for reschedules\)/,
      );
    }));

  it('says so when the quarter is too short from that start, and starts on the latest that fits at a click', () =>
    on('2026-12-18', () => {
      const { onBuild, build } = open({ rebuild: true, visitCount: 397, startsOn: '2027-02-01' });

      expect(screen.getByRole('status').textContent).toMatch(/^45 days of 9 visits at 1 a day need 45 working days, and the quarter has 35 left from Feb 1\./);
      fireEvent.click(screen.getByRole('button', { name: 'Start Jan 13' }));
      expect(screen.getByRole('status').textContent).toMatch(/^45 days of 9 visits, 1 a day: about Jan 13 – Mar 31/);
      build();

      expect(onBuild.mock.calls[0]![0]).toMatchObject({ startsOn: '2027-01-13' });
    }));
});

/**
 * A quarter under way, scheduled again from the day the office chooses (the
 * office, 2026-10-15: "how should I be able to schedule it on the remaining
 * days of october ... I should be able to schedule it starting from the date I
 * want"): its booked visits keep their days, the rest go from the day asked.
 */
describe('rebuilding a quarter under way', () => {
  const Q4 = { year: 2026, quarter: 4 as const };

  it('asks from which day, and sends nothing when left on today', () => {
    const { onBuild, build } = open({ rebuild: true, underWay: true });

    expect(legends()).toContain('Schedule from');
    build();
    expect(onBuild.mock.calls[0]![0]).not.toHaveProperty('firstDay');
  });

  it('does not offer to move the quarter’s start, and keeps the plan’s own', () => {
    const { onBuild, build } = open({ rebuild: true, underWay: true, quarter: Q4, startsOn: '2026-09-16' });

    expect(legends()).not.toContain('Start');
    build();
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ startsOn: '2026-09-16' });
  });

  const underWayWithTemplate = (today: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${today}T15:00:00.000Z`));
    open({
      rebuild: true,
      underWay: true,
      quarter: Q4,
      startsOn: '2026-09-16',
      jobberUnassigned: true,
      groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 692, archivedAt: null },
    });
    return screen.getByRole('status').textContent ?? '';
  };

  it('says roughly which days a template’s groups take, one a day for each day group', () => {
    try {
      // 45 groups at one a day for the single crew member here, from Thursday
      // 1 October: weekdays, past the Mondays kept and the November holidays.
      const said = underWayWithTemplate('2026-10-01');
      expect(said).toMatch(/^45 groups, 1 a day: about Oct 1 – Dec \d+ \(45 working days; Mondays are kept for reschedules\)/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the groups need more days than the quarter has left', () => {
    try {
      expect(underWayWithTemplate('2026-10-15')).toMatch(/^45 groups at 1 a day need 45 working days, and the quarter has \d+ left from Oct 15/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not asked of a draft, which still offers its start', () => {
    open({ rebuild: true });

    expect(legends()).not.toContain('Schedule from');
    expect(legends()).toContain('Start');
  });
});

/** The office (2026-10-15): "an option too to use all mondays if we wanted". */
describe('visiting on Mondays too', () => {
  it('keeps Mondays free unless ticked, and sends the answer either way', () => {
    const { onBuild, build } = open({ rebuild: true });

    const box = screen.getByRole('checkbox', { name: /Visit on Mondays too/ });
    expect(box.getAttribute('aria-checked')).toBe('false');
    build();
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ useMondays: false });
  });

  it('opens on the plan’s own answer, and sends a changed one', () => {
    const { onBuild, build } = open({ rebuild: true, useMondays: true });

    const box = screen.getByRole('checkbox', { name: /Visit on Mondays too/ });
    expect(box.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box);
    build();
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ useMondays: false });
  });

  it('counts Mondays in the days a template’s groups take', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-01T15:00:00.000Z'));
    try {
      open({
        rebuild: true,
        underWay: true,
        useMondays: true,
        quarter: { year: 2026, quarter: 4 },
        startsOn: '2026-09-16',
        jobberUnassigned: true,
        groupTemplate: { id: TEMPLATE.id, name: TEMPLATE.name, revision: 692, archivedAt: null },
      });
      expect(screen.getByRole('status').textContent).toMatch(/45 working days, Mondays included/);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The office, 2026-12-24: "the first day should start from group 1", and "make a
 * calendar on the rebuild where we can manually click the dates for the groups
 * too if we have to". The first quarter of 2027, from Monday December 28.
 */
describe('the dates of a template’s groups', () => {
  const template = { id: TEMPLATE.id, name: TEMPLATE.name, revision: 692, archivedAt: null };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T15:00:00.000Z'));
    queries.detail = { ...queries.detail, data: detailOf(8) };
    return () => void vi.useRealTimers();
  });
  const rebuild = (props: Partial<Parameters<typeof PlanBuildDialog>[0]> = {}) =>
    open({ rebuild: true, startsOn: '2026-12-28', groupTemplate: template, groupTemplateRevision: 692, planId: 'plan-1', ...props });
  const calendar = () => screen.getByRole('region', { name: /^Group dates, / });
  /** What each date shown holds: "28: 1", "31: New Year’s Eve". */
  const shown = () =>
    within(calendar())
      .getAllByRole('cell')
      .map((cell) => cell.textContent)
      .filter(Boolean);
  const take = (position: number) => fireEvent.click(within(calendar()).getByRole('button', { name: new RegExp(`^Group ${position}: `) }));
  const put = (position: number, day: string) => fireEvent.click(screen.getByRole('button', { name: `Put Group ${position} on ${day}` }));

  it('are by number from the first day, past the holidays, which are named', () => {
    rebuild();

    expect(calendar().getAttribute('aria-label')).toBe('Group dates, December 2026');
    expect(shown()).toEqual(['281', '292', '303', '31New Year’s Eve']);

    fireEvent.click(screen.getByRole('button', { name: 'Month after' }));
    // Friday the 1st is New Year's Day; Monday the 4th is kept for rescheduled visits.
    expect(shown().slice(0, 7)).toEqual(['1New Year’s Day', '4Kept free', '54', '65', '76', '87', '11Kept free']);
  });

  it('take a group clicked, then its date, and the rest go round it by number', () => {
    const { onBuild, build } = rebuild();

    take(1);
    expect(screen.getByText(/is on Dec 28/)).toBeTruthy();
    put(1, 'Wednesday, December 30');

    expect(shown()).toEqual(['282', '293', '301', '31New Year’s Eve']);
    expect(within(calendar()).getByRole('button', { name: 'Group 1: Wednesday, December 30, the date chosen for it' })).toBeTruthy();
    build();
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupDates: [{ groupId: 'group-1', date: '2026-12-30' }] });
  });

  it('take a Monday kept free, and never a holiday', () => {
    const { onBuild, build } = rebuild();

    take(3);
    expect(screen.queryByRole('button', { name: /on Thursday, December 31/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Month after' }));
    expect(screen.queryByRole('button', { name: /on Friday, January 1$/ })).toBeNull();
    put(3, 'Monday, January 4');

    // The other Mondays stay free.
    expect(shown().slice(0, 4)).toEqual(['1New Year’s Day', '43', '55', '66']);
    build();
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupDates: [{ groupId: 'group-3', date: '2027-01-04' }] });
  });

  it('open on the plan’s own, and can be given up one at a time or all at once', () => {
    const planDates = [
      { groupId: 'group-5', date: '2026-12-28' },
      { groupId: 'group-6', date: '2026-12-29' },
    ];
    const { onBuild, build } = rebuild({ groupDates: planDates });
    expect(shown().slice(0, 3)).toEqual(['285', '296', '301']);

    take(5);
    fireEvent.click(screen.getByRole('button', { name: 'Back to its number' }));
    expect(shown().slice(0, 3)).toEqual(['281', '296', '302']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the date' }));
    expect(shown().slice(0, 3)).toEqual(['281', '292', '303']);

    build();
    // Said, so the plan's own are cleared rather than kept.
    expect(onBuild.mock.calls[0]![0]).toMatchObject({ groupDates: [] });
  });

  it('are not mentioned when none was ever chosen', () => {
    const { onBuild, build } = rebuild();
    build();

    expect(onBuild.mock.calls[0]![0]).not.toHaveProperty('groupDates');
  });

  it('hold a group for each person out, and one more there takes the place of one', () => {
    queries.technicians = [MOSES, { id: 'tech-kevin', displayName: 'Kevin Granados', crewOrder: 2 }];
    const { onBuild, build } = rebuild({
      groupDates: [
        { groupId: 'group-5', date: '2026-12-28' },
        { groupId: 'group-6', date: '2026-12-28' },
      ],
    });
    expect(shown().slice(0, 2)).toEqual(['2856', '2912']);

    take(1);
    put(1, 'Monday, December 28');

    expect(shown().slice(0, 2)).toEqual(['2815', '2923']);
    build();
    expect(onBuild.mock.calls[0]![0].groupDates).toEqual([
      { groupId: 'group-5', date: '2026-12-28' },
      { groupId: 'group-1', date: '2026-12-28' },
    ]);
  });

  it('say which can no longer be had once the start moves past them, and leave those out', () => {
    const { onBuild, build } = rebuild({
      groupDates: [
        { groupId: 'group-5', date: '2026-12-28' },
        { groupId: 'group-6', date: '2027-01-08' },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /On time/ }));

    expect(screen.getByText(/Group 5 \(Dec 28\) cannot have that date any more/)).toBeTruthy();
    build();
    expect(onBuild.mock.calls[0]![0].groupDates).toEqual([{ groupId: 'group-6', date: '2027-01-08' }]);
  });

  it('leave out the groups already booked, and the days that hold them', () => {
    queries.notBooked = { data: { buildingIds: ['building-3', 'building-4'] }, isLoading: false };
    const booked = { id: 's1', status: 'PUBLISHED', inspectionId: 'i1', scheduledOn: '2026-12-28T00:00:00.000Z', assignedTechnicianId: MOSES.id };
    rebuild({ planStops: [booked] as never, planDays: [] });

    expect(shown()).toEqual(['28', '293', '304', '31New Year’s Eve']);
    // And only those are counted.
    expect(screen.getByRole('status').textContent).toMatch(/^2 groups, 1 a day/);
  });

  it('leave a group put on a day by hand where it is', () => {
    queries.notBooked = { data: { buildingIds: ['building-1', 'building-2'] }, isLoading: false };
    const byHand = {
      id: 's1',
      status: 'PLANNED',
      inspectionId: null,
      scheduledOn: '2026-12-29T00:00:00.000Z',
      assignedTechnicianId: MOSES.id,
      scheduleOverriddenAt: '2026-12-23T00:00:00.000Z',
      technicianOverriddenAt: '2026-12-23T00:00:00.000Z',
    };
    const days = [{ date: '2026-12-29T00:00:00.000Z', technicianId: MOSES.id, stops: [{ id: 's1', buildingId: 'building-1' }] }];
    rebuild({ planStops: [byHand] as never, planDays: days as never });

    expect(shown()).toEqual(['282', '29', '30', '31New Year’s Eve']);
  });

  it('mark the days with a move-out, and say which groups the quarter has no day for', () => {
    queries.detail = { ...queries.detail, data: detailOf(60) };
    const moveOut = { date: '2026-12-29T00:00:00.000Z', stops: [], anchors: [{ scheduledOn: '2026-12-29', cancelled: false }] };
    rebuild({ planDays: [moveOut] as never });

    expect(within(calendar()).getAllByText('A move-out or move-in is booked')).toHaveLength(1);
    expect(screen.getByText('No day left in the quarter for:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Group 60: no day left for it' })).toBeTruthy();
  });

  it('read a template saved since it was opened once more, and once only', () => {
    const refetch = vi.fn();
    queries.detail = { data: detailOf(8, 690), isLoading: false, isFetching: false, refetch };
    rebuild();
    fireEvent.click(screen.getByRole('checkbox', { name: /Visit on Mondays too/ }));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keep the plan’s when the groups cannot be read, and say when a chosen group is gone', () => {
    const planDates = [{ groupId: 'group-5', date: '2026-12-28' }];
    queries.detail = { data: undefined, isLoading: false, isFetching: false, refetch: vi.fn() };
    const first = rebuild({ groupDates: planDates });
    expect(screen.getByText(/groups could not be read/)).toBeTruthy();
    first.build();
    expect(first.onBuild.mock.calls[0]![0]).not.toHaveProperty('groupDates');
    cleanup();

    queries.detail = { data: detailOf(4), isLoading: false, isFetching: false, refetch: vi.fn() };
    rebuild({ groupDates: planDates });
    expect(screen.getByText(/A date chosen before was for a group no longer in the template/)).toBeTruthy();
  });

  it('are not asked with the planner’s own grouping', () => {
    open({ rebuild: true });

    expect(legends()).not.toContain('Group dates');
  });
});
