import type { AdminInspection, AdminWorkOrder } from '@texasrenters/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
  /** Jobber's copy of the job the visit is on, and each read of it. */
  jobberJob: undefined as unknown,
  jobberJobReads: [] as string[],
  /** The visit's invoices here, as the Invoices card reads them. */
  invoices: [] as unknown[],
  /** What the instructions window sent. */
  instructionEdits: [] as unknown[],
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ inspectionId: 'visit-1' }) }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: () => true, hasAny: () => true }) }));
vi.mock('@/lib/url-state', () => ({ useUrlState: (initial: unknown) => [initial, () => {}] }));
vi.mock('@/lib/jobber-jobs', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useJobberJob: (id: string) => {
    if (id) state.jobberJobReads.push(id);
    return { isLoading: false, isError: false, data: id ? state.jobberJob : undefined };
  },
}));
// Time and expenses added here, and Jobber's own forms: none of them is this page's to test.
vi.mock('@/lib/job-cost-queries', () => ({ useJobCosts: () => ({ isLoading: false, isError: false, data: undefined }) }));
vi.mock('@/components/jobs/job-labor', () => ({ JobLabor: () => <div>the time tracked</div>, AppCosts: () => null }));
vi.mock('@/components/jobs/job-add-visits', () => ({ AddJobVisits: () => null }));
vi.mock('@/components/jobs/job-auto-labor', () => ({ JobAutoLabor: () => <div>the time at the property</div> }));
vi.mock('@/components/jobs/job-expenses', () => ({ JobExpenses: () => null }));
vi.mock('@/components/jobs/inspection-job-time', () => ({ InspectionJobTime: () => null }));
vi.mock('@/lib/queries', () => {
  const empty = { isLoading: false, isError: false, data: undefined };
  return {
    useInspection: () => ({ isLoading: false, isError: false, data: state.visit }),
    useInspectionWorkOrder: (id: string) => {
      if (id) state.workOrderReads.push(id);
      return { isLoading: false, data: id ? state.workOrder : undefined };
    },
    // The tenant and the way in on file for the property (2026-12-17): none here.
    useInspectionOnFile: () => ({ ...empty, data: { tenants: [], access: [] } }),
    useAssignments: () => ({ ...empty, data: { items: [], total: 0, totalPages: 1 } }),
    useInspectionAudit: () => ({ ...empty, data: { items: [], total: 0, totalPages: 1 } }),
    useInspectionFindings: () => empty,
    useAreaEvidenceSummary: () => ({ ...empty, data: { totals: { areas: 15, areasReviewed: 0 } } }),
    useAdminMutations: () => ({
      updateJobberVisit: {
        isPending: false,
        error: null,
        mutateAsync: async (input: unknown) => {
          state.instructionEdits.push(input);
          return {};
        },
      },
    }),
  };
});
vi.mock('@/lib/invoice-queries', () => ({
  useInvoices: () => ({ isLoading: false, isError: false, data: { items: state.invoices, total: state.invoices.length } }),
}));
// What the page is made of, each tested where it lives; here only which of them a visit gets.
vi.mock('@/components/area-evidence/AreaEvidenceWorkspace', () => ({
  AreaEvidenceWorkspace: () => <div>the rooms to walk</div>,
}));
vi.mock('@/components/visit-card', () => ({
  // The card's own pencil is tested with the card; here, whether the page hands it one.
  VisitCard: ({ onEditInstructions }: { onEditInstructions?: () => void }) => (
    <div>
      the visit card
      {onEditInstructions ? <button onClick={onEditInstructions}>Edit the instructions</button> : null}
    </div>
  ),
}));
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
  state.invoices = [];
  state.instructionEdits = [];
  state.workOrder = workOrder;
  state.workOrderReads = [];
  state.jobberJob = undefined;
  state.jobberJobReads = [];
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

    expect(screen.getByRole('heading', { name: 'Maintenance work order' })).toBeInTheDocument();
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
    expect(screen.getByRole('heading', { name: 'Occupied inspection' })).toBeInTheDocument();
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

