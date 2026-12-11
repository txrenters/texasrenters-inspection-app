import type { AdminInspection, AdminWorkOrder } from '@texasrenters/shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import InspectionDetailPage from './page';

/**
 * The visit's page tells a work order from an inspection (the office,
 * 2026-12-08: "the system should differentiate between maintenance, tbp,
 * inspection"). Every list, card and notice that links to a visit links here,
 * so a repair opened from any of them is shown as a repair: no rooms to walk.
 * The address and the repair are invented.
 */

const state = vi.hoisted(() => ({
  visit: null as unknown,
  workOrder: undefined as unknown,
  workOrderReads: [] as string[],
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ inspectionId: 'visit-1' }) }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true, hasAny: () => true }) }));
vi.mock('@/lib/url-state', () => ({ useUrlState: (initial: unknown) => [initial, () => {}] }));
vi.mock('@/components/console-shell-context', () => ({ useConsoleShell: () => 'jobber' }));
vi.mock('@/lib/queries', () => {
  const empty = { isLoading: false, isError: false, data: undefined };
  return {
    useInspection: () => ({ isLoading: false, isError: false, data: state.visit }),
    useInspectionWorkOrder: (id: string) => {
      if (id) state.workOrderReads.push(id);
      return { isLoading: false, data: id ? state.workOrder : undefined };
    },
    useAssignments: () => ({ ...empty, data: { items: [], total: 0, totalPages: 1 } }),
    useInspectionAudit: () => ({ ...empty, data: { items: [], total: 0, totalPages: 1 } }),
    useInspectionFindings: () => empty,
    useAreaEvidenceSummary: () => ({ ...empty, data: { totals: { areas: 15, areasReviewed: 0 } } }),
  };
});
// What the page is made of, each tested where it lives; here only which of them a visit gets.
vi.mock('@/components/area-evidence/AreaEvidenceWorkspace', () => ({
  AreaEvidenceWorkspace: () => <div>the rooms to walk</div>,
}));
vi.mock('@/components/visit-card', () => ({ VisitCard: () => <div>the visit card</div> }));
vi.mock('@/components/job-notes', () => ({ JobNotes: () => null }));
vi.mock('@/components/job-headline', () => ({ JobHeadline: () => null }));
vi.mock('@/components/invoices/invoice-parts', () => ({ InvoicesCard: () => null }));
vi.mock('@/components/open-report-button', () => ({ OpenReportButton: () => null, MoveInReportButtons: () => null }));
vi.mock('@/components/evidence-request/evidence-requests-card', () => ({
  EvidenceRequestsCard: () => <div>requests to the technician</div>,
}));
vi.mock('@/components/evidence-request/request-evidence-dialog', () => ({ RequestEvidenceDialog: () => null }));
vi.mock('@/components/assignment-dialog', () => ({ AssignmentDialog: () => null }));
vi.mock('@/components/inspection-delete-dialog', () => ({ InspectionDeleteDialog: () => null }));
vi.mock('@/components/inspection-workflow', () => ({ MarkCompleteDialog: () => null }));
vi.mock('@/components/report-share-dialog', () => ({ ReportShareDialog: () => null }));

const visit = (inspectionType: string): AdminInspection =>
  ({
    id: 'visit-1',
    status: 'SCHEDULED',
    inspectionType,
    priority: 'STANDARD',
    scheduledAt: '2026-11-20T00:00:00.000Z',
    createdAt: '2026-11-12T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z',
    workOrderNumber: inspectionType === 'MAINTENANCE' ? 90001 : null,
    propertywareBuilding: { id: 'b-1', name: '12 Sample St', addressLine1: '12 Sample St', city: 'Humble', state: 'TX' },
    propertywareUnit: null,
    assignments: [],
  }) as unknown as AdminInspection;

const workOrder = {
  number: 90001,
  url: null,
  status: 'Open',
  serviceStatus: null,
  priority: 'Normal',
  isEmergency: false,
  category: 'Fencing',
  type: 'Repair',
  source: null,
  description: 'The back fence leans and needs resetting.',
  specificLocation: 'Back yard',
  authorizedToEnter: 'Yes',
  zone: '1',
  occupied: true,
  costEstimate: 180,
  createdDate: null,
  approvedDate: null,
  dateToEnter: null,
  scheduledEndDate: null,
  address: null,
  tenants: [],
  vendors: [],
  approval: { rule: 'under_threshold', threshold: 300, estimate: 180, recordedBy: null, recordedAt: null, aiConfidence: null, summary: null, problems: [] },
  notes: [],
  messagesSummary: null,
  receivedAt: '2026-11-12T00:00:00.000Z',
} as unknown as AdminWorkOrder;

beforeEach(() => {
  state.workOrder = workOrder;
  state.workOrderReads = [];
});

describe('a work order, opened as a visit', () => {
  beforeEach(() => {
    state.visit = visit('MAINTENANCE');
  });

  it('is shown as the work order it is, with no rooms to walk', () => {
    render(<InspectionDetailPage />);

    expect(screen.queryByText('the rooms to walk')).toBeNull();
    const section = screen.getByRole('region', { name: 'Work order' });
    expect(section).toHaveTextContent('The back fence leans and needs resetting.');
    expect(section).toHaveTextContent('Priority: Normal');
    expect(section).toHaveTextContent('No approval needed');
    expect(screen.getByRole('tab', { name: 'Estimate' })).toBeInTheDocument();
    expect(state.workOrderReads).toContain('visit-1');
  });

  it('is called a work order, and counts no areas to inspect', () => {
    render(<InspectionDetailPage />);

    expect(screen.getByText('Maintenance work order')).toBeInTheDocument();
    expect(screen.queryByText(/Maintenance inspection/)).toBeNull();
    expect(screen.queryByText('To inspect')).toBeNull();
    expect(screen.queryByText(/15 areas/)).toBeNull();
  });

  it('still shows what it can when the maintenance app’s copy cannot be read', () => {
    state.workOrder = undefined;
    render(<InspectionDetailPage />);

    expect(screen.queryByText('the rooms to walk')).toBeNull();
    expect(screen.getByRole('region', { name: 'Work order' })).toHaveTextContent('The maintenance app sent no details.');
  });
});

describe('an inspection', () => {
  it('keeps its rooms, and reads no work order', () => {
    state.visit = visit('OCCUPIED');
    render(<InspectionDetailPage />);

    expect(screen.getByText('the rooms to walk')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Work order' })).toBeNull();
    expect(screen.getByText('Occupied inspection')).toBeInTheDocument();
    expect(state.workOrderReads).toEqual([]);
    // What the office asked the technician to go back for sits with the rooms.
    expect(screen.getByText('requests to the technician')).toBeInTheDocument();
  });

  it('never shows requests to a technician on a work order, which has no rooms', () => {
    state.visit = visit('MAINTENANCE');
    render(<InspectionDetailPage />);

    expect(screen.queryByText('requests to the technician')).toBeNull();
  });
});
