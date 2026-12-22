import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlanStartInput, PlanStartPreview } from '@/lib/planning-queries';

/**
 * Publishing a quarter from the day the office chooses (2026-12-19): "we should
 * have an option if we want to publish this TBP, we should have a full control
 * to the date". The days go out as they were reviewed; only their dates change.
 */

const hooks = vi.hoisted(() => ({ usePlanStartPreview: vi.fn() }));
vi.mock('@/lib/planning-queries', () => hooks);

const { PlanPublishDialog } = await import('./plan-publish-dialog');

/** The office's Q1 2027 on 18 December: its first day, the 17th, has gone by. */
const PREVIEW: PlanStartPreview = {
  startsOn: '2026-12-22',
  useMondays: false,
  earliest: '2026-12-18',
  latest: '2027-03-31',
  days: 45,
  visits: 397,
  currentFirst: '2026-12-17',
  currentLast: '2027-03-09',
  first: '2026-12-22',
  last: '2027-03-11',
  moved: 45,
  gone: 9,
  kept: { moveOuts: 0, placedByHand: 0, booked: 0 },
  unfit: { days: 0, visits: 0 },
  latestStart: '2027-01-13',
  latestStartWithMondays: '2027-01-27',
  alreadyBooked: { days: 0, visits: 0 },
  withoutTechnician: { visits: 0, moved: 0 },
};

interface Answer {
  data?: PlanStartPreview;
  isLoading?: boolean;
  isPlaceholderData?: boolean;
  error?: Error | null;
  refetch?: () => void;
}

/** What the server says for each start asked, as the dialog asks it. */
function open(
  answer: (asked: Partial<PlanStartInput>) => Answer,
  props: Partial<Parameters<typeof PlanPublishDialog>[0]> = {},
) {
  hooks.usePlanStartPreview.mockImplementation(
    (_planId: string, asked: Partial<PlanStartInput>) => ({
      isLoading: false,
      isPlaceholderData: false,
      error: null,
      refetch: vi.fn(),
      ...answer(asked),
    }),
  );
  const onPublish = vi.fn();
  const onMove = vi.fn();
  render(
    <PlanPublishDialog
      label="Q1 2027"
      onMove={onMove}
      onOpenChange={() => {}}
      onPublish={onPublish}
      open
      planId="plan-1"
      planned={{ total: 397, hvac: 0, occupied: 397 }}
      unplaced={0}
      {...props}
    />,
  );
  return { onPublish, onMove };
}

// Its spinner is read out before its words while it is at work.
const publish = () =>
  screen.getByRole('button', { name: /Publish 397 inspections$/ }) as HTMLButtonElement;
