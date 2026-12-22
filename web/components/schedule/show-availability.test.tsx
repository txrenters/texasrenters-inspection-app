import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { minutesOfForm, ShowAvailability } from './show-availability';

/**
 * "Show availability" in the New work window (2026-12-22; it was "Coming
 * next"): when people are free on the day chosen, read once it is opened, and
 * a stretch pressed fills the form. Everything invented.
 */
const read = vi.hoisted(() => ({ paths: [] as string[] }));
// December: Texas is six hours behind UTC, so 15:00Z is 9 AM there.
vi.mock('@/lib/api', () => ({
  queryString: (query: Record<string, string>) => `?date=${query.date}`,
  api: async (path: string) => {
    read.paths.push(path);
    return {
      rows: [
        {
          key: 'busy',
          inspectionId: 'busy',
          jobberVisitId: null,
          property: '9 Other St',
          inspectionType: 'MAINTENANCE',
          status: 'SCHEDULED',
          technicianId: 't-ada',
          here: { startAt: '2026-12-22T15:00:00.000Z', endAt: '2026-12-22T17:00:00.000Z', technician: 'Ada Lane' },
          jobber: null,
          state: 'NOT_IN_JOBBER',
          differences: [],
          waitingToSend: false,
          importNote: null,
        },
      ],
      technicians: [],
      team: [
        { technicianId: 't-ada', name: 'Ada Lane' },
        { technicianId: 't-zoe', name: 'Zoe Park' },
      ],
    };
  },
}));

const onPick = vi.fn();
const show = (people: { id: string; name: string }[] = [], minutes = 60) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShowAvailability day="2026-12-22" minutes={minutes} onPick={onPick} people={people} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  read.paths = [];
  onPick.mockReset();
});

describe('Show availability', () => {
  it('asks nothing until it is opened', () => {
    show();
    expect(screen.getByRole('button', { name: 'Show availability' })).toHaveAttribute('aria-expanded', 'false');
    expect(read.paths).toEqual([]);
  });

  it('lists everybody on the Schedule that day when the form names nobody, each with the hours they are free', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Show availability' }));
    const list = await screen.findByRole('list', { name: 'Availability' });
    const [ada, zoe] = within(list).getAllByRole('listitem');
    // Ada has 9 to 11 taken.
    expect(within(ada!).getAllByRole('button').map((button) => button.textContent)).toEqual(['8:00 AM – 9:00 AM', '11:00 AM – 5:00 PM']);
    expect(ada).toHaveTextContent('1 with a time, 0 Anytime');
    expect(within(zoe!).getAllByRole('button').map((button) => button.textContent)).toEqual(['8:00 AM – 5:00 PM']);
    expect(read.paths).toHaveLength(1);
  });

  it('lists only who the form is for, and leaves out a stretch too short for the work', async () => {
    show([{ id: 't-ada', name: 'Ada Lane' }], 120);
    fireEvent.click(screen.getByRole('button', { name: 'Show availability' }));
    const list = await screen.findByRole('list', { name: 'Availability' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getAllByRole('button').map((button) => button.textContent)).toEqual(['11:00 AM – 5:00 PM']);
  });

  it('hands the form the start of a stretch pressed, and whose it is', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Show availability' }));
    fireEvent.click(await screen.findByRole('button', { name: '11:00 AM – 5:00 PM' }));
    expect(onPick).toHaveBeenCalledWith('11:00', { id: 't-ada', name: 'Ada Lane' });
  });
});

describe('the length the form has', () => {
  it('is an hour for Anytime or a length that is no number, and the hours typed otherwise', () => {
    expect(minutesOfForm(null, '3')).toBe(60);
    expect(minutesOfForm('09:00', '')).toBe(60);
    expect(minutesOfForm('09:00', '1.5')).toBe(90);
  });
});
