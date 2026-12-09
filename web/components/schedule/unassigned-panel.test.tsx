import type { AdminInspection } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UnassignedButton, UnassignedPanel } from './unassigned-panel';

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
}));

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
vi.mock('@/components/inspection-workflow', () => ({
  MarkCompleteDialog: ({ inspectionId }: { inspectionId: string }) => <div>marking {inspectionId} done</div>,
}));

beforeEach(() => {
  state.permissions = new Set(['inspections:read', 'inspections:assign', 'inspections:manage', 'inspections:finalize']);
  state.workOrderReads = [];
  state.visitReads = [];
  state.lists = [];
  state.total = 2;
});

const mount = () => render(<UnassignedPanel onClose={() => {}} />);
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
    expect(state.lists.at(-1)).toEqual({ unassignedOnly: true, page: 1, pageSize: 50, scheduledOrder: 'asc' });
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
    expect(state.lists.at(-1)).toEqual({ unassignedOnly: true, page: 1, pageSize: 50, scheduledOrder: 'desc' });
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

  it('says Find a time is not in this app yet', () => {
    const popup = openRepair();
    fireEvent.click(popup.getByRole('button', { name: 'Find a time' }));
    expect(popup.getByRole('status')).toHaveTextContent(/Not in this app yet/);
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
