import type { AdminInspection, JobberUnscheduledVisit, WorkOrderSuggestion } from '@texasrenters/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createHoverStore, ScheduleHoverContext } from '@/lib/schedule-hover';

import { UnassignedButton, UnassignedPanel } from './unassigned-panel';
import { WaitingDragProvider } from './waiting-drag';

/**
 * The Unassigned panel is Jobber's Unscheduled (the office, 2026-12-08, with
 * Jobber's panel: "make unassigned the same as unscheduled also put it there
 * not in side also the pop up should be the same"): a column of cards, each
 * opening the visit's popup -- never the inspection page for a work order
 * ("when i clicked maintenance it goes to inspection"). Addresses and the
 * repair invented.
 */

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  workOrderReads: [] as string[],
  visitReads: [] as string[],
  lists: [] as unknown[],
  total: 2,
  inJobber: [] as JobberUnscheduledVisit[],
  suggestions: [] as WorkOrderSuggestion[],
  assigned: [] as string[],
  refuse: null as string | null,
}));

/** One of Jobber's visits with no day, as the server hands it. */
const unscheduled = (over: Partial<JobberUnscheduledVisit>): JobberUnscheduledVisit => ({
  jobberVisitId: 'v-1',
  title: '56 Invented Rd - Winterization - #90002',
  property: '56 Invented Rd',
  buildingId: null,
  team: ['Ada Lane'],
  technicianIds: ['tech-a'],
  createdAt: '2026-11-25T15:00:00Z',
  inspectionId: null,
  waitingHere: false,
  jobNumber: '90300',
  jobId: 'job 9',
  clientId: 'client 9',
  details: 'Wrap the outside pipes.',
  address: '56 Invented Rd, Katy, TX 00000',
  ...over,
});

const visit = (over: Partial<AdminInspection>): AdminInspection =>
  ({
    id: 'visit-1',
    status: 'SCHEDULED',
    inspectionType: 'MAINTENANCE',
    scheduledAt: '2026-11-20T00:00:00.000Z',
    propertywareBuilding: { id: 'b-1', name: '12 Sample St', addressLine1: '12 Sample St', city: 'Humble', state: 'TX' },
    propertywareUnit: null,
    assignments: [],
    ...over,
  }) as AdminInspection;

const repair = visit({
  id: 'repair-1',
  workOrderNumber: 90001,
  jobberClientId: 'client 1',
  jobberJobId: 'job 1',
  jobberJobNumber: '90210',
});
const occupied = visit({
  id: 'occupied-1',
  jobberJobId: null,
  inspectionType: 'OCCUPIED',
  propertywareBuilding: { id: 'b-2', name: '34 Example Ave', addressLine1: '34 Example Ave', city: 'Katy', state: 'TX' },
});

vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (name: string) => state.permissions.has(name) }) }));
vi.mock('@/lib/queries', () => ({
  useUnassignedCount: () => ({ data: 2 }),
  useAssignSuggestedWorkOrder: () => {
    const run = async (id: string) => {
      if (state.refuse === id) throw new Error('Somebody is already on this work order.');
      state.assigned.push(id);
      return { inspectionId: id, technician: { id: 'tech-a', name: 'Ada Lane' }, date: '2026-12-11', sentToJobber: false };
    };
    return {
      isPending: false,
      isError: false,
      error: null,
      mutateAsync: run,
      mutate: (id: string, options?: { onSuccess?: (done: unknown) => void }) => void run(id).then((done) => options?.onSuccess?.(done)),
    };
  },
  useJobberUnscheduled: () => ({ data: { visits: state.inJobber, more: false, readAt: '2026-12-10T12:00:00Z' } }),
  useInspections: (query: unknown) => {
    state.lists.push(query);
    return { isError: false, isLoading: false, data: { items: [repair, occupied], total: state.total } };
  },
  useInspection: (id: string) => {
    state.visitReads.push(id);
    return { data: { id } };
  },
  useInspectionWorkOrder: (id: string) => {
    if (id) state.workOrderReads.push(id);
    return id
      ? { isLoading: false, data: { number: 90001, description: 'The back fence leans and needs resetting.', address: null } }
      : { isLoading: false, data: undefined };
  },
}));
vi.mock('./ai-suggestions-card', () => ({
  useWorkOrderSuggestions: () => ({ data: { mode: 'suggest', items: state.suggestions, more: false } }),
  dayWords: () => 'Ada Lane is 2 mi away that day',
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/work-order-dialog', () => ({
  isWorkOrderVisit: (row: { inspectionType?: string | null }) =>
    row.inspectionType === 'MAINTENANCE' || row.inspectionType === 'PEST_CONTROL',
  WorkOrderDialog: ({ inspectionId }: { inspectionId: string }) => <div>work order window for {inspectionId}</div>,
}));
vi.mock('@/components/assignment-dialog', () => ({
  AssignmentDialog: ({ inspectionId, subject }: { inspectionId: string; subject?: string }) => (
    <div>
      assigning {subject} {inspectionId}
    </div>
  ),
}));
vi.mock('@/components/inspection-actions-dialogs', () => ({
  InspectionEditDialog: ({ inspection }: { inspection: { id: string } }) => <div>editing {inspection.id}</div>,
}));
vi.mock('./find-a-time-dialog', () => ({
  FindATimeDialog: ({ row }: { row: { inspectionId: string; technicianId: string | null } }) => (
    <div>
      finding a time for {row.inspectionId}, on it: {row.technicianId ?? 'nobody'}
    </div>
  ),
}));
vi.mock('@/components/inspection-workflow', () => ({
  MarkCompleteDialog: ({ inspectionId }: { inspectionId: string }) => <div>marking {inspectionId} done</div>,
}));

beforeEach(() => {
  state.permissions = new Set(['inspections:read', 'inspections:assign', 'inspections:manage', 'inspections:finalize']);
  state.workOrderReads = [];
  state.visitReads = [];
  state.lists = [];
  state.total = 2;
  state.inJobber = [];
  state.suggestions = [];
  state.assigned = [];
  state.refuse = null;
});

const mount = () => render(<UnassignedPanel onClose={() => {}} />);

