import type { JobberDayComparison, JobberDayRow } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleCalendar, type ScheduleCalendarState } from './schedule-calendar';

/**
 * The Schedule's calendar, laid out as Jobber's (the office, 2026-11-04: "we
 * want the features for familiarity"). These hold it to what Jobber's does --
 * Unassigned first on a day, weeks from Sunday, a visit's popover -- and to
 * what it must not do: change anything, or read more than it shows.
 */

const asked = vi.hoisted(() => ({ dates: [] as string[], days: {} as Record<string, unknown> }));
const lists = vi.hoisted(() => ({ calls: [] as unknown[] }));
// What Visit details asked Jobber for: only ever while its window is open.
const details = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('@/lib/queries', async () => ({
  // The real ones: a work order's card dragged or sent (2026-12-18) asks through the faked `api` below.
  useWorkOrderCardDrop: (await vi.importActual<Record<string, unknown>>('@/lib/queries')).useWorkOrderCardDrop,
  useSendWorkOrderToJobber: (await vi.importActual<Record<string, unknown>>('@/lib/queries')).useSendWorkOrderToJobber,
  useJobberVisitDetails: (jobberVisitId: string, enabled: boolean) => {
    if (enabled) details.asked.push(jobberVisitId);
    return {
      isPending: false,
      isError: false,
      data: enabled
        ? {
            jobberVisitId,
            title: '3301 Omega B - Zone 1 - General Maintenance - WO#44805',
            completed: false,
            startAt: null,
            date: '2026-11-04',
            addressLines: ['3301 Omega B', 'Springfield, Texas 77000'],
            instructions: 'Pest control - Seeing an influx of spiders and ants around the home.\n\nScope of Work - Pest Control',
            job: { number: '21118', title: 'General Maintenance', url: null },
            team: ['Ada Lane'],
            client: { name: 'Jordan Example', phones: ['5555550100'], emails: [], url: null },
            notes: [{ message: 'Gate code 1234', createdAt: '2026-11-03T15:00:00Z' }],
            notesTotal: 1,
            checklistsToDo: 1,
            lineItems: [],
            readAt: '2026-11-04T15:00:00Z',
          }
        : undefined,
    };
  },
  jobberDayQuery: (date: string) => ({
    queryKey: ['jobber-day', date],
    queryFn: async () => {
      asked.dates.push(date);
      return asked.days[date] ?? { date, rows: [], technicians: [] };
    },
  }),
  useUnassignedCount: () => ({ data: 3 }),
  useJobberUnscheduled: () => ({ data: { visits: [], more: false, readAt: '' } }),
  useAssignSuggestedWorkOrder: () => ({ mutate: () => {}, mutateAsync: async () => ({}), isPending: false, isError: false }),
  useInspections: (query: unknown) => {
    lists.calls.push(query);
    return {
      isError: false,
      isLoading: false,
      data: {
        items: [
          {
            id: 'insp-u',
            inspectionType: 'MOVE_OUT',
            scheduledAt: '2026-11-02T00:00:00.000Z',
            propertywareBuilding: { name: '5 Unassigned Way' },
            propertywareUnit: null,
          },
        ],
      },
    };
  },
}));
const who = vi.hoisted(() => ({ id: 'user-1' }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true }), useAuth: () => ({ profile: { id: who.id } }) }));
// The New job panel is the shell's; here only whether it is asked to open, and with what.
const openNewJob = vi.hoisted(() => vi.fn());
vi.mock('@/components/jobs/new-job-context', () => ({ useNewJob: () => openNewJob }));
// The card's own test covers what it lists; here only that picking one reaches the map.
const suggestion = vi.hoisted(() => ({ picked: null as unknown }));
vi.mock('./ai-suggestions-card', async () => {
  const { useWaitingDrag, waitingCardDrag } = await import('./waiting-drag');
  // And a card of it that can be dragged onto the calendar (2026-12-16), with nobody suggested.
  function AiSuggestionsCard({ onPick }: { onPick?: (item: unknown) => void }) {
    const drag = waitingCardDrag(useWaitingDrag(), { inspectionId: 'insp-w', title: '7 Waiting Way · WO#9001', suggested: null });
    return (
      <>
        <button onClick={() => onPick?.(suggestion.picked)} type="button">
          pick the suggestion
        </button>
        <span {...drag}>drag the suggestion</span>
      </>
    );
  }
  return {
    // The Unscheduled panel reads them too (2026-12-10); none here.
    useWorkOrderSuggestions: () => ({ data: { mode: 'suggest', items: [], more: false } }),
    dayWords: () => '',
    AiSuggestionsButton: ({ onToggle }: { onToggle: () => void }) => (
      <button onClick={onToggle} type="button">
        Work orders
      </button>
    ),
    AiSuggestionsCard,
  };
});
vi.mock('./schedule-map', () => ({
  ScheduleMap: ({
    date,
    only,
    rows,
  }: {
    date: string;
    only?: { name: string; onClear: () => void } | null;
    rows: { property: string }[];
  }) => (
    <div>
      map of {date}
      <span data-testid="map-stops">{rows.map((stop) => stop.property).join(' | ')}</span>
      {only ? (
        <button onClick={only.onClear} type="button">
          map shows only {only.name}
        </button>
      ) : null}
    </div>
  ),
}));

function row(over: Partial<JobberDayRow> = {}): JobberDayRow {
  return {
    key: over.inspectionId ?? `jobber:${over.jobberVisitId ?? 'v'}`,
    inspectionId: 'insp-1',
    jobberVisitId: null,
    property: '12 Elm Ct',
    inspectionType: 'OCCUPIED',
    status: 'SCHEDULED',
    technicianId: 'tech-a',
    here: { startAt: null, technician: 'Ada Lane' },
    jobber: null,
    state: 'MATCHES',
    differences: [],
    waitingToSend: false,
    importNote: null,
    ...over,
  };
}

function day(date: string, rows: JobberDayRow[]): JobberDayComparison {
  return {
    date,
    syncedAt: null,
    pushesEnabled: true,
    actionsEnabled: false,
    rows,
    technicians: [
      { technicianId: 'tech-z', name: 'Zoe Park', here: 1, inJobber: 1, done: 0, differences: 0 },
      { technicianId: null, name: 'Nobody here', here: 1, inJobber: 1, done: 0, differences: 0 },
      { technicianId: 'tech-a', name: 'Ada Lane', here: 1, inJobber: 1, done: 0, differences: 0 },
    ],
    otherWork: [],
  } as unknown as JobberDayComparison;
}

const onChange = vi.fn();

function mount(state: Partial<ScheduleCalendarState> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ScheduleCalendar
        modeSwitch={<span>mode switch</span>}
        onChange={onChange}
        state={{ anchor: '2026-11-04', view: 'day', map: false, ...state }}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // What one test unticks is not how the next finds the Schedule.
  window.localStorage.clear();
  who.id = 'user-1';
  asked.dates = [];
  lists.calls = [];
  onChange.mockReset();
  asked.days = {
    '2026-11-04': day('2026-11-04', [
      row({ inspectionId: 'insp-ada', property: '12 Elm Ct' }),
      row({ inspectionId: 'insp-zoe', property: '9 Oak Ln', technicianId: 'tech-z', here: { startAt: null, technician: 'Zoe Park' } }),
      row({ inspectionId: 'insp-none', property: '3 Pine Rd', technicianId: null, here: { startAt: null, technician: null } }),
      row({
        inspectionId: null,
        jobberVisitId: 'v-9',
        key: 'jobber:v-9',
        property: '40 Jobber St',
        technicianId: 'tech-a',
        status: null,
        here: null,
        jobber: { startAt: null, technician: 'Ada Lane', title: '40 Jobber St - Zone 2', completed: false },
        state: 'ONLY_IN_JOBBER',
        differences: ['Only in Jobber'],
      }),
    ]),
  };
});