const firstDay = () => screen.getByRole('button', { name: 'First visit day' });
const said = () => screen.getByRole('status').textContent;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T21:21:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('publishing a quarter', () => {
  it('opens on the next visit day when the plan’s first has gone by, and says why and where the days go', () => {
    const { onPublish } = open(() => ({ data: PREVIEW }));

    expect(firstDay().textContent).toContain('December 22, 2026');
    expect(said()).toMatch(/45 days move to Dec 22 – Mar 11/);
    expect(said()).toMatch(/now Dec 17 – Mar 9/);
    expect(said()).toMatch(/same visits, order and technician/);
    expect(screen.getByText(/9 visits are planned on a day that has gone by/)).toBeTruthy();

    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2026-12-22', useMondays: false });
  });

  it('starts on whatever day is chosen on the calendar', () => {
    const { onPublish } = open((asked) => ({
      data: asked.startsOn
        ? { ...PREVIEW, startsOn: asked.startsOn, first: '2026-12-29', last: '2027-03-18' }
        : PREVIEW,
    }));

    fireEvent.click(firstDay());
    const days = within(screen.getByRole('grid'));
    expect(
      (days.getByRole('button', { name: /December 17th/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(days.getByRole('button', { name: /December 29th/ }));

    expect(hooks.usePlanStartPreview).toHaveBeenLastCalledWith(
      'plan-1',
      { startsOn: '2026-12-29', useMondays: undefined },
      true,
    );
    expect(said()).toMatch(/Dec 29 – Mar 18/);
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2026-12-29', useMondays: false });
  });

  it('asks nothing of the start when the days stay where they are', () => {
    const { onPublish } = open(() => ({
      data: {
        ...PREVIEW,
        startsOn: '2027-01-05',
        currentFirst: '2027-01-05',
        first: '2027-01-05',
        last: '2027-03-19',
        currentLast: '2027-03-19',
        moved: 0,
        gone: 0,
      },
    }));

    expect(said()).toMatch(/45 days, Jan 5 – Mar 19, as they are on the calendar now/);
    expect(screen.queryByRole('button', { name: 'Move the days only' })).toBeNull();
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith(null);
  });

  it('can move the days without publishing, to look at them first', () => {
    const { onPublish, onMove } = open(() => ({ data: PREVIEW }));

    fireEvent.click(screen.getByRole('button', { name: 'Move the days only' }));

    expect(onMove).toHaveBeenCalledWith({ startsOn: '2026-12-22', useMondays: false });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it('asks again with Mondays, and sends the answer', () => {
    const { onPublish } = open((asked) => ({
      data: { ...PREVIEW, useMondays: asked.useMondays ?? false },
    }));

    fireEvent.click(screen.getByRole('checkbox', { name: /Visit on Mondays too/ }));

    expect(hooks.usePlanStartPreview).toHaveBeenLastCalledWith(
      'plan-1',
      { startsOn: undefined, useMondays: true },
      true,
    );
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2026-12-22', useMondays: true });
  });
});

describe('a start too late for the quarter', () => {
  const tooLate = {
    ...PREVIEW,
    startsOn: '2027-02-01',
    first: '2027-02-01',
    last: '2027-03-31',
    unfit: { days: 10, visits: 88 },
  };
  const answer = (asked: Partial<PlanStartInput>) => ({
    data:
      asked.startsOn === '2027-01-13' || asked.useMondays
        ? {
            ...PREVIEW,
            startsOn: asked.startsOn ?? PREVIEW.startsOn,
            useMondays: asked.useMondays ?? false,
          }
        : tooLate,
  });

  it('holds the publish, says what does not fit, and starts on the latest day that does at a click', () => {
    const { onPublish } = open(answer);

    expect(screen.getByRole('alert').textContent).toMatch(
      /10 days \(88 visits\) would have no day left before the quarter ends on Mar 31/,
    );
    expect(publish().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Move the days only' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start Jan 13' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2027-01-13', useMondays: false });
  });

  it('offers the later one Mondays allow', () => {
    const { onPublish } = open(answer);

    fireEvent.click(screen.getByRole('button', { name: 'Start Jan 27, with Mondays' }));
    fireEvent.click(publish());

    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2027-01-27', useMondays: true });
  });

  it('says so when no start leaves room', () => {
    open(() => ({ data: { ...tooLate, latestStart: null, latestStartWithMondays: null } }));

    expect(screen.getByRole('alert').textContent).toMatch(
      /No start leaves room for every day: rebuild with more technicians/,
    );
  });
});

describe('what the office should know before it publishes', () => {
  it('names the days that keep their date, and the ones already busy', () => {
    open(() => ({
      data: {
        ...PREVIEW,
        moved: 41,
        kept: { moveOuts: 3, placedByHand: 1, booked: 0 },
        alreadyBooked: { days: 2, visits: 11 },
      },
    }));

    expect(
      screen.getByText(
        /4 days keep their date: 3 built around a move-out or move-in, 1 placed by hand/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/On 2 of these days the technician already has other visits \(11\)/),
    ).toBeTruthy();
  });

  /** Published on the day it has, with nobody on it: one that has gone by would be booked in the past. */
  it('moves a visit with a day and no technician off a day the start has passed, though no other day moves', () => {
    const { onPublish } = open(() => ({
      data: {
        ...PREVIEW,
        startsOn: '2027-01-05',
        moved: 0,
        gone: 0,
        withoutTechnician: { visits: 2, moved: 1 },
      },
    }));

    expect(screen.getByText(/1 visit with a day but no technician moves too/)).toBeTruthy();
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2027-01-05', useMondays: false });
  });

  it('asks for the date when a visit with no technician is all there is to move', () => {
    const { onPublish } = open(() => ({
      data: {
        ...PREVIEW,
        days: 0,
        visits: 0,
        moved: 0,
        gone: 1,
        first: null,
        last: null,
        currentFirst: null,
        currentLast: null,
        withoutTechnician: { visits: 1, moved: 1 },
      },
    }));

    expect(firstDay()).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(publish());
    expect(onPublish).toHaveBeenCalledWith({ startsOn: '2026-12-22', useMondays: false });
  });

  it('says when the chosen day is not one visits go on', () => {
    open(() => ({ data: { ...PREVIEW, startsOn: '2027-01-01', first: '2027-01-05' } }));

    expect(
      screen.getByText(/Nobody goes out on Jan 1, so the first visits are on Jan 5/),
    ).toBeTruthy();
  });

  it('asks for no date when there is no day left to move', () => {
    const { onPublish } = open(
      () => ({
        data: {
          ...PREVIEW,
          days: 0,
          visits: 0,
          moved: 0,
          gone: 0,
          first: null,
          last: null,
          currentFirst: null,
          currentLast: null,
        },
      }),
      {
        planned: { total: 0, hvac: 0, occupied: 0 },
        unplaced: 12,
      },
    );

    expect(screen.queryByRole('button', { name: 'First visit day' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /Publish 0 inspections and 12 unscheduled/ }),
    );
    expect(onPublish).toHaveBeenCalledWith(null);
  });
});

describe('while the answer is not in yet', () => {
  it('does not publish a date nobody has seen the result of', () => {
    open((asked) => ({ data: PREVIEW, isPlaceholderData: asked.startsOn !== undefined }));
    expect(publish().disabled).toBe(false);

    fireEvent.click(firstDay());
    fireEvent.click(
      within(screen.getByRole('grid')).getByRole('button', { name: /December 29th/ }),
    );

    expect(publish().disabled).toBe(true);
  });

  it('says what went wrong, and asks again', () => {
    const refetch = vi.fn();
    open(() => ({ data: undefined, error: new Error('This plan does not exist.'), refetch }));

    expect(screen.getByRole('alert').textContent).toContain('This plan does not exist.');
    expect(publish().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('is not sent twice', () => {
    open(() => ({ data: PREVIEW }), { pending: true });

    expect(publish().disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Move the days only' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