/** The office, 2026-12-21: "when cursor is point to card in section unscheduled and ai ... highlight and point the map icon". */
describe('an unscheduled card the pointer is on', () => {
  it('tells the map which property to mark, for a visit waiting here and for one of Jobber’s', () => {
    const store = createHoverStore();
    state.inJobber = [unscheduled({ jobberVisitId: 'v-house', title: 'Ada’s House', buildingId: 'b-9' }), unscheduled({ jobberVisitId: 'v-nowhere', title: 'Nowhere yet', buildingId: null })];
    render(
      <ScheduleHoverContext.Provider value={store}>
        <UnassignedPanel onClose={() => {}} />
      </ScheduleHoverContext.Provider>,
    );

    fireEvent.mouseEnter(card(/12 Sample St - Maintenance - #90001/));
    expect(store.get()).toMatchObject({ key: 'unscheduled:repair-1', buildingId: 'b-1', label: 'Unscheduled', waiting: true });
    fireEvent.mouseLeave(card(/12 Sample St - Maintenance - #90001/));
    expect(store.get()).toBeNull();

    fireEvent.mouseEnter(card(/Ada’s House/));
    expect(store.get()).toMatchObject({ key: 'unscheduled:jobber:v-house', buildingId: 'b-9', label: 'Unscheduled', waiting: true });
    // One with no property here has no pin to mark: the last mark is let go rather than left on another card's pin.
    fireEvent.mouseLeave(card(/Ada’s House/));
    fireEvent.mouseEnter(card(/Nowhere yet/));
    expect(store.get()).toBeNull();
  });

  it('does nothing with no map beside it', () => {
    mount();
    fireEvent.mouseEnter(card(/12 Sample St - Maintenance - #90001/));
    expect(screen.getByRole('region', { name: 'Unscheduled' })).toBeInTheDocument();
  });
});
const card = (name: RegExp) => screen.getByRole('button', { name });
const openRepair = () => {
  mount();
  fireEvent.click(card(/12 Sample St - Maintenance - #90001/));
  return within(screen.getByRole('dialog'));
};
const openOccupied = () => {
  mount();
  fireEvent.click(card(/34 Example Ave - Occupied/));
  return within(screen.getByRole('dialog'));
};

describe('the toolbar’s Unassigned button', () => {
  it('says how many are waiting and whether the panel is open', () => {
    render(<UnassignedButton onToggle={() => {}} open />);
    const button = screen.getByRole('button', { name: /Unscheduled\s*2/ });
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('is not there for somebody who may not read inspections', () => {
    state.permissions = new Set();
    render(<UnassignedButton onToggle={() => {}} open={false} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the Unassigned panel', () => {
  it('is a panel of the page with its count, as Jobber’s Unscheduled, and not a window over it', () => {
    mount();
    const panel = screen.getByRole('region', { name: 'Unscheduled' });
    expect(within(panel).getByText('2')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.lists.at(-1)).toEqual({ unassignedOnly: true, withScheduledLater: true, page: 1, pageSize: 50, scheduledOrder: 'asc' });
  });

  it('names a card as Jobber does: the place, the work and its number', () => {
    mount();
    expect(card(/12 Sample St - Maintenance - #90001/)).toBeInTheDocument();
    expect(card(/34 Example Ave - Occupied/)).toBeInTheDocument();
  });

  it('reads oldest first until Newest first is chosen', () => {
    mount();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Order' }), { key: 'ArrowDown' });
    fireEvent.click(screen.getByRole('option', { name: 'Newest first' }));
    expect(state.lists.at(-1)).toEqual({ unassignedOnly: true, withScheduledLater: true, page: 1, pageSize: 50, scheduledOrder: 'desc' });
  });

  it('says how many more there are than it lists, and where they all are', () => {
    state.total = 60;
    mount();
    expect(screen.getByText(/58 more/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All of them on Inspections' })).toHaveAttribute(
      'href',
      '/inspections?tech=unassigned&day=all',
    );
  });

  it('reads no work order until a popup is opened', () => {
    mount();
    expect(state.workOrderReads).toEqual([]);
  });
});

/**
 * The office, 2026-12-10, with Jobber's panel beside ours: "in jobber the
 * unscheduled is already assigned by technicians, so when select or filter by
 * team the unscheduled card also change".
 */
describe('Jobber’s unscheduled visits in the panel', () => {
  const ofTheRepair = unscheduled({
    jobberVisitId: 'v-repair',
    jobId: 'job 1',
    inspectionId: 'repair-1',
    waitingHere: true,
    team: ['Ben Sample'],
    technicianIds: ['tech-b'],
  });

  // The office, 2026-12-15, with Jobber's panel of thirteen beside ours of none: "house card should also visible in
  // inspection app ... show the jobs in unscheduled section, when tech is assign on that job, but no scheduled yet".
  it('lists what Jobber alone has as Jobber’s card: a house card, and a work order somebody is already on here', () => {
    state.inJobber = [
      unscheduled({ jobberVisitId: 'v-house', title: 'Ada’s House', property: 'Ada’s House', jobId: null, jobNumber: null, clientId: null }),
      unscheduled({ jobberVisitId: 'v-on', inspectionId: 'elsewhere-1' }),
    ];
    mount();
    expect(within(screen.getByRole('region', { name: 'Unscheduled' })).getByText('4')).toBeInTheDocument();
    expect(card(/Ada’s House/)).toBeInTheDocument();

    fireEvent.click(card(/56 Invented Rd - Winterization - #90002/));
    const popup = within(screen.getByRole('dialog'));
    expect(popup.getByText('Visit · in Jobber')).toBeInTheDocument();
    expect(popup.getByText('Ada Lane')).toBeInTheDocument();
    expect(popup.getByText('Unscheduled')).toBeInTheDocument();
    expect(popup.getByText('Wrap the outside pipes.')).toBeInTheDocument();
    expect(popup.getByRole('link', { name: 'Job #90300' })).toBeInTheDocument();
    expect(popup.getByRole('link', { name: 'Open the work order’s page' })).toHaveAttribute('href', '/inspections/elsewhere-1');
    // Read-only: it is given its day, and its people, in Jobber.
    expect(popup.queryByRole('button', { name: 'Add a technician' })).toBeNull();
    expect(popup.queryByRole('checkbox')).toBeNull();
  });

  it('puts Jobber’s cards among the waiting ones in the order chosen', () => {
    state.inJobber = [unscheduled({})];
    mount();
    const names = () => screen.getAllByRole('button', { name: / - / }).map((button) => button.textContent ?? '');
    // The waiting two are of Nov 20; Jobber made its visit on Nov 25.
    expect(names().at(-1)).toContain('56 Invented Rd');
    fireEvent.click(screen.getByRole('combobox', { name: 'Order' }));
    fireEvent.click(screen.getByRole('option', { name: 'Newest first' }));
    expect(names()[0]).toContain('56 Invented Rd');
  });

  it('draws a work order here and Jobber’s visit of its job as one card, with Jobber’s person on it', () => {
    state.inJobber = [ofTheRepair];
    mount();
    expect(within(screen.getByRole('region', { name: 'Unscheduled' })).getByText('2')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /12 Sample St/ })).toHaveLength(1);
    fireEvent.click(card(/12 Sample St - Maintenance - #90001/));
    const popup = within(screen.getByRole('dialog'));
    expect(popup.getByText('Ben Sample')).toBeInTheDocument();
    expect(popup.queryByText('Unassigned')).toBeNull();
    expect(popup.getByText(/Nobody is on it in this app yet/)).toBeInTheDocument();
  });

  it('follows the calendar’s Team filter: a card shows while anyone on it is ticked, one with nobody while Unassigned is', () => {
    state.inJobber = [unscheduled({}), ofTheRepair];
    const names = () => screen.getAllByRole('button', { name: / - / }).map((button) => button.textContent);

    // Only Ben ticked: his work order, and nothing of Ada's or of nobody's.
    const { unmount } = render(<UnassignedPanel hiddenTechnicians={new Set(['tech-a', 'nobody'])} onClose={() => {}} />);
    expect(names()).toEqual([expect.stringContaining('12 Sample St - Maintenance - #90001')]);
    expect(within(screen.getByRole('region', { name: 'Unscheduled' })).getByText('1')).toBeInTheDocument();
    unmount();

    // Ben unticked: the inspection nobody is on, and Ada's visit in Jobber.
    render(<UnassignedPanel hiddenTechnicians={new Set(['tech-b'])} onClose={() => {}} />);
    expect(names()).toEqual([expect.stringContaining('34 Example Ave - Occupied'), expect.stringContaining('56 Invented Rd')]);
  });

  // The office, 2026-12-15: "show the unscheduled card as red in map".
  it('tells the map the properties of the cards shown, following the Team filter, and none once it is closed', () => {
    const told: string[][] = [];
    const onPlaces = (ids: string[]) => void told.push(ids);
    // One of Jobber's at a property linked here, and a House card with no property here.
    state.inJobber = [unscheduled({ buildingId: 'b-9' }), unscheduled({ jobberVisitId: 'v-house', title: 'Ada’s House', buildingId: null })];
    const { rerender, unmount } = render(<UnassignedPanel onClose={() => {}} onPlaces={onPlaces} />);
    expect(told.at(-1)).toEqual(['b-1', 'b-2', 'b-9']);
    const times = told.length;
    // Read again, the same cards: nothing is told twice.
    rerender(<UnassignedPanel onClose={() => {}} onPlaces={onPlaces} />);
    expect(told).toHaveLength(times);
    // Ada unticked: her card's property leaves the map.
    rerender(<UnassignedPanel hiddenTechnicians={new Set(['tech-a'])} onClose={() => {}} onPlaces={onPlaces} />);
    expect(told.at(-1)).toEqual(['b-1', 'b-2']);
    unmount();
    expect(told.at(-1)).toEqual([]);
  });

  it('says so when the people ticked have nothing unscheduled', () => {
    state.inJobber = [unscheduled({})];
    render(<UnassignedPanel hiddenTechnicians={new Set(['nobody', 'tech-a'])} onClose={() => {}} />);
    expect(screen.getByText('Nothing unscheduled for the people ticked under Team.')).toBeInTheDocument();
  });

  it('counts on the toolbar what is waiting here and Jobber’s own, a work order waiting here once', () => {
    state.inJobber = [unscheduled({}), ofTheRepair];
    render(<UnassignedButton onToggle={() => {}} open={false} />);
    expect(screen.getByRole('button', { name: /Unscheduled\s*3/ })).toBeInTheDocument();
  });
});

/**
 * The office, 2026-12-10: "what if we put the automated assign technician here
 * ... do it, but do not send the assigned to the jobber first".
 */
describe('assigning from a suggestion', () => {
  const suggestion = (over: Partial<WorkOrderSuggestion>): WorkOrderSuggestion =>
    ({
      inspectionId: 'repair-1',
      kind: 'SUGGESTED',
      technician: { id: 'tech-a', name: 'Ada Lane' },
      approved: true,
      suggestedDate: '2026-12-11',
      ...over,
    }) as WorkOrderSuggestion;

  it('says on the card who would be sent and on which day', () => {
    state.suggestions = [suggestion({})];
    mount();
    expect(card(/12 Sample St - Maintenance - #90001/)).toHaveTextContent(/Suggested: Ada Lane · Dec 11, 2026/);
    expect(card(/34 Example Ave - Occupied/)).not.toHaveTextContent(/Suggested/);
  });

  it('asks before assigning, says Jobber is sent it too, and names only the work order to the server', async () => {
    state.suggestions = [suggestion({})];
    const popup = openRepair();
    expect(popup.getByRole('heading', { name: 'Suggested' })).toBeInTheDocument();
    fireEvent.click(popup.getByRole('button', { name: 'Assign as suggested' }));
    expect(state.assigned).toEqual([]);
    expect(popup.getByText(/Put Ada Lane on it for Dec 11, 2026\? They are told, and Jobber is sent the day and the technician\./)).toBeInTheDocument();
    fireEvent.click(popup.getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(state.assigned).toEqual(['repair-1']));
    // The popup is put away once it is done.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers nothing for a suggestion nobody can act on: nobody picked, or not approved yet', () => {
    state.suggestions = [suggestion({ approved: false })];
    const popup = openRepair();
    expect(popup.queryByRole('heading', { name: 'Suggested' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign \d+ suggested/ })).toBeNull();
  });

  it('shows the suggestion but no button to somebody who may not assign', () => {
    state.permissions = new Set(['inspections:read']);
    state.suggestions = [suggestion({})];
    const popup = openRepair();
    expect(popup.getByText('Ada Lane · Dec 11, 2026')).toBeInTheDocument();
    expect(popup.queryByRole('button', { name: 'Assign as suggested' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign \d+ suggested/ })).toBeNull();
  });

  it('assigns every suggested one shown, after asking, and carries on past one that is refused', async () => {
    state.suggestions = [suggestion({}), suggestion({ inspectionId: 'occupied-1' })];
    state.refuse = 'repair-1';
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Assign 2 suggested' }));
    expect(state.assigned).toEqual([]);
    expect(screen.getByText(/these 2 work orders.*Jobber is sent the day and the technician/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Assign all' }));
    await waitFor(() => expect(state.assigned).toEqual(['occupied-1']));
  });

  it('assigns only what the Team filter shows', () => {
    state.suggestions = [suggestion({}), suggestion({ inspectionId: 'occupied-1' })];
    state.inJobber = [unscheduled({ jobberVisitId: 'v-repair', jobId: 'job 1', inspectionId: 'repair-1', team: ['Ben Sample'], technicianIds: ['tech-b'] })];
    render(<UnassignedPanel hiddenTechnicians={new Set(['nobody'])} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Assign 1 suggested' })).toBeInTheDocument();
  });
});

describe('a work order’s popup', () => {
  it('is laid out as Jobber’s: title, Visit, Completed, Details, Team, Location, Start and the four buttons', () => {
    const popup = openRepair();
    expect(popup.getByText('12 Sample St - Maintenance - #90001')).toBeInTheDocument();
    expect(popup.getByText('Visit')).toBeInTheDocument();
    expect(popup.getByRole('checkbox', { name: 'Completed' })).toBeInTheDocument();
    for (const heading of ['Details', 'Team', 'Location', 'Start'])
      expect(popup.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(popup.getByText('The back fence leans and needs resetting.')).toBeInTheDocument();
    expect(popup.getByText('12 Sample St / Humble, TX')).toBeInTheDocument();
    expect(popup.getByText('Unassigned')).toBeInTheDocument();
    for (const name of ['Move', 'Close', 'More', 'Find a time', 'Edit', 'Details'])
      expect(popup.getByRole('button', { name })).toBeInTheDocument();
    expect(new Set(state.workOrderReads)).toEqual(new Set(['repair-1']));
  });

  it('sends the property to its Jobber client’s page, with Jobber’s job number beside it', () => {
    const popup = openRepair();
    expect(popup.getByRole('link', { name: '12 Sample St' })).toHaveAttribute('href', '/jobs/jobber/client?id=client%201');
    expect(popup.getByRole('link', { name: 'Job #90210' })).toHaveAttribute('href', '/jobs/jobber?id=job%201');
  });

  it('sends Details to the work order window, never to the inspection page', () => {
    const popup = openRepair();
    expect(document.querySelector('a[href="/inspections/repair-1"]')).toBeNull();
    fireEvent.click(popup.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('work order window for repair-1')).toBeInTheDocument();
    // The popup is put away as the window opens.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('assigns from Team’s +, naming it a work order', () => {
    const popup = openRepair();
    fireEvent.click(popup.getByRole('button', { name: 'Add a technician' }));
    expect(screen.getByText('assigning work order repair-1')).toBeInTheDocument();
  });

  it('opens the job’s Edit window, reading the whole visit only then', () => {
    const popup = openRepair();
    expect(state.visitReads).toEqual([]);
    fireEvent.click(popup.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('editing repair-1')).toBeInTheDocument();
  });

  it('asks before marking it done: Completed opens the window that does, and is not ticked by the click', () => {
    const popup = openRepair();
    const box = popup.getByRole('checkbox', { name: 'Completed' });
    fireEvent.click(box);
    expect(screen.getByText('marking repair-1 done')).toBeInTheDocument();
  });

  // It said "Not in this app yet" until 2026-12-22: "we are putting jobber experience to inspection app".
  it('opens Find a time for the waiting visit, with nobody on it', () => {
    const popup = openRepair();
    fireEvent.click(popup.getByRole('button', { name: 'Find a time' }));
    expect(screen.getByText('finding a time for repair-1, on it: nobody')).toBeInTheDocument();
  });

  it('still says Find a time is not here for somebody who may not give a visit to a person', () => {
    state.permissions = new Set(['inspections:read', 'inspections:manage']);
    const popup = openRepair();
    fireEvent.click(popup.getByRole('button', { name: 'Find a time' }));
    expect(popup.getByRole('status')).toHaveTextContent(/Not in this app yet/);
    expect(screen.queryByText(/finding a time/)).toBeNull();
  });

  it('offers only what this person may do', () => {
    state.permissions = new Set(['inspections:read']);
    const popup = openRepair();
    expect(popup.queryByRole('button', { name: 'Add a technician' })).toBeNull();
    expect(popup.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(popup.getByRole('checkbox', { name: 'Completed' })).toBeDisabled();
    expect(popup.getByRole('button', { name: 'Details' })).toBeInTheDocument();
  });
});

describe('an inspection’s popup', () => {
  it('sends the property to its page here where no client is known, names no job, and reads no work order', () => {
    const popup = openOccupied();
    expect(popup.getByRole('link', { name: '34 Example Ave' })).toHaveAttribute('href', '/properties/b-2');
    expect(popup.queryByText(/Job #/)).toBeNull();
    expect(state.workOrderReads).toEqual([]);
  });

  it('has no Details where Jobber has no job for it: the one way on says it is the inspection', () => {
    const popup = openOccupied();
    expect(popup.queryByRole('link', { name: 'Details' })).toBeNull();
    expect(popup.getByRole('link', { name: 'Open inspection' })).toHaveAttribute('href', '/inspections/occupied-1');
  });

  it('sends Details to its Jobber job', () => {
    occupied.jobberJobId = 'job 2';
    try {
      const popup = openOccupied();
      expect(popup.getByRole('link', { name: 'Details' })).toHaveAttribute('href', '/jobs/jobber?id=job%202');
      expect(popup.queryByRole('link', { name: 'Open inspection' })).toBeNull();
    } finally {
      occupied.jobberJobId = null;
    }
  });
});

/** The office, 2026-12-16: "can we make it like able to drag? in ai suggestion and unscheduled section?". */
describe('an unscheduled card dragged onto the calendar', () => {
  const onSchedule = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <WaitingDragProvider>
          <UnassignedPanel onClose={() => {}} />
        </WaitingDragProvider>
      </QueryClientProvider>,
    );

  it("lets a work order's card be picked up, and not an inspection's or Jobber's own, which are not this drag's to assign", () => {
    state.permissions = new Set(['inspections:read', 'inspections:assign']);
    state.inJobber = [
      unscheduled({ jobberVisitId: 'v-house', title: 'Ada’s House', property: 'Ada’s House', jobId: null, jobNumber: null, clientId: null }),
    ];
    onSchedule();

    expect(card(/12 Sample St - Maintenance - #90001/).getAttribute('draggable')).toBe('true');
    expect(card(/34 Example Ave/).getAttribute('draggable')).toBeNull();
    expect(card(/Ada’s House/).getAttribute('draggable')).toBeNull();
  });

  it('puts its popup away as it is picked up, and asks the server nothing', () => {
    state.permissions = new Set(['inspections:read', 'inspections:assign']);
    onSchedule();
    fireEvent.click(card(/12 Sample St - Maintenance - #90001/));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.dragStart(card(/12 Sample St - Maintenance - #90001/), { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.assigned).toEqual([]);
  });

  it('cannot be picked up by somebody who may not assign, or anywhere but the Schedule -- and one not approved yet can be', () => {
    state.permissions = new Set(['inspections:read']);
    const first = onSchedule();
    expect(card(/12 Sample St - Maintenance - #90001/).getAttribute('draggable')).toBeNull();
    first.unmount();

    // The office, 2026-12-16: "doesnt matter if approve or not".
    state.permissions = new Set(['inspections:read', 'inspections:assign']);
    state.suggestions = [{ inspectionId: 'repair-1', kind: 'SUGGESTED', technician: { id: 'tech-a', name: 'Ada Lane' }, approved: false } as WorkOrderSuggestion];
    const second = onSchedule();
    expect(card(/12 Sample St - Maintenance - #90001/).getAttribute('draggable')).toBe('true');
    second.unmount();

    state.suggestions = [];
    mount();
    expect(card(/12 Sample St - Maintenance - #90001/).getAttribute('draggable')).toBeNull();
  });
});