const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

// Jobber's List view (the office, 2026-12-22, of what the Schedule lacked beside Jobber): the week's visits
// down the page, a day at a time, each the card every other view draws.
describe('the List view', () => {
  it('is offered beside Month, Week and Day, and lists the week’s visits under their day with who and when', async () => {
    asked.days['2026-11-05'] = day('2026-11-05', [
      row({ inspectionId: 'insp-timed', key: 'insp-timed', property: '7 Birch Way', here: { startAt: '2026-11-05T15:00:00.000Z', technician: 'Ada Lane' } }),
    ]);
    mount({ view: 'list' });
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');

    const wednesday = await screen.findByRole('region', { name: 'Wed, Nov 4, 2026' });
    expect(within(wednesday).getByText('4 visits')).toBeTruthy();
    for (const place of ['12 Elm Ct', '9 Oak Ln', '3 Pine Rd']) expect(within(wednesday).getByText(place)).toBeTruthy();
    expect(within(wednesday).getAllByText('Anytime').length).toBeGreaterThan(0);

    const thursday = await screen.findByRole('region', { name: 'Thu, Nov 5, 2026' });
    expect(within(thursday).getByText('1 visit')).toBeTruthy();
    // 15:00Z in November is 9:00 AM in Texas.
    expect(within(thursday).getByText('9:00 AM')).toBeTruthy();
    // A day with nothing on it has no heading.
    expect(screen.queryByRole('region', { name: 'Fri, Nov 6, 2026' })).toBeNull();
  });

  it('opens the same popup from a visit as every other view, and the day from its heading', async () => {
    mount({ view: 'list' });
    const wednesday = await screen.findByRole('region', { name: 'Wed, Nov 4, 2026' });
    fireEvent.click(within(wednesday).getByRole('button', { name: /12 Elm Ct/ }));
    const popup = await screen.findByRole('dialog');
    for (const button of ['Find a time', 'Edit', 'Details']) expect(within(popup).getByRole('button', { name: button })).toBeTruthy();

    fireEvent.click(within(wednesday).getByRole('button', { name: 'Wed, Nov 4, 2026' }));
    expect(onChange).toHaveBeenCalledWith({ view: 'day', anchor: '2026-11-04' });
  });

  it('reads the week’s seven days and no more, and says so when the week is empty', async () => {
    asked.days = {};
    mount({ view: 'list' });
    expect(await screen.findByText('Nothing on the Schedule this week.')).toBeTruthy();
    expect([...new Set(asked.dates)].sort()).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07']);
  });
});

describe('the Day view', () => {
  it('has a column per technician, Unassigned first, then by name', async () => {
    mount();
    const ada = await screen.findByText('Ada Lane');
    const zoe = screen.getByText('Zoe Park');
    const unassigned = screen.getAllByText('Unassigned').find((element) => element.tagName === 'SPAN')!;
    expect(precedes(unassigned, ada)).toBe(true);
    expect(precedes(ada, zoe)).toBe(true);
  });

  // The office, 2026-12-21: "i want all pop up to be the same we cant rely on jobber since we are trying to remove it".
  it('opens a visit only this app has in the same popup as a Jobber visit’s: Visit, Completed, Details, Team, Start and the four buttons', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /12 Elm Ct/ }));

    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByText('Visit')).toBeTruthy();
    expect(within(popover).getByRole('checkbox', { name: 'Completed' })).toBeTruthy();
    for (const heading of ['Details', 'Team', 'Start']) expect(within(popover).getByRole('heading', { name: heading })).toBeTruthy();
    expect(within(popover).getByText('Occupied')).toBeTruthy();
    expect(within(popover).getByText('Anytime', { exact: false })).toBeTruthy();
    expect(within(popover).getByRole('button', { name: 'Add a technician' })).toBeTruthy();
    for (const button of ['More', 'Find a time', 'Edit']) expect(within(popover).getByRole('button', { name: button })).toBeTruthy();
    // Details is the way to it: its own page here, where Jobber's opens a window read from Jobber.
    // Details opens Visit details, as a Jobber visit's does, and no longer leaves for the inspection's page (2026-12-21).
    expect(within(popover).getByRole('button', { name: 'Details' })).toBeEnabled();
    // Nothing in it says Jobber's name for a way out: there is no "Open in Jobber" for a visit Jobber does not have.
    fireEvent.keyDown(within(popover).getByRole('button', { name: 'More' }), { key: 'Enter' });
    expect((await screen.findByRole('menuitem', { name: 'Open inspection' })).getAttribute('href')).toBe('/inspections/insp-ada');
    expect(screen.queryByRole('menuitem', { name: 'Open in Jobber' })).toBeNull();
  });

  it('sends a visit only Jobber has to the comparison, where it can become an inspection', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /40 Jobber St/ }));

    const popover = await screen.findByRole('dialog');
    // Under ···, as Jobber keeps its other actions: the comparison, named for how it differs.
    fireEvent.keyDown(within(popover).getByRole('button', { name: 'More' }), { key: 'Enter' });
    expect((await screen.findByRole('menuitem', { name: 'Only in Jobber' })).getAttribute('href')).toBe(
      '/schedule?mode=compare&view=day&date=2026-11-04',
    );
  });

  it('drops a technician’s column when the Team pill unticks them', async () => {
    mount();
    await screen.findByText('Zoe Park');
    fireEvent.click(screen.getByRole('button', { name: 'Team: All' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Zoe Park/ }));

    expect(screen.queryByRole('button', { name: /9 Oak Ln/ })).toBeNull();
    expect(screen.getByRole('button', { name: /12 Elm Ct/ })).toBeTruthy();
  });
});