/** The office, 2026-12-15: "can we just make all the same layout as jobber? ... inspection or not". */
describe("laid out as Jobber's job page", () => {
  const sections = ['Product / Service', 'Labor', 'Expenses', 'Scheduled visits'];

  it("frames a job Jobber does not have with this app's own record, and asks Jobber nothing", () => {
    state.visit = { ...visit('MAINTENANCE'), jobberVisitTitle: 'Fix the back gate latch' };
    render(<InspectionDetailPage />);

    expect(screen.getByRole('heading', { name: 'Fix the back gate latch' })).toBeInTheDocument();
    const facts = within(screen.getByLabelText('Job details'));
    expect(facts.getByText('WO 90001')).toBeInTheDocument();
    expect(facts.getByText('One-off job')).toBeInTheDocument();
    // The property is the client, and opens its own page here.
    expect(screen.getByRole('link', { name: '12 Sample St' })).toHaveAttribute('href', '/properties/b-1');
    expect(screen.getByText('Property Address')).toBeInTheDocument();
    for (const section of sections) expect(screen.getByText(section)).toBeInTheDocument();
    expect(screen.getByText('No line items on this job.')).toBeInTheDocument();
    // Labor is the time at the property, from this app's own timesheet.
    expect(screen.getByText('the time at the property')).toBeInTheDocument();
    // The work itself is still on the page, inside the frame.
    expect(screen.getByRole('region', { name: 'Work order' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Nothing on this page was read from Jobber');
    expect(screen.queryByRole('link', { name: 'Open in Jobber' })).toBeNull();
    expect(state.jobberJobReads).toEqual([]);
  });

  it("frames a visit on a Jobber job with Jobber's copy of that job, read once, and keeps the inspection's rooms", () => {
    state.visit = { ...visit('MOVE_IN'), jobberJobId: 'job/9==', jobberJobNumber: '21294' };
    state.jobberJob = {
      jobberJobId: 'job/9==',
      number: '21294',
      title: 'Zone 2 - Move in inspection',
      jobType: 'ONE_OFF',
      jobStatus: 'active',
      standing: 'UPCOMING',
      startDate: '2026-11-20',
      endDate: '2026-11-20',
      completedAt: null,
      total: 0,
      instructions: 'Lockbox on the front door',
      client: '12 Sample St',
      clientId: 'client/7==',
      addressLines: ['12 Sample St', 'Humble, Texas 00000'],
      url: 'https://secure.getjobber.com/jobs/9',
      lineItems: [{ name: 'Move In Inspection', description: null, quantity: 1, unitPrice: 75, totalPrice: 75 }],
      visits: [],
      notes: [],
      notesTotal: 0,
      labor: [],
      expenses: [],
      costing: null,
      invoices: [],
      readAt: '2026-11-20T15:00:00.000Z',
    };
    render(<InspectionDetailPage />);

    expect(screen.getByRole('heading', { name: 'Zone 2 - Move in inspection' })).toBeInTheDocument();
    expect(within(screen.getByLabelText('Job details')).getByText('21294')).toBeInTheDocument();
    expect(screen.getByText('Move In Inspection')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in Jobber' })).toHaveAttribute('href', 'https://secure.getjobber.com/jobs/9');
    for (const section of sections) expect(screen.getByText(section)).toBeInTheDocument();
    // The inspection is still an inspection: its rooms are inside the frame.
    expect(screen.getByText('the rooms to walk')).toBeInTheDocument();
    // The Visit card prints what the technician was sent to do: Jobber's instructions are not printed twice.
    expect(screen.queryByText('Lockbox on the front door')).toBeNull();
    expect(state.jobberJobReads.every((id) => id === 'job/9==')).toBe(true);
  });
});

describe('invoicing a job, and its instructions (2026-12-17)', () => {
  // The office: "jobs and work orders should be able to generate an invoice" -- "any job, any stage" --
  // "put back the generate invoice button ... under the total cost card"; "the instruction should be editable".
  it.each(['MOVE_IN', 'MAINTENANCE'])('offers Generate invoice under the total on a %s still to do', (type) => {
    state.visit = visit(type);
    render(<InspectionDetailPage />);

    const generate = screen.getByRole('region', { name: 'Generate invoice' });
    expect(within(generate).getByRole('link', { name: 'Generate invoice' })).toHaveAttribute('href', '/invoices/new?inspection=visit-1');
    // At the side, after the total.
    expect(generate.closest('aside')).toBeTruthy();
    const total = screen.getByText('Total cost to date');
    expect(total.compareDocumentPosition(generate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says Generate another invoice once the job has one', () => {
    state.visit = visit('MOVE_IN');
    state.invoices = [{ id: 'invoice-1' }];
    render(<InspectionDetailPage />);
    expect(screen.getByRole('link', { name: 'Generate another invoice' })).toHaveAttribute('href', '/invoices/new?inspection=visit-1');
  });

  it('changes the instructions of a finished job from the pencil, sending only them', async () => {
    state.visit = { ...(visit('MOVE_IN') as object), status: 'COMPLETED', jobberVisitDetails: 'Gate code 1234' } as AdminInspection;
    render(<InspectionDetailPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit the instructions' }));
    const box = await screen.findByLabelText('Instructions');
    expect(box).toHaveValue('Gate code 1234');
    fireEvent.change(box, { target: { value: 'Gate code 4321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }));

    await vi.waitFor(() => expect(state.instructionEdits).toEqual([{ id: 'visit-1', details: 'Gate code 4321' }]));
  });

  it('has no pencil on a cancelled job, nor on one whose instructions follow another job on the same Jobber visit', () => {
    state.visit = { ...(visit('MOVE_IN') as object), status: 'CANCELLED' } as AdminInspection;
    const { unmount } = render(<InspectionDetailPage />);
    expect(screen.queryByRole('button', { name: 'Edit the instructions' })).toBeNull();
    unmount();

    state.visit = { ...(visit('HVAC') as object), jobberCompanionOf: { id: 'visit-0', inspectionType: 'OCCUPIED' } } as AdminInspection;
    render(<InspectionDetailPage />);
    expect(screen.queryByRole('button', { name: 'Edit the instructions' })).toBeNull();
  });
});
