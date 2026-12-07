import type { AdminInspection } from '@texasrenters/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UnassignedDrawer } from './unassigned-drawer';

/**
 * A row of the Unassigned drawer opens the visit's card, as a click on one of
 * Jobber's does, and not the inspection page (the office, 2026-12-08: "when i
 * clicked maintenance it goes to inspection", then, with Jobber's popup: "make
 * it like this"). Addresses and the repair invented.
 */

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  workOrderReads: [] as string[],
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
  useInspections: () => ({ isError: false, isLoading: false, data: { items: [repair, occupied] } }),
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

beforeEach(() => {
  state.permissions = new Set(['inspections:read', 'inspections:assign']);
  state.workOrderReads = [];
});

function openDrawer() {
  render(<UnassignedDrawer />);
  fireEvent.click(screen.getByRole('button', { name: /Unassigned/ }));
}

const row = (name: RegExp) => screen.getByRole('button', { name });

describe('the Unassigned drawer', () => {
  it('lists work orders beside inspections and says so', () => {
    openDrawer();
    expect(screen.getByText(/inspections and work orders nobody is on yet/)).toBeInTheDocument();
    expect(row(/12 Sample St.*Maintenance/)).toBeInTheDocument();
    expect(row(/34 Example Ave.*Occupied/)).toBeInTheDocument();
  });

  it('reads no work order until a card is opened', () => {
    openDrawer();
    expect(state.workOrderReads).toEqual([]);
  });

  it('opens a work order as a card, not as a link to the inspection page', () => {
    openDrawer();
    expect(screen.queryByRole('link', { name: /12 Sample St.*Maintenance/ })).toBeNull();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    expect(screen.getByText('12 Sample St - Maintenance - #90001')).toBeInTheDocument();
    expect(screen.getByText('The back fence leans and needs resetting.')).toBeInTheDocument();
    expect(screen.getByText('12 Sample St / Humble, TX')).toBeInTheDocument();
    expect(screen.getByText('Unassigned', { selector: 'span.truncate' })).toBeInTheDocument();
    expect(new Set(state.workOrderReads)).toEqual(new Set(['repair-1']));
  });

  it('sends the property to its Jobber client’s page, with Jobber’s job number beside it', () => {
    openDrawer();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    expect(screen.getByRole('link', { name: '12 Sample St' })).toHaveAttribute('href', '/jobs/jobber/client?id=client%201');
    // And Jobber's number for the job beside it, to the job's page.
    expect(screen.getByRole('link', { name: 'Job #90210' })).toHaveAttribute('href', '/jobs/jobber?id=job%201');
  });

  it('sends the property to its page here where no client is known, and names no job Jobber has not numbered', () => {
    openDrawer();
    fireEvent.click(row(/34 Example Ave.*Occupied/));
    expect(screen.getByRole('link', { name: '34 Example Ave' })).toHaveAttribute('href', '/properties/b-2');
    expect(screen.queryByText(/Job #/)).toBeNull();
  });

  it('sends Details of a work order to the work order window', () => {
    openDrawer();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('work order window for repair-1')).toBeInTheDocument();
    expect(document.querySelector('a[href="/inspections/repair-1"]')).toBeNull();
  });

  it('never sends Details to the inspection page: an inspection Jobber has no job for has only Open inspection', () => {
    openDrawer();
    fireEvent.click(row(/34 Example Ave.*Occupied/));
    expect(screen.queryByRole('link', { name: 'Details' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open inspection' })).toHaveAttribute('href', '/inspections/occupied-1');
    expect(state.workOrderReads).toEqual([]);
  });

  it('sends Details of an inspection to its Jobber job, with the inspection page beside it by name', () => {
    occupied.jobberJobId = 'job 2';
    try {
      openDrawer();
      fireEvent.click(row(/34 Example Ave.*Occupied/));
      expect(screen.getByRole('link', { name: 'Details' })).toHaveAttribute('href', '/jobs/jobber?id=job%202');
      expect(screen.getByRole('link', { name: 'Open inspection' })).toHaveAttribute('href', '/inspections/occupied-1');
    } finally {
      occupied.jobberJobId = null;
    }
  });

  it('offers a work order no way to the inspection page', () => {
    openDrawer();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    expect(screen.queryByRole('link', { name: 'Open inspection' })).toBeNull();
  });

  it('assigns from the card, naming a work order as one', () => {
    openDrawer();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(screen.getByText('assigning work order repair-1')).toBeInTheDocument();
  });

  it('offers no way to assign to somebody who may not', () => {
    state.permissions = new Set(['inspections:read']);
    openDrawer();
    fireEvent.click(row(/12 Sample St.*Maintenance/));
    expect(screen.queryByRole('button', { name: 'Assign' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a technician' })).toBeNull();
  });
});