describe('Jobber work that is not an inspection (2026-11-25)', () => {
  const omega = {
    jobberVisitId: 'v-omega',
    title: '3301 Omega B - Zone 1 - General Maintenance - WO#44805',
    property: '3301 Omega B',
    technician: 'Ada Lane',
    technicianId: 'tech-a',
    startAt: null,
    completed: false,
    reason: 'Not named as an inspection',
  };

  beforeEach(() => {
    asked.days['2026-11-04'] = { ...day('2026-11-04', [row({ inspectionId: 'insp-ada', property: '12 Elm Ct' })]), otherWork: [omega] };
  });

  it("is on the calendar under its technician, named as Jobber names it, and counted in the day's visits", async () => {
    mount({ view: 'week' });

    const card = await screen.findByRole('button', { name: /General Maintenance - WO#44805/ });
    expect(card).toBeTruthy();
    expect(screen.getByText('2 visits')).toBeTruthy();
  });

  /** The office, 2026-12-02, with a column of Jobber's beside one of ours: "the ui in card calendar should be the same as the jobber". */
  it("is drawn as Jobber's card: filled green and not a dashed outline, who is on it in their own column, its name on two lines at most", async () => {
    mount();
    const card = await screen.findByRole('button', { name: /General Maintenance - WO#44805/ });
    expect(card.className).toContain('bg-jobber-visit');
    expect(card.className).not.toContain('border-dashed');
    expect(within(card).getByText('AL')).toBeTruthy();
    const name = within(card).getByText(/General Maintenance - WO#44805/);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).not.toContain('truncate');

    // An inspection keeps its type's colour: Jobber has no word for a type.
    const inspection = screen.getByRole('button', { name: /12 Elm Ct/ });
    expect(inspection.className).not.toContain('bg-jobber-visit');
    expect(within(inspection).getByText(/12 Elm Ct/).className).toContain('line-clamp-2');
  });

  it("shows what Jobber's popup does: the job, its Details, the whole address and the team (2026-11-25)", async () => {
    asked.days['2026-11-04'] = {
      ...day('2026-11-04', []),
      otherWork: [{ ...omega, jobNumber: '20907', details: 'Hose bib on the left side of house needs to be replaced.', address: '74 San Simeon Dr, Manvel, TX 77578-3287' }],
    };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /General Maintenance - WO#44805/ }));

    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByText('Job #20907')).toBeTruthy();
    expect(within(popover).getByText('Hose bib on the left side of house needs to be replaced.')).toBeTruthy();
    expect(within(popover).getByText('74 San Simeon Dr, Manvel, TX 77578-3287')).toBeTruthy();
    expect(within(popover).getByText('Ada Lane')).toBeTruthy();
    // A day read before the ids were carried: the property and the job are words, with nowhere to send them.
    expect(within(popover).queryByRole('link', { name: 'Job #20907' })).toBeNull();
  });

  /** The office, 2026-12-04, with Jobber's popup beside ours: "in inspection app it is not clickable it should be clickable". */
  it("opens the client's page from the property and the job's page from its number, as Jobber's popup does", async () => {
    asked.days['2026-11-04'] = {
      ...day('2026-11-04', []),
      otherWork: [{ ...omega, jobNumber: '20907', jobId: 'job/20907==', clientId: 'client/7==' }],
    };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /General Maintenance - WO#44805/ }));

    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByRole('link', { name: 'Job #20907' }).getAttribute('href')).toBe('/jobs/jobber?id=job%2F20907%3D%3D');
    expect(within(popover).getByRole('link', { name: omega.property }).getAttribute('href')).toBe('/jobs/jobber/client?id=client%2F7%3D%3D');
  });

  it("is laid out as Jobber's popup, its buttons there and none of them changing Jobber yet (2026-11-25)", async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /General Maintenance - WO#44805/ }));

    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByText('Visit')).toBeTruthy();
    expect(within(popover).getByText('Start')).toBeTruthy();
    // "Completed", ticked or not as in Jobber -- never "Not completed".
    const completed = within(popover).getByRole('checkbox', { name: 'Completed' });
    expect(completed.getAttribute('aria-checked')).toBe('false');
    expect(within(popover).queryByText('Not completed')).toBeNull();
    for (const name of ['Add a technician', 'Remove Ada Lane', 'Find a time', 'Edit', 'Details', 'More', 'Move', 'Close'])
      expect(within(popover).getByRole('button', { name })).toBeTruthy();

    // Ticking it, adding or removing a person, Find a time and Edit say where it is done for now.
    for (const control of [completed, within(popover).getByRole('button', { name: 'Remove Ada Lane' })]) {
      fireEvent.click(control);
      expect(within(popover).getByRole('status').textContent).toContain('Do it in Jobber for now');
      expect(completed.getAttribute('aria-checked')).toBe('false');
    }
    expect(within(popover).getByRole('link', { name: 'Open Jobber’s calendar' }).getAttribute('href')).toBe(
      'https://secure.getjobber.com/schedule/day/2026/11/04',
    );
    expect(within(popover).queryByRole('link', { name: 'Open inspection' })).toBeNull();
  });

  it('is moved by its handle, as Jobber’s is', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /General Maintenance - WO#44805/ }));
    const popover = await screen.findByRole('dialog');

    fireEvent.pointerDown(within(popover).getByRole('button', { name: 'Move' }), { clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 40 });
    fireEvent.pointerUp(window);
    // As `left` and `top`: a transform is what the closing animation sets, and the popup flew back as it faded.
    expect([popover.style.left, popover.style.top]).toEqual(['50px', '30px']);
    expect(popover.style.transform).toBe('');
  });

  it('opens Visit details from Details -- the whole instructions, the job, the team and the tabs -- read only then', async () => {
    details.asked = [];
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /General Maintenance - WO#44805/ }));
    const popover = await screen.findByRole('dialog');
    expect(details.asked).toEqual([]);

    fireEvent.click(within(popover).getByRole('button', { name: 'Details' }));
    const window_ = await screen.findByRole('dialog', { name: 'Visit details' });
    expect(details.asked).toContain('v-omega');
    expect(within(window_).getByText(/Scope of Work - Pest Control/)).toBeTruthy();
    expect(within(window_).getByText('Job # 21118')).toBeTruthy();
    expect(within(window_).getByRole('button', { name: 'Mark Complete' })).toBeTruthy();
    for (const tab of ['Info', 'Client', /Notes/, /Checklists/]) expect(within(window_).getByRole('tab', { name: tab })).toBeTruthy();

    fireEvent.click(within(window_).getByRole('button', { name: 'Mark Complete' }));
    expect(within(window_).getByRole('status').textContent).toContain('Do it in Jobber for now');
  });
});

describe("an inspection's name on the calendar (2026-11-25)", () => {
  it("is Jobber's title for its visit, word for word, with the property under it in the popup", async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({
        inspectionId: 'insp-elm',
        property: '12 Elm Ct',
        jobberVisitId: 'v-elm',
        jobber: { startAt: null, technician: 'Ada Lane', title: '12 Elm Ct - Zone 3 - Occupied Inspection', completed: false },
      }),
      row({ inspectionId: 'insp-oak', property: '9 Oak Ln' }),
    ]);
    mount();

    fireEvent.click(await screen.findByRole('button', { name: /12 Elm Ct - Zone 3 - Occupied Inspection/ }));
    const popover = await screen.findByRole('dialog');
    // Under Details, as Jobber's popup names the property.
    expect(within(popover).getByText('12 Elm Ct')).toBeTruthy();
    // No Jobber visit to name it: the property, as before.
    expect(screen.getByRole('button', { name: /9 Oak Ln/ })).toBeTruthy();
  });
});

describe('a visit with two people on it (2026-11-25)', () => {
  it("is in both their columns on the Day view, as on Jobber's calendar", async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({ inspectionId: 'insp-pair', property: '5826 Wilkins Ln', technicianId: 'tech-a', technicianIds: ['tech-a', 'tech-z'] }),
    ]);
    mount();

    expect(await screen.findAllByRole('button', { name: /5826 Wilkins Ln/ })).toHaveLength(2);
  });
});

describe('the Week view', () => {
  it('runs Sunday to Saturday, and a day’s head opens its Day view', async () => {
    mount({ view: 'week' });
    const heads = await screen.findAllByRole('button', { name: /^Open .* as a day$/ });
    expect(heads.map((head) => head.textContent)).toEqual(['1 Sun', '2 Mon', '3 Tue', '4 Wed', '5 Thu', '6 Fri', '7 Sat']);

    fireEvent.click(heads[3]);
    expect(onChange).toHaveBeenCalledWith({ view: 'day', anchor: '2026-11-04' });
  });

  it('reads the seven days it shows', async () => {
    mount({ view: 'week' });
    await screen.findAllByRole('button', { name: /^Open .* as a day$/ });
    expect([...new Set(asked.dates)].sort()).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
    ]);
  });
});

describe('the Month view', () => {
  it('reads only the month’s own days, not the grey ones either side', async () => {
    mount({ anchor: '2026-11-18', view: 'month' });
    await screen.findAllByRole('button', { name: /^Open .* as a day$/ });
    const dates = [...new Set(asked.dates)];
    expect(dates).toHaveLength(30);
    expect(dates.every((date) => date.startsWith('2026-11-'))).toBe(true);
  });
});

