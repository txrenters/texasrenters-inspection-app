import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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

vi.mock('@/lib/planning-queries', () => ({
  usePlanTechnicians: () => ({
    isLoading: false,
    data: [{ id: 'tech-moses', displayName: 'Moses Rodriguez', crewOrder: 1 }],
  }),
  useGroupTemplates: () => ({ isLoading: false, data: [TEMPLATE] }),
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