describe('the toolbar', () => {
  it('names the month, and steps by the view', async () => {
    mount({ view: 'week' });
    expect(screen.getByRole('button', { name: 'November 2026, choose a day' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(onChange).toHaveBeenCalledWith({ anchor: '2026-11-11' });
  });

  it('turns the map on and off', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(onChange).toHaveBeenCalledWith({ map: true });
  });

  it('shows the map of the day beside the calendar while it is on', () => {
    mount({ map: true });
    expect(screen.getByText('map of 2026-11-04')).toBeTruthy();
  });
});

/**
 * A click on a person's name at the head of their column (the office,
 * 2026-12-01: "when i click amy wilson or any technician in calendar, it also
 * only shows amy in map").
 */
describe('one person picked for the map', () => {
  it('shows only them on the map, and everyone again on a second click', async () => {
    mount({ map: true });
    const zoe = await screen.findByRole('button', { name: /^Zoe Park/ });
    expect(zoe.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(zoe);
    expect(screen.getByText('map shows only Zoe Park')).toBeTruthy();
    expect(zoe.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Ada Lane/ }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: /^Ada Lane/ }));
    expect(screen.getByText('map shows only Ada Lane')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Ada Lane/ }));
    expect(screen.queryByText(/map shows only/)).toBeNull();
  });

  it('is picked from anywhere in the head of their column, the count of visits too (2026-12-02)', async () => {
    mount({ map: true });
    const head = await screen.findByRole('button', { name: /^Zoe Park/ });
    // The count is part of the same button, not beside it.
    const count = within(head).getByText(/visits?$/);
    fireEvent.click(count);
    expect(screen.getByText('map shows only Zoe Park')).toBeTruthy();
    expect(head.getAttribute('aria-pressed')).toBe('true');
  });

  it("is let go from the map's own way back", async () => {
    mount({ map: true });
    fireEvent.click(await screen.findByRole('button', { name: /^Zoe Park/ }));
    fireEvent.click(screen.getByText('map shows only Zoe Park'));
    expect(screen.queryByText(/map shows only/)).toBeNull();
    expect(screen.getByRole('button', { name: /^Zoe Park/ }).getAttribute('aria-pressed')).toBe('false');
  });

  it('opens the map when it is off', async () => {
    mount({ map: false });
    fireEvent.click(await screen.findByRole('button', { name: /^Zoe Park/ }));
    expect(onChange).toHaveBeenCalledWith({ map: true });
  });
});

/**
 * With the map on, a day is picked for the map and the calendar stays (the
 * office, 2026-11-05: "if we click november 2 it won't click it and it can't be
 * shown in the map cause we can't click it").
 */
describe('a day picked for the map', () => {
  it("shows the week's day on the map from its head, keeping the week", async () => {
    mount({ view: 'week', map: true });
    const heads = await screen.findAllByRole('button', { name: /^Show .* on the map$/ });
    expect(heads.map((head) => head.textContent)).toEqual(['1 Sun', '2 Mon', '3 Tue', '4 Wed', '5 Thu', '6 Fri', '7 Sat']);
    // The day on the map is the one marked.
    expect(heads.map((head) => head.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true', 'false', 'false', 'false']);

    fireEvent.click(heads[1]);
    expect(onChange).toHaveBeenCalledWith({ anchor: '2026-11-02' });
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ view: 'day' }));
  });

  it("picks a day from anywhere on its column, but a visit still opens the visit", async () => {
    mount({ view: 'week', map: true });
    await screen.findAllByRole('button', { name: /^Show .* on the map$/ });
    // The Anytime row: its label, then Sunday to Saturday.
    const anytime = screen.getByText('Anytime').parentElement!;
    fireEvent.click(anytime.children[2]!);
    expect(onChange).toHaveBeenCalledWith({ anchor: '2026-11-02' });

    onChange.mockReset();
    fireEvent.click(await screen.findByRole('button', { name: /12 Elm Ct/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("picks the month's day for the map, while +more still opens the whole day", async () => {
    asked.days['2026-11-18'] = day(
      '2026-11-18',
      ['a', 'b', 'c', 'd', 'e'].map((id) => row({ inspectionId: `insp-${id}`, property: `${id} Example Rd` })),
    );
    mount({ anchor: '2026-11-04', view: 'month', map: true });

    fireEvent.click(await screen.findByRole('button', { name: 'Show Wed 18 on the map' }));
    expect(onChange).toHaveBeenLastCalledWith({ anchor: '2026-11-18' });

    fireEvent.click(await screen.findByRole('button', { name: '+2 more' }));
    expect(onChange).toHaveBeenLastCalledWith({ view: 'day', anchor: '2026-11-18' });
  });

  it('opens the Day view from a head while the map is off, as Jobber does', async () => {
    mount({ view: 'week', map: false });
    fireEvent.click((await screen.findAllByRole('button', { name: /^Open .* as a day$/ }))[1]!);
    expect(onChange).toHaveBeenCalledWith({ view: 'day', anchor: '2026-11-02' });
  });
});

describe('the Unassigned panel', () => {
  it('reads the list only once it is opened, oldest first, and stands beside the calendar, not over the page', async () => {
    mount();
    expect(lists.calls).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Unscheduled\s*3/ }));
    // A column of the page, as Jobber's Unscheduled (2026-12-08): no dialog is opened over it.
    const panel = await screen.findByRole('region', { name: 'Unscheduled' });
    expect(screen.queryByRole('dialog')).toBeNull();
    // A row opens the visit's popup, not the inspection page; the popup is unassigned-panel.test's.
    expect(within(panel).getByRole('button', { name: /5 Unassigned Way/ })).toBeTruthy();
    expect(within(panel).queryByRole('link', { name: /5 Unassigned Way/ })).toBeNull();
    expect(lists.calls[0]).toEqual({ unassignedOnly: true, withScheduledLater: true, page: 1, pageSize: 50, scheduledOrder: 'asc' });
  });

  it('is put away by its own button and by its close', async () => {
    mount();
    const button = screen.getByRole('button', { name: /Unscheduled\s*3/ });
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole('region', { name: 'Unscheduled' })).getByRole('button', { name: 'Close Unscheduled' }));
    expect(screen.queryByRole('region', { name: 'Unscheduled' })).toBeNull();

    fireEvent.click(button);
    expect(await screen.findByRole('region', { name: 'Unscheduled' })).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('region', { name: 'Unscheduled' })).toBeNull();
  });

  it('shares its column with the Work orders: opening one puts the other away', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Work orders' }));
    fireEvent.click(screen.getByRole('button', { name: /Unscheduled\s*3/ }));
    expect(await screen.findByRole('region', { name: 'Unscheduled' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Unscheduled\s*3/ }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('who and when', () => {
  it('names a visit’s technician from the day, when the row itself carries no names', async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({ inspectionId: 'insp-quiet', property: '7 Quiet Way', technicianId: 'tech-a', here: { startAt: null, technician: null } }),
    ]);
    mount({ view: 'week' });
    fireEvent.click(await screen.findByRole('button', { name: /7 Quiet Way/ }));

    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByText('Ada Lane')).toBeTruthy();
    expect(within(popover).queryByText('Unassigned')).toBeNull();
  });

  it('puts a visit with a time on the hours, at its Texas time', async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      // 14:00 UTC is 8:00 AM in Texas on 4 November (CST, UTC-6).
      row({ inspectionId: 'insp-timed', property: '8 Clock St', here: { startAt: '2026-11-04T14:00:00.000Z', technician: 'Ada Lane' } }),
    ]);
    mount();
    const visit = await screen.findByRole('button', { name: /8 Clock St/ });
    expect(visit.textContent).toContain('8:00AM');
    // On the grid, which starts at 8 AM: the top of the first hour, plus its inset.
    expect(visit.style.top).toBe('2px');
    expect(screen.getByText('8 AM')).toBeTruthy();
  });
});

describe('making a job from the Schedule (2026-11-20)', () => {
  beforeEach(() => openNewJob.mockClear());

  it('opens the New job panel on the day shown from the toolbar', async () => {
    mount({ view: 'day' });
    await screen.findByText('12 Elm Ct');
    fireEvent.click(screen.getByRole('button', { name: 'New job' }));

    expect(openNewJob).toHaveBeenCalledWith({ date: '2026-11-04', from: 'from the Schedule' });
  });

  // "Optimize route" (the office, 2026-12-22: "lets use free ... or save in database"): one request to this
  // app for the person and the day; the server works it out by straight line and asks no map provider.
  it('puts a technician’s day in order from a right click on their column, and takes the order off again', async () => {
    mount({ view: 'day' });
    fireEvent.contextMenu(await screen.findByText('Ada Lane', { selector: 'span.truncate' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Optimize route for Ada Lane' }));
    await waitFor(() =>
      expect(sent.calls).toContainEqual({
        path: '/api/v1/admin/schedule/route-order/optimize',
        method: 'POST',
        body: { technicianId: 'tech-a', date: '2026-11-04' },
      }),
    );

    fireEvent.contextMenu(screen.getByText('Ada Lane', { selector: 'span.truncate' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Clear the route order' }));
    await waitFor(() =>
      expect(sent.calls.some((call) => call.method === 'DELETE' && call.path.startsWith('/api/v1/admin/schedule/route-order?'))).toBe(true),
    );
    const cleared = sent.calls.find((call) => call.method === 'DELETE')!;
    expect(cleared.path).toContain('technicianId=tech-a');
    expect(cleared.path).toContain('date=2026-11-04');
  });

  it('offers a new job for the technician whose column is right-clicked on the Day view', async () => {
    mount({ view: 'day' });
    fireEvent.contextMenu(await screen.findByText('Ada Lane', { selector: 'span.truncate' }));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Wednesday, November 4')).toBeTruthy();
    // The Day view is the day already, so it does not offer to open it.
    expect(within(menu).queryByRole('menuitem', { name: 'Open the day' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New job for Ada Lane' }));
    expect(openNewJob).toHaveBeenCalledWith({ date: '2026-11-04', technicianId: 'tech-a', from: 'from the Schedule' });
  });

  it('offers a new job on a day of the month, and the day itself', async () => {
    mount({ view: 'month' });
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'Open Wed 4 as a day' }));

    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New job on this day' }));
    expect(openNewJob).toHaveBeenCalledWith({ date: '2026-11-04', from: 'from the Schedule' });
  });

  it('opens the day, or shows it on the map, from the week', async () => {
    mount({ view: 'week' });
    fireEvent.contextMenu(await screen.findByRole('button', { name: 'Open Wed 4 as a day' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Open the day' }));
    expect(onChange).toHaveBeenCalledWith({ view: 'day', anchor: '2026-11-04' });

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Thu 5 as a day' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Show the day on the map' }));
    expect(onChange).toHaveBeenCalledWith({ map: true, anchor: '2026-11-05' });
  });

  it("draws a job's inspections as one card, with the other kinds counted and named", async () => {
    const job = { id: 'job-1', number: 'J-00042', title: 'Occupied + HVAC', kinds: ['HVAC', 'OCCUPIED'] };
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({ inspectionId: 'insp-occ', inspectionType: 'OCCUPIED', property: '12 Elm Ct', job }),
      row({ inspectionId: 'insp-hvac', inspectionType: 'HVAC', property: '12 Elm Ct', job }),
    ]);
    mount({ view: 'day' });

    const cards = await screen.findAllByRole('button', { name: /12 Elm Ct/ });
    expect(cards).toHaveLength(1);
    expect(within(cards[0]!).getByText('+1')).toBeTruthy();
    fireEvent.click(cards[0]!);
    // The job's title is the visit's, its number is under Details, and the number opens the job (2026-12-21: one popup for every visit).
    expect(await screen.findByText('Occupied + HVAC')).toBeTruthy();
    expect(screen.getByText('HVAC, Occupied')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Job #J-00042' }).getAttribute('href')).toBe('/jobs/job-1');
  });
});

describe('a work order not approved yet (2026-11-26)', () => {
  it('stays off the calendar while nobody is on it -- it waits on the Work orders page -- and an approved one is on it, untagged', async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({
        inspectionId: 'insp-wait',
        property: '12 Elm Ct',
        technicianId: null,
        here: { startAt: null, technician: null },
        workOrder: { approved: false, estimate: null, emergency: false },
      }),
      row({ inspectionId: 'insp-ready', property: '3 Pine Rd', workOrder: { approved: true, estimate: null, emergency: false } }),
    ]);
    mount();

    const ready = await screen.findByRole('button', { name: /3 Pine Rd/ });
    expect(within(ready).queryByText(/Not approved|No estimate/)).toBeNull();
    expect(screen.queryByRole('button', { name: /12 Elm Ct/ })).toBeNull();
  });

  // The office, 2026-12-16: "doesnt matter if approve or not". Dropped on a technician, it must not vanish.
  it('is on the calendar once somebody is on it, in their column', async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({ inspectionId: 'insp-placed', property: '9 Oak Ln', workOrder: { approved: false, estimate: null, emergency: false } }),
    ]);
    mount();

    const placed = await screen.findByRole('button', { name: /9 Oak Ln/ });
    expect(within(placed).getByText('Not approved')).toBeTruthy();
  });
});

/** The office, 2026-12-02: "the team should also be save based on what selectes last session ... also the type and status". */
describe('what is unticked is as this person left it', () => {
  const untickZoe = async () => {
    await screen.findByText('Zoe Park');
    fireEvent.click(screen.getByRole('button', { name: 'Team: All' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Zoe Park/ }));
    expect(screen.queryByRole('button', { name: /9 Oak Ln/ })).toBeNull();
  };

  it('finds the Team as it was left on coming back, and asks the server nothing more for it', async () => {
    const first = mount();
    await untickZoe();
    first.unmount();
    const reads = asked.dates.length;

    mount();
    expect(await screen.findByRole('button', { name: /12 Elm Ct/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /9 Oak Ln/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Team: All' })).toBeNull();
    // Remembering is the browser's: no request made it, and none restores it.
    expect(asked.dates.length).toBeLessThanOrEqual(reads + 1);
  });

  it('is one person’s: somebody else at the same computer finds everybody ticked', async () => {
    const first = mount();
    await untickZoe();
    first.unmount();

    who.id = 'user-2';
    mount();
    expect(await screen.findByRole('button', { name: /9 Oak Ln/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Team: All' })).toBeTruthy();
  });

  it('shows everything when what was stored is not what this wrote', async () => {
    window.localStorage.setItem('tr.schedule.v1:user-1', '{"hidden":{"technicians":"everyone"},"view":7}');
    mount();
    expect(await screen.findByRole('button', { name: /9 Oak Ln/ })).toBeTruthy();
    window.localStorage.setItem('tr.schedule.v1:user-1', 'not json');
    expect(await screen.findByRole('button', { name: 'Team: All' })).toBeTruthy();
  });
});

/** The office, 2026-12-03, with a suggestion for Moses picked: "can you also make the map show the visits of moses during that day?" */
describe('a suggestion picked, on the map', () => {
  const pickFor = (technician: { id: string; name: string } | null) => {
    suggestion.picked = {
      inspectionId: 'insp-wo',
      property: '88 Invented Bend',
      buildingId: 'b-wo',
      technician,
      suggestedDate: '2026-11-06',
      near: null,
    };
  };
  beforeEach(() => {
    asked.days['2026-11-06'] = day('2026-11-06', [
      row({ inspectionId: 'insp-moses', property: '5 Placeholder Run', technicianId: 'tech-m', here: { startAt: null, technician: 'Moses Sample' } }),
    ]);
  });

  it("shows that person's day: the day the suggestion is for, only them, and their stops -- read once, though the calendar is on another day", async () => {
    pickFor({ id: 'tech-m', name: 'Moses Sample' });
    mount({ map: true });
    expect(await screen.findByText('map of 2026-11-04')).toBeTruthy();
    expect(asked.dates).not.toContain('2026-11-06');

    fireEvent.click(screen.getByRole('button', { name: 'Work orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick the suggestion' }));

    expect(await screen.findByText('map of 2026-11-06')).toBeTruthy();
    expect(screen.getByRole('button', { name: /map shows only Moses Sample on / })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('map-stops').textContent).toBe('5 Placeholder Run'));
    expect(asked.dates.filter((date) => date === '2026-11-06')).toHaveLength(1);
    // The calendar itself stays where it was.
    expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ anchor: '2026-11-06' }));

    // Letting go of them lets go of the suggestion: the map is the calendar's day again, with everybody.
    fireEvent.click(screen.getByRole('button', { name: /map shows only Moses Sample on / }));
    expect(await screen.findByText('map of 2026-11-04')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /map shows only/ })).toBeNull();
  });

  it('leaves the map on the calendar’s day for a suggestion with nobody to send', async () => {
    pickFor(null);
    mount({ map: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Work orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick the suggestion' }));

    expect(await screen.findByText('map of 2026-11-04')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /map shows only/ })).toBeNull();
    expect(asked.dates).not.toContain('2026-11-06');
  });
});

/** The office, 2026-12-03, after a visit was dragged in Jobber from one person to another: "it duplicates here, there are two sitella now". */
describe('a visit Jobber has given to somebody else', () => {
  it("is drawn once, in Jobber's person's column, with their name on it", async () => {
    asked.days['2026-11-04'] = day('2026-11-04', [
      row({
        inspectionId: 'insp-moved',
        jobberVisitId: 'v-moved',
        property: '16 Invented Ct',
        // Here it is still Ada's; the day says its column is Zoe's, as Jobber has it.
        technicianId: 'tech-a',
        technicianIds: ['tech-z'],
        here: { startAt: null, technician: 'Ada Lane' },
        jobber: { startAt: null, technician: 'Zoe Park', title: '16 Invented Ct - Zone 3 - Move in inspection', completed: false },
        state: 'TECHNICIAN_DIFFERS',
        differences: ['Jobber has Zoe Park, here Ada Lane'],
      }),
    ]);
    mount();
    const cards = await screen.findAllByRole('button', { name: /16 Invented Ct/ });
    expect(cards).toHaveLength(1);
    // The disc on the card is the column's person, not the one it was taken from.
    expect(cards[0]!.textContent).toContain('ZP');
    expect(cards[0]!.textContent).not.toContain('AL');
  });
});

/** The office, 2026-12-03: "can we make the card likee draggable? the same as in jobber ... just drag". People invented. */
const sent = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  team: ['user-ada'],
  /** The visit's schedule as the office left it; null for one day, Anytime. */
  schedule: null as { startDate: string; endDate: string; startTime: string | null; endTime: string | null } | null,
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: async (path: string, init: { method?: string; body?: string } = {}) => {
    // The day's timesheet, for when the technician was on site (2026-12-29): a read of this app's own, not a change.
    if (!init.method && path.includes('/time-tracking/timesheet')) return { visits: [] };
    sent.calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    if (path.endsWith('/day/people'))
      return [
        { jobberUserId: 'user-ada', name: 'Ada Lane', email: null, technicianId: 'tech-a' },
        { jobberUserId: 'user-zoe', name: 'Zoe Park', email: null, technicianId: 'tech-z' },
      ];
    if (path.endsWith('/editable'))
      return {
        jobberVisitId: 'v-9',
        title: '40 Jobber St - Zone 2',
        instructions: '',
        schedule: sent.schedule ?? { startDate: '2026-11-04', endDate: '2026-11-04', startTime: null, endTime: null },
        team: sent.team.map((jobberUserId) => ({ jobberUserId, name: jobberUserId, email: null })),
        completed: false,
        inspectionId: null,
        change: null,
      };
    return { queued: false };
  },
}));

describe('a card dragged to another column', () => {
  const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
  const switchOn = (mode: 'test' | 'off') => {
    (asked.days['2026-11-04'] as { scheduleEdits?: string }).scheduleEdits = mode;
  };
  const writes = () => sent.calls.filter((call) => call.method !== 'GET');
  beforeEach(() => {
    sent.calls = [];
    sent.team = ['user-ada'];
  });

  it("goes to the person it is dropped on: Jobber's visit only, by the visit's own team change, and nothing until it is let go", async () => {
    switchOn('test');
    mount();
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBe('true');
    // A visit only here can be picked up too (2026-12-21: "when in app or not in jobber i cant drag it!").
    expect(screen.getByRole('button', { name: /12 Elm Ct/ }).getAttribute('draggable')).toBe('true');

    fireEvent.dragStart(card, data());
    const zoe = document.querySelector('[data-drop-anytime="tech-z"]')!;
    fireEvent.dragOver(zoe, data());
    expect(sent.calls).toEqual([]);

    fireEvent.drop(zoe, data());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: '/api/v1/admin/integrations/jobber/day/visits/v-9/team',
      method: 'PUT',
      body: { jobberUserIds: ['user-zoe'] },
    });
    // One read of the people and one of the visit; the time was not touched.
    expect(sent.calls.filter((call) => call.method === 'GET').map((call) => call.path.split('/day/')[1])).toEqual(['people', 'visits/v-9/editable']);
  });

  // The office, 2026-12-18, of three work orders assigned here with no visit in Jobber: "is there a way we can make them drag ?"
  it('a work order only here goes to the technician it is dropped on, by one reassignment, and stays put on its own column or on nobody', async () => {
    const today = asked.days['2026-11-04'] as { rows: JobberDayRow[] };
    today.rows.push(
      row({
        inspectionId: 'insp-wo',
        property: '7 Order Way',
        inspectionType: 'MAINTENANCE',
        state: 'NOT_IN_JOBBER',
        differences: ['Not booked in Jobber'],
        workOrder: { approved: true, estimate: null, emergency: false },
      } as Partial<JobberDayRow>),
    );
    // Whatever the Schedule's own switch is at: this is the work order's reassignment, not a Jobber visit's edit.
    switchOn('off');
    mount();
    const card = await screen.findByRole('button', { name: /7 Order Way/ });
    expect(card.getAttribute('draggable')).toBe('true');
    // A visit only here can be picked up too (2026-12-21: "when in app or not in jobber i cant drag it!").
    expect(screen.getByRole('button', { name: /12 Elm Ct/ }).getAttribute('draggable')).toBe('true');

    // Unassigned: nothing is sent.
    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-anytime="nobody"]')!, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes()).toEqual([]);

    // Its own column: never a reassignment. At most its new place in that list is saved (2026-12-23:
    // "why i cant drag? it keeps on coming back"), as the ids of this app's own cards, top to bottom.
    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-anytime="tech-a"]')!, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const placed = writes();
    expect(placed.every((write) => write.path === '/api/v1/admin/schedule/route-order/by-hand')).toBe(true);
    for (const write of placed) expect((write.body as { ids: string[] }).ids).toContain('insp-wo');

    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-anytime="tech-z"]')!, data());
    await waitFor(() => expect(writes()).toHaveLength(placed.length + 1));
    expect(writes().at(-1)).toMatchObject({
      path: '/api/v1/admin/inspections/insp-wo/reassign',
      method: 'POST',
      body: { technicianId: 'tech-z', reason: 'Dragged on the Schedule' },
    });
  });

  it('sends nothing when it is let go in its own column, and takes it off everyone on Unassigned', async () => {
    switchOn('test');
    mount();
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-anytime="tech-a"]')!, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.calls).toEqual([]);

    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-anytime="nobody"], [data-drop-anytime="nobody"], [data-drop-anytime=""]') ?? document.querySelectorAll('[data-drop-anytime]')[0]!, data());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ jobberUserIds: [] });
  });

  // The office, 2026-12-08: "can we able to drag it even though it is done?"
  it('can be picked up once it is done, to be put in order, and stays with its person: dropped on another, nothing is sent', async () => {
    switchOn('test');
    const rows = (asked.days['2026-11-04'] as JobberDayComparison).rows;
    const visit = rows.find((entry) => entry.jobberVisitId === 'v-9')!;
    const before = visit.jobber;
    visit.jobber = { ...visit.jobber!, completed: true };
    try {
      mount();
      const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
      expect(card.getAttribute('draggable')).toBe('true');

      fireEvent.dragStart(card, data());
      fireEvent.drop(document.querySelector('[data-drop-anytime="tech-z"]')!, data());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent.calls).toEqual([]);
    } finally {
      visit.jobber = before;
    }
  });

  it('cannot be dragged while the Schedule changes nothing', async () => {
    switchOn('off');
    mount();
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBeNull();
    expect(document.querySelector('[data-drop-anytime]')).toBeNull();
  });
});

/**
 * The office, 2026-12-04, dragging a card among Amy's four Anytime visits with
 * the map open: "when dragging the cards in calendar for route optimiziation,
 * the map should also change ... it follow the order of the card". Places invented.
 */
describe("a card dragged up or down its own Anytime list", () => {
  const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
  // jsdom has no DragEvent, so where the pointer is has to be put on the event by hand.
  const at = (kind: 'dragOver' | 'drop', target: Element, clientY: number) => {
    const event = createEvent[kind](target, data());
    Object.defineProperty(event, 'clientY', { value: clientY });
    fireEvent(target, event);
  };
  const work = (id: string, property: string, order: number) =>
    row({
      inspectionId: null,
      jobberVisitId: id,
      key: `work:${id}`,
      property,
      technicianId: 'tech-a',
      status: null,
      here: null,
      jobber: { startAt: null, technician: 'Ada Lane', title: property, completed: false, order },
      jobberWork: true,
    });
  const writes = () => sent.calls.filter((call) => call.method !== 'GET');
  beforeEach(() => {
    sent.calls = [];
    asked.days['2026-11-04'] = {
      ...day('2026-11-04', [work('v-1', '1 First St', 4), work('v-2', '2 Second St', 9), work('v-3', '3 Third St', 12)]),
      scheduleEdits: 'test',
    };
  });

  it("saves the new order in one request, of the visits whose place changed, and reads nothing of Jobber's for it", async () => {
    mount({ map: true });
    const third = await screen.findByRole('button', { name: /3 Third St/ });
    // The map's stops are the calendar's rows, in the calendar's order.
    expect(screen.getByTestId('map-stops').textContent).toBe('1 First St | 2 Second St | 3 Third St');

    fireEvent.dragStart(third, data());
    const ada = document.querySelector('[data-drop-anytime="tech-a"]')!;
    // Above the middle of every other card: the top of the list.
    at('dragOver', ada, -1);
    expect(document.querySelector('[data-insert-mark]')).not.toBeNull();
    expect(sent.calls).toEqual([]);

    at('drop', ada, -1);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(sent.calls).toEqual([
      {
        path: '/api/v1/admin/integrations/jobber/day/order',
        method: 'PUT',
        body: {
          visits: [
            { jobberVisitId: 'v-3', order: 4 },
            { jobberVisitId: 'v-1', order: 9 },
            { jobberVisitId: 'v-2', order: 12 },
          ],
        },
      },
    ]);
    expect(document.querySelector('[data-insert-mark]')).toBeNull();
  });

  it('sends nothing when the card is let go where it already was', async () => {
    mount();
    const third = await screen.findByRole('button', { name: /3 Third St/ });
    fireEvent.dragStart(third, data());
    const ada = document.querySelector('[data-drop-anytime="tech-a"]')!;
    // Below the middle of every other card: the foot of the list, where it is.
    at('dragOver', ada, 5);
    at('drop', ada, 5);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.calls).toEqual([]);
  });

  it("is the other column's change, not an order, when it is dropped on somebody else", async () => {
    mount();
    const third = await screen.findByRole('button', { name: /3 Third St/ });
    fireEvent.dragStart(third, data());
    const zoe = document.querySelector('[data-drop-anytime="tech-z"]')!;
    at('dragOver', zoe, -1);
    // The whole ground is lit; there is no line to land on in a list it is not in.
    expect(document.querySelector('[data-insert-mark]')).toBeNull();
    at('drop', zoe, -1);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.path).toBe('/api/v1/admin/integrations/jobber/day/visits/v-3/team');
  });
});

/**
 * The office, 2026-12-08, on production's Week view, after the tutorial had
 * shown a card dragged on the Day view: "the schedules are dragabble but here
 * in the current version, it's not dragable ... drag to date or technician to
 * reasign or reschedule". A day's column is a day there, so a card let go on
 * another one is that day's. Places invented.
 */
describe('a card dragged to another day on the Week view', () => {
  const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
  // jsdom has no DragEvent, so where the pointer is has to be put on the event by hand.
  const at = (kind: 'dragOver' | 'drop', target: Element, clientY: number) => {
    const event = createEvent[kind](target, data());
    Object.defineProperty(event, 'clientY', { value: clientY });
    fireEvent(target, event);
  };
  const switchOn = (mode: 'test' | 'off') => {
    (asked.days['2026-11-04'] as { scheduleEdits?: string }).scheduleEdits = mode;
  };
  const writes = () => sent.calls.filter((call) => call.method !== 'GET');
  const reads = () => sent.calls.filter((call) => call.method === 'GET').map((call) => call.path.split('/day/')[1]);
  beforeEach(() => {
    sent.calls = [];
    sent.team = ['user-ada'];
    sent.schedule = null;
  });

  it("moves Jobber's visit to the day it is let go on, by the visit's own schedule change, and nothing until then", async () => {
    switchOn('test');
    mount({ view: 'week' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBe('true');
    // A visit only here can be picked up too (2026-12-21: "when in app or not in jobber i cant drag it!").
    expect(screen.getByRole('button', { name: /12 Elm Ct/ }).getAttribute('draggable')).toBe('true');
    // A day is somewhere to drop only while a card is in the air.
    expect(document.querySelector('[data-drop-day]')).toBeNull();

    fireEvent.dragStart(card, data());
    const friday = document.querySelector('[data-drop-day="2026-11-06"]')!;
    fireEvent.dragOver(friday, data());
    expect(friday.className).toContain('ring-2');
    expect(sent.calls).toEqual([]);

    fireEvent.drop(friday, data());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: '/api/v1/admin/integrations/jobber/day/visits/v-9/schedule',
      method: 'PUT',
      body: { startDate: '2026-11-06', endDate: '2026-11-06', startTime: null, endTime: null },
    });
    // One read, of the visit as the office left it. Who is on it is neither read nor changed.
    expect(reads()).toEqual(['visits/v-9/editable']);
    expect(document.querySelector('[data-drop-day]')).toBeNull();
  });

  it('reads nothing and sends nothing when it is let go on its own day', async () => {
    switchOn('test');
    mount({ view: 'week' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    fireEvent.dragStart(card, data());
    const own = document.querySelector('[data-drop-day="2026-11-04"]')!;
    fireEvent.dragOver(own, data());
    // Not lit: letting it go here changes nothing.
    expect(own.className).not.toContain('ring-2');
    fireEvent.drop(own, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.calls).toEqual([]);
  });

  it('keeps the length of a visit of several days, and takes its clock time off on the Anytime row', async () => {
    switchOn('test');
    // As the office left it: two days, from nine. The card is drawn on its first.
    sent.schedule = { startDate: '2026-11-04', endDate: '2026-11-05', startTime: '09:00', endTime: '10:00' };
    mount({ view: 'week' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    fireEvent.dragStart(card, data());
    fireEvent.drop(document.querySelector('[data-drop-day="2026-11-02"]')!, data());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toEqual({ startDate: '2026-11-02', endDate: '2026-11-03', startTime: null, endTime: null });
  });

  it("starts at the hour it is let go on, on another day's hours", async () => {
    switchOn('test');
    // Somebody's visit at 10 AM in Texas, so the week has hours to drop on: 8 AM to 5 PM.
    asked.days['2026-11-05'] = day('2026-11-05', [
      row({
        inspectionId: null,
        jobberVisitId: 'v-10',
        key: 'jobber:v-10',
        property: '7 Timed Trl',
        status: null,
        here: null,
        jobber: { startAt: '2026-11-05T16:00:00.000Z', technician: 'Ada Lane', title: '7 Timed Trl - Zone 4', completed: false },
      }),
    ]);
    mount({ view: 'week' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    await screen.findByRole('button', { name: /7 Timed Trl/ });
    fireEvent.dragStart(card, data());
    const friday = document.querySelector('[data-drop-hours="2026-11-06"]')!;
    // Two and a half hours down a grid that starts at eight: half past ten.
    at('dragOver', friday, 120);
    expect(friday.textContent).toContain('10:30');
    expect(sent.calls).toEqual([]);
    at('drop', friday, 120);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: '/api/v1/admin/integrations/jobber/day/visits/v-9/schedule',
      method: 'PUT',
      body: { startDate: '2026-11-06', endDate: '2026-11-06', startTime: '10:30', endTime: '11:30' },
    });
  });

  it('cannot be dragged while the Schedule changes nothing, nor once it is done', async () => {
    switchOn('off');
    const { unmount } = mount({ view: 'week' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBeNull();
    fireEvent.dragStart(card, data());
    expect(document.querySelector('[data-drop-day]')).toBeNull();
    unmount();

    switchOn('test');
    const rows = (asked.days['2026-11-04'] as JobberDayComparison).rows;
    const visit = rows.find((entry) => entry.jobberVisitId === 'v-9')!;
    visit.jobber = { ...visit.jobber!, completed: true };
    mount({ view: 'week' });
    expect((await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ })).getAttribute('draggable')).toBeNull();
  });
});

/**
 * The office, 2026-12-08, once the Week view's cards could be dragged: the
 * Month view's too. A day there has no Anytime row and no hours, so a card let
 * go on another day is that day's at the time it had. Places invented.
 */
describe('a card dragged to another day on the Month view', () => {
  const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
  const writes = () => sent.calls.filter((call) => call.method !== 'GET');
  const reads = () => sent.calls.filter((call) => call.method === 'GET').map((call) => call.path.split('/day/')[1]);
  const fourth = (scheduleEdits: 'test' | 'off') => ({
    // Two cards, so both show: a day of the month shows three.
    ...day('2026-11-04', [
      row({ inspectionId: 'insp-ada', property: '12 Elm Ct' }),
      row({
        inspectionId: null,
        jobberVisitId: 'v-9',
        key: 'jobber:v-9',
        property: '40 Jobber St',
        status: null,
        here: null,
        jobber: { startAt: null, technician: 'Ada Lane', title: '40 Jobber St - Zone 2', completed: false },
        state: 'ONLY_IN_JOBBER',
        differences: ['Only in Jobber'],
      }),
    ]),
    scheduleEdits,
  });
  beforeEach(() => {
    sent.calls = [];
    sent.team = ['user-ada'];
    sent.schedule = null;
    asked.days['2026-11-04'] = fourth('test');
  });

  it("moves Jobber's visit to the day it is let go on, at the time it had, and nothing until then", async () => {
    // As the office left it: from nine, for an hour and a half.
    sent.schedule = { startDate: '2026-11-04', endDate: '2026-11-04', startTime: '09:00', endTime: '10:30' };
    mount({ view: 'month' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBe('true');
    // A visit only here can be picked up too (2026-12-21: "when in app or not in jobber i cant drag it!").
    expect(screen.getByRole('button', { name: /12 Elm Ct/ }).getAttribute('draggable')).toBe('true');
    expect(document.querySelector('[data-drop-day]')).toBeNull();

    fireEvent.dragStart(card, data());
    // November's own thirty days take a drop; the grey days of December in its last week do not.
    expect(document.querySelectorAll('[data-drop-day]')).toHaveLength(30);
    expect(document.querySelector('[data-drop-day="2026-12-01"]')).toBeNull();
    const twentieth = document.querySelector('[data-drop-day="2026-11-20"]')!;
    fireEvent.dragOver(twentieth, data());
    expect(twentieth.className).toContain('ring-2');
    expect(sent.calls).toEqual([]);

    fireEvent.drop(twentieth, data());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      path: '/api/v1/admin/integrations/jobber/day/visits/v-9/schedule',
      method: 'PUT',
      body: { startDate: '2026-11-20', endDate: '2026-11-20', startTime: '09:00', endTime: '10:30' },
    });
    // One read, of the visit as the office left it. Who is on it is neither read nor changed.
    expect(reads()).toEqual(['visits/v-9/editable']);
    expect(document.querySelector('[data-drop-day]')).toBeNull();
  });

  it('reads nothing and sends nothing when it is let go on its own day', async () => {
    mount({ view: 'month' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    fireEvent.dragStart(card, data());
    const own = document.querySelector('[data-drop-day="2026-11-04"]')!;
    fireEvent.dragOver(own, data());
    // Not lit: letting it go here changes nothing.
    expect(own.className).not.toContain('ring-2');
    fireEvent.drop(own, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.calls).toEqual([]);
  });

  it('cannot be dragged while the Schedule changes nothing', async () => {
    asked.days['2026-11-04'] = fourth('off');
    mount({ view: 'month' });
    const card = await screen.findByRole('button', { name: /40 Jobber St - Zone 2/ });
    expect(card.getAttribute('draggable')).toBeNull();
    fireEvent.dragStart(card, data());
    expect(document.querySelector('[data-drop-day]')).toBeNull();
  });
});

/**
 * The office, 2026-12-16: "can we make it like able to drag? in ai suggestion
 * and unscheduled section?". What a drop then does is the drag's own test;
 * here, that the calendar's grounds take the card.
 */
describe('a waiting work order dragged from the panel beside the calendar', () => {
  const data = () => ({ dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' } });
  const grounds = () => [...document.querySelectorAll('[data-drop-waiting]')].map((ground) => ground.getAttribute('data-drop-waiting'));
  const pickUp = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Work orders' }));
    fireEvent.dragStart(screen.getByText('drag the suggestion'), data());
  };

  it("is taken by each technician's column on the Day view and not by Unassigned, only while it is dragged", async () => {
    mount();
    await screen.findByText('Zoe Park');
    expect(grounds()).toEqual([]);

    await pickUp();
    expect([...grounds()].sort()).toEqual(['tech-a', 'tech-z']);

    const zoe = document.querySelector('[data-drop-waiting="tech-z"]')!;
    fireEvent.dragOver(zoe, data());
    expect(zoe.className).toContain('ring-primary');

    fireEvent.dragEnd(screen.getByText('drag the suggestion'), data());
    expect(grounds()).toEqual([]);
  });

  it('is not put on a day already past: nothing is asked and nothing is sent', async () => {
    sent.calls = [];
    mount();
    await screen.findByText('Zoe Park');
    await pickUp();

    fireEvent.drop(document.querySelector('[data-drop-waiting="tech-z"]')!, data());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('is taken by the days of the Week view and of the Month view', async () => {
    const week = mount({ view: 'week' });
    await pickUp();
    await waitFor(() => expect(grounds()).toHaveLength(7));
    expect(grounds()).toContain('2026-11-04');
    week.unmount();

    mount({ view: 'month' });
    await pickUp();
    // The month's own days, and none of the grey days of the weeks around it.
    await waitFor(() => expect(grounds()).toHaveLength(30));
    expect(grounds()).toContain('2026-11-30');
  });
});
