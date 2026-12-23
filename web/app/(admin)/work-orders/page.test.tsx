import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import WorkOrdersPage from './page';

/**
 * The work orders the maintenance app handed over for the in-house crews, by
 * work order (the office, 2026-11-20: "i just want to see them inside work
 * order page in inspection app"). Each is a visit whose source is the work
 * order; the page lists those and nothing else.
 */

const hooks = vi.hoisted(() => ({
  useInspections: vi.fn(),
  useInspection: vi.fn(),
  useInspectionWorkOrder: vi.fn(),
  readNotes: vi.fn(),
  /** What the list's work orders are at now, as the maintenance app words it. Invented counts. */
  statuses: [] as Array<{ status: string; count: number }>,
  useWorkOrderMaintenanceStatuses: () => ({ data: hooks.statuses }),
  useReadWaitingWorkOrderNotes: () => ({ isPending: false, mutate: hooks.readNotes }),
  useDismissWorkOrderDoneReading: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock('@/lib/queries', () => hooks);
const permissions = vi.hoisted(() => ({ granted: new Set<string>(['inspections:read', 'inspections:assign']) }));
vi.mock('@/lib/auth', () => ({ usePermissions: () => ({ has: (name: string) => permissions.granted.has(name) }) }));
const url = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  set: vi.fn(),
}));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [url.state, url.set, vi.fn()] }));
// The skill-matching buttons have their own test; here they would need a
// signed-in session and a query client the page's tests do not set up.
vi.mock('@/components/work-order-matching-actions', () => ({ WorkOrderMatchingActions: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
/** The file is made and saved by the export module, tested on its own; here it records what it was asked for. */
const exporter = vi.hoisted(() => ({
  WORK_ORDERS_TITLE: 'Work orders',
  fetchWorkOrdersForExport: vi.fn(),
  downloadWorkOrdersCsv: vi.fn(),
  downloadWorkOrdersPdf: vi.fn(),
}));
// The downloads are stubbed; the page's own wording (`techVisited`) is the real one.
vi.mock('@/lib/work-order-export/work-order-export', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...exporter,
}));

const DEFAULTS = { page: 1, q: '', open: '', un: '', ms: '', sort: '' };

const row = (over: Record<string, unknown> = {}) => ({
  id: 'inspection-1',
  status: 'SCHEDULED',
  completionBlockedReason: null,
  inspectionType: 'MAINTENANCE',
  workOrderNumber: 44781,
  priority: 'STANDARD',
  scheduledAt: '2026-11-20T00:00:00.000Z',
  createdAt: '2026-11-19T18:50:00.000Z',
  propertywareBuilding: { id: 'b-1', name: '123 Demo St.', addressLine1: '123 Demo Street', city: 'Houston', state: 'TX' },
  propertywareUnit: null,
  assignments: [{ isCurrent: true, technician: { id: 'tech-1', displayName: 'Moses Rodriguez' } }],
  ...over,
});

function mount(state: Record<string, unknown> = {}, items = [row()], query: Record<string, unknown> = {}) {
  url.state = { ...DEFAULTS, ...state };
  hooks.useInspections.mockReturnValue({
    isLoading: false,
    isError: false,
    isPlaceholderData: false,
    data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 },
    ...query,
  });
  return render(<WorkOrdersPage />);
}

const asked = () => hooks.useInspections.mock.calls.at(-1)![0] as Record<string, unknown>;

beforeEach(() => {
  hooks.useInspections.mockReset();
  hooks.statuses = [];
  url.set.mockReset();
  vi.mocked(toast.error).mockReset();
  exporter.fetchWorkOrdersForExport.mockReset();
  exporter.downloadWorkOrdersCsv.mockReset();
  exporter.downloadWorkOrdersPdf.mockReset();
});

/** Opens a menu as a pointer does: Radix opens on pointer-down, not on click. */
const openMenu = (name: string) =>
  fireEvent.pointerDown(screen.getByRole('button', { name }), { button: 0, pointerId: 1, pointerType: 'mouse' });

/** Exporting the list, as on Properties and Tenants: the search on screen, every page of it. */
describe('exporting the list', () => {
  it('saves every work order the search matches as a CSV, not just the page on screen', async () => {
    const rows = [row()];
    exporter.fetchWorkOrdersForExport.mockResolvedValue(rows);
    mount({ page: 3, q: '44781' });

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV (spreadsheet)' }));

    await waitFor(() => expect(exporter.downloadWorkOrdersCsv).toHaveBeenCalledWith(rows));
    expect(exporter.fetchWorkOrdersForExport).toHaveBeenCalledWith({ search: '44781' });
    expect(exporter.downloadWorkOrdersPdf).not.toHaveBeenCalled();
  });

  it('prints a PDF headed by the list and the search', async () => {
    const rows = [row()];
    exporter.fetchWorkOrdersForExport.mockResolvedValue(rows);
    mount({ q: 'Demo' });

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF' }));

    await waitFor(() => expect(exporter.downloadWorkOrdersPdf).toHaveBeenCalledTimes(1));
    const [sent, heading] = exporter.downloadWorkOrdersPdf.mock.calls[0]!;
    expect(sent).toBe(rows);
    expect(heading).toMatchObject({ title: 'Work orders', filters: ['Search: “Demo”'] });
  });

  it('names no filter when there is no search', async () => {
    exporter.fetchWorkOrdersForExport.mockResolvedValue([row()]);
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF' }));

    await waitFor(() => expect(exporter.downloadWorkOrdersPdf).toHaveBeenCalled());
    expect(exporter.fetchWorkOrdersForExport).toHaveBeenCalledWith({ search: '' });
    expect(exporter.downloadWorkOrdersPdf.mock.calls[0]![1]).toMatchObject({ filters: [] });
  });

  it('says why when the list could not be read', async () => {
    exporter.fetchWorkOrdersForExport.mockRejectedValue(new Error('You do not have permission to read inspections.'));
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV (spreadsheet)' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('You do not have permission to read inspections.'));
    expect(exporter.downloadWorkOrdersCsv).not.toHaveBeenCalled();
  });

  it('cannot be pressed on an empty list', () => {
    mount({}, []);
    expect(screen.getByRole('button', { name: 'Export' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('what the page asks for', () => {
  it('asks only for the visits the maintenance app handed over, newest first', () => {
    mount();

    expect(asked().source).toBe('WORK_ORDER');
    expect(asked()).not.toHaveProperty('scheduledOn');
    expect(asked().page).toBe(1);
  });

  it('searches by work order number or address, from page one', () => {
    mount({ q: '44781' });

    expect(asked().search).toBe('44781');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Demo' } });
    expect(url.set).toHaveBeenLastCalledWith({ q: 'Demo', page: 1 });
  });
});

// The office, 2026-12-08, with three work orders the maintenance app had as completed and Jobber as unscheduled.
describe('the work orders finished in maintenance and not done in Jobber', () => {
  it('is not asked for until its button is pressed, and the button turns it on from page one', () => {
    mount({ page: 4 });

    expect(asked().finishedNotInJobber).toBeUndefined();
    const button = screen.getByRole('button', { name: 'Finished, not done in Jobber' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(url.set).toHaveBeenLastCalledWith({ open: '1', page: 1 });
  });

  it('asks the server for only those while it is on, says so over the list, and turns off again', () => {
    mount({ open: '1' }, [
      row({
        workOrderNumber: 44901,
        workOrder: { approved: true, estimate: 120, emergency: false, serviceStatus: 'COMPLETED - VERIFIED - WAITING ON BILL', finished: true },
        jobberSchedule: { scheduled: false, date: null, startAt: null, team: [], completed: false },
      }),
    ]);

    expect(asked().finishedNotInJobber).toBe(true);
    expect(asked().source).toBe('WORK_ORDER');
    expect(screen.getByText('COMPLETED - VERIFIED - WAITING ON BILL')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Finished, not done in Jobber' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(url.set).toHaveBeenLastCalledWith({ open: '', page: 1 });
  });

  it('says there are none, rather than that no work order has arrived', () => {
    mount({ open: '1' }, []);

    expect(screen.getByText('Nothing finished is still open in Jobber')).toBeInTheDocument();
    expect(screen.queryByText('No work orders yet')).toBeNull();
  });

  it('exports only those, and names the filter on the PDF', async () => {
    exporter.fetchWorkOrdersForExport.mockResolvedValue([row()]);
    mount({ open: '1' });

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: /PDF/ }));

    await waitFor(() => expect(exporter.downloadWorkOrdersPdf).toHaveBeenCalled());
    expect(exporter.fetchWorkOrdersForExport).toHaveBeenCalledWith({ search: '', finishedNotInJobber: true });
    expect(exporter.downloadWorkOrdersPdf.mock.calls.at(-1)![1].filters).toEqual(['Finished, not done in Jobber']);
  });

  it("says in Maintenance status where the maintenance app has each, in its own words", () => {
    mount({}, [
      row({ id: 'wo-a', workOrderNumber: 44901, workOrder: { approved: true, estimate: null, emergency: false, serviceStatus: 'Assigned - Waiting on Scheduling', finished: false } }),
      row({ id: 'wo-b', workOrderNumber: 44902, workOrder: { approved: true, estimate: null, emergency: false } }),
    ]);

    expect(screen.getByRole('columnheader', { name: 'Maintenance status' })).toBeInTheDocument();
    expect(screen.getByText('Assigned - Waiting on Scheduling')).toBeInTheDocument();
  });
});

describe('each row', () => {
  it('says the work order, the property, the kind of visit, the technician and the day', () => {
    mount();

    expect(screen.getByText('#44781')).toBeInTheDocument();
    expect(screen.getByText('123 Demo St.')).toBeInTheDocument();
    expect(screen.getByText('Maintenance')).toBeInTheDocument();
    expect(screen.getByText('Moses Rodriguez')).toBeInTheDocument();
  });

  it('says Pest control for the pest crew, and Unassigned while nobody is on it', () => {
    mount({}, [row({ inspectionType: 'PEST_CONTROL', assignments: [] })]);

    expect(screen.getByText('Pest control')).toBeInTheDocument();
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
  });

  // The office, 2026-12-23: a work order on nobody's day shows no day -- but a day the maintenance app asked for is not lost.
  it('says the day the maintenance app asked for as asked for, not as booked, while nobody is on it', () => {
    mount({}, [
      row({ id: 'wo-asked', workOrderNumber: 44931, assignments: [], workOrder: { approved: true, estimate: null, emergency: false, requestedDay: '2026-11-26' } }),
      row({ id: 'wo-plain', workOrderNumber: 44932, assignments: [], workOrder: { approved: true, estimate: null, emergency: false, requestedDay: null } }),
    ]);

    expect(screen.getByText('Requested Nov 26, 2026')).toBeInTheDocument();
    expect(screen.getAllByText('Unscheduled').length).toBeGreaterThanOrEqual(2);
    // Neither shows the day it is filed on, which is only the day it arrived.
    expect(screen.queryByText('Nov 20, 2026')).toBeNull();
  });

  it('says its own day, and not the day asked for, once somebody is on it', () => {
    mount({}, [row({ workOrder: { approved: true, estimate: null, emergency: false, requestedDay: '2026-11-26' } })]);

    expect(screen.getByText('Nov 20, 2026')).toBeInTheDocument();
    expect(screen.queryByText('Requested Nov 26, 2026')).toBeNull();
  });

  it('says in In Jobber whether its Jobber job is booked -- the day and who -- not booked, or has no Jobber job (2026-11-26)', () => {
    mount({}, [
      row({
        id: 'wo-booked',
        workOrderNumber: 44911,
        jobberSchedule: { scheduled: true, date: '2026-11-28', startAt: null, team: ['Ada Lane'], completed: false },
      }),
      row({
        id: 'wo-nobody',
        workOrderNumber: 44912,
        jobberSchedule: { scheduled: true, date: '2026-11-29', startAt: null, team: [], completed: false },
      }),
      row({
        id: 'wo-open',
        workOrderNumber: 44913,
        jobberSchedule: { scheduled: false, date: null, startAt: null, team: [], completed: false },
      }),
      row({ id: 'wo-none', workOrderNumber: 44914, jobberSchedule: null }),
    ]);

    expect(screen.getByRole('columnheader', { name: 'In Jobber' })).toBeInTheDocument();
    expect(screen.getByText('Scheduled · Nov 28, 2026 · Anytime')).toBeInTheDocument();
    expect(screen.getByText('Ada Lane')).toBeInTheDocument();
    expect(screen.getByText('Nobody on it yet')).toBeInTheDocument();
    expect(screen.getByText('Not scheduled')).toBeInTheDocument();
    expect(screen.getByText('No Jobber job')).toBeInTheDocument();
  });

  /** The office, 2026-12-16: "maintenance status says done, close or awatiing on payment means tech already visit". */
  it('says "Tech visited", not "Not scheduled", for one the maintenance app says somebody has been to -- but not for one cancelled here', () => {
    const open = { scheduled: false, date: null, startAt: null, team: [], completed: false };
    const standing = (serviceStatus: string, finished = false) => ({ approved: true, estimate: null, emergency: false, serviceStatus, finished });
    mount({}, [
      row({ id: 'wo-pay', workOrderNumber: 44921, jobberSchedule: open, workOrder: standing('Approved - Waiting on Payment') }),
      row({ id: 'wo-closed', workOrderNumber: 44922, jobberSchedule: open, workOrder: standing('Closed') }),
      row({ id: 'wo-bill', workOrderNumber: 44923, jobberSchedule: null, workOrder: standing('Completed - Verified - Waiting on Bill', true) }),
      row({ id: 'wo-cancelled', workOrderNumber: 44924, status: 'CANCELLED', jobberSchedule: open, workOrder: standing('Closed') }),
      row({ id: 'wo-waiting', workOrderNumber: 44925, jobberSchedule: open, workOrder: standing('Assigned - Waiting on Scheduling') }),
    ]);

    expect(screen.getAllByText('Tech visited')).toHaveLength(3);
    expect(screen.getAllByText('No visit in Jobber')).toHaveLength(2);
    // The cancelled one and the one still to be scheduled.
    expect(screen.getAllByText('Not scheduled')).toHaveLength(2);
  });

  // The office, 2026-12-18, with the column boxed on a list that read "No estimate" on every row: "remove this".
  it('has no Approval column: neither its heading nor its tags', () => {
    mount({}, [
      row({ id: 'wo-wait', workOrderNumber: 44901, workOrder: { approved: false, estimate: null, emergency: false } }),
      row({ id: 'wo-ready', workOrderNumber: 44903, workOrder: { approved: true, estimate: 240, emergency: false } }),
    ]);

    expect(screen.queryByRole('columnheader', { name: 'Approval' })).not.toBeInTheDocument();
    expect(screen.queryByText('Not approved')).not.toBeInTheDocument();
    expect(screen.queryByText('No estimate')).not.toBeInTheDocument();
    expect(screen.queryByText('Approved · $240.00')).not.toBeInTheDocument();
  });
});

/** The office, 2026-12-18: "add a filter in table like unscheduled ones date sorting, and maintenance status filter". */
describe('narrowing and ordering the list', () => {
  it('asks for everything, latest scheduled day first, until something is chosen', () => {
    mount();
    expect(asked()).toMatchObject({ source: 'WORK_ORDER', page: 1 });
    for (const key of ['unassignedOnly', 'maintenanceStatus', 'scheduledOrder', 'receivedOrder', 'finishedNotInJobber'])
      expect(asked()[key]).toBeUndefined();
  });

  it('has "Unscheduled": pressed, the list is those still to be done with nobody on them', () => {
    mount();
    const button = screen.getByRole('button', { name: 'Unscheduled' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    expect(url.set).toHaveBeenLastCalledWith({ un: '1', page: 1 });

    mount({ un: '1' });
    expect(asked()).toMatchObject({ unassignedOnly: true });
    expect(screen.getAllByRole('button', { name: 'Unscheduled' }).at(-1)).toHaveAttribute('aria-pressed', 'true');
  });

  it("asks for one maintenance status, in the maintenance app's words, and for the order chosen", () => {
    hooks.statuses = [{ status: 'Scheduled', count: 61 }];
    mount({ ms: 'Scheduled', sort: 'received-asc' });
    expect(asked()).toMatchObject({ maintenanceStatus: 'Scheduled', receivedOrder: 'asc' });
    expect(asked().scheduledOrder).toBeUndefined();

    mount({ sort: 'scheduled-asc' });
    expect(asked()).toMatchObject({ scheduledOrder: 'asc' });
    expect(asked().receivedOrder).toBeUndefined();
    // An order nobody offers, from an old link, is the list's own.
    mount({ sort: 'nonsense' });
    expect(asked().scheduledOrder).toBeUndefined();
  });

  it('says so, and how to see more, when the filters leave nothing', () => {
    mount({ ms: 'Scheduled' }, []);
    expect(screen.getByText('Remove a filter to see more.', { exact: false })).toBeInTheDocument();
  });
});

describe('an emergency work order (2026-12-01)', () => {
  it('has its row drawn red and says Emergency on it, and no other row does', () => {
    mount({}, [
      row({ id: 'wo-fire', workOrderNumber: 44911, workOrder: { approved: true, estimate: null, emergency: true } }),
      row({ id: 'wo-calm', workOrderNumber: 44912, workOrder: { approved: true, estimate: null, emergency: false } }),
      // A row whose hand-off was never read has nothing to say either way.
      row({ id: 'wo-bare', workOrderNumber: 44913 }),
    ]);

    const tags = screen.getAllByText('Emergency');
    expect(tags).toHaveLength(1);
    const red = tags[0]!.closest('tr')!;
    expect(red.textContent).toContain('#44911');
    expect(red.className).toContain('bg-destructive/10');
    expect(document.querySelectorAll('tr[class*="bg-destructive"]')).toHaveLength(1);
  });
});

describe('when nothing has arrived', () => {
  it('says so, and where the work orders come from', () => {
    mount({}, []);

    expect(screen.getByText('No work orders yet')).toBeInTheDocument();
    expect(screen.getByText(/None has arrived yet/)).toBeInTheDocument();
  });

  it('tells a search apart from an empty list', () => {
    mount({ q: 'nothing' }, []);

    expect(screen.getByText('No work orders match')).toBeInTheDocument();
  });
});

describe('opening a work order', () => {
  const visit = { isLoading: false, isError: false, data: { ...row(), internalNotes: 'Work order #44781\n\nKitchen sink drips' } };
  const workOrder = {
    number: 44781,
    propertywareId: '98765',
    url: null,
    status: 'Open',
    serviceStatus: 'Vendor Assigned',
    priority: 'High',
    isEmergency: false,
    category: 'Plumbing',
    type: 'Repair',
    source: 'Tenant Portal',
    description: 'Kitchen sink drips under the cabinet',
    specificLocation: 'Kitchen',
    authorizedToEnter: 'Yes',
    zone: '1',
    occupied: true,
    costEstimate: 180,
    createdDate: '2026-11-19',
    approvedDate: null,
    dateToEnter: null,
    scheduledEndDate: null,
    address: '123 Demo Street, Houston, TX 77001',
    tenants: [{ name: 'Jane Tenant', phone: '555-0100', email: null }],
    vendors: [{ name: 'THMP', inHouse: true }],
    approval: {
      rule: 'under_threshold',
      threshold: 300,
      estimate: 180,
      recordedBy: null,
      recordedAt: null,
      aiConfidence: null,
      summary: null,
      problems: [],
    },
    notes: [{ subject: 'Call', body: 'Tenant asked for an afternoon visit.', author: 'Rikki', date: '2026-11-19T15:00:00Z', isPrivate: false }],
    messagesSummary: { summary: 'Tenant is home after 3 pm; owner approved the sink.', messagesRead: 4, readAt: '2026-11-20T09:00:00Z' },
    receivedAt: '2026-11-20T18:00:00.000Z',
  };

  it('opens it in a dialog laid out as the maintenance app’s work order modal, not on the inspection page', () => {
    hooks.useInspection.mockReturnValue(visit);
    hooks.useInspectionWorkOrder.mockReturnValue({ isLoading: false, isError: false, data: workOrder });
    mount();

    expect(screen.queryByRole('link', { name: /44781/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /44781/ }));

    const dialog = screen.getByRole('dialog');
    expect(hooks.useInspectionWorkOrder).toHaveBeenLastCalledWith('inspection-1');
    expect(within(dialog).getByText('#44781')).toBeInTheDocument();
    expect(within(dialog).getByText('Priority: High')).toBeInTheDocument();
    expect(within(dialog).getByText('Status: Open')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Non-emergency')).toHaveLength(2);
    expect(within(dialog).queryByText('Approved')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Plumbing')).toBeInTheDocument();
    expect(within(dialog).getByText('THMP (in-house)')).toBeInTheDocument();
    expect(within(dialog).getByText('Kitchen sink drips under the cabinet')).toBeInTheDocument();
    expect(within(dialog).getByRole('tab', { name: 'Crew visit' })).toBeInTheDocument();
    // The header answers cost, approval and who is going before any tab is opened.
    expect(within(dialog).getByText('No approval needed')).toBeInTheDocument();
    expect(within(dialog).getByText('Moses Rodriguez')).toBeInTheDocument();

    fireEvent.mouseDown(within(dialog).getByRole('tab', { name: 'Estimate' }), { button: 0 });
    // In the header's facts and on the meter against the approval line.
    expect(within(dialog).getAllByText('$180.00')).toHaveLength(2);
    expect(within(dialog).getByText('$120.00 under the $300.00 line')).toBeInTheDocument();
    expect(within(dialog).getByText('At or under the approval line — the owner is not asked')).toBeInTheDocument();

    fireEvent.mouseDown(within(dialog).getByRole('tab', { name: 'Notes (1)' }), { button: 0 });
    expect(within(dialog).getByText('Tenant asked for an afternoon visit.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Rikki/)).toBeInTheDocument();

    fireEvent.mouseDown(within(dialog).getByRole('tab', { name: 'Messages' }), { button: 0 });
    expect(within(dialog).getByText('Tenant is home after 3 pm; owner approved the sink.')).toBeInTheDocument();
    expect(within(dialog).getByText(/AI summary of 4 messages/)).toBeInTheDocument();
  });

  it('reads the visit’s notes when the maintenance app’s copy cannot be read', () => {
    hooks.useInspection.mockReturnValue(visit);
    hooks.useInspectionWorkOrder.mockReturnValue({ isLoading: false, isError: true, data: undefined });
    mount();

    fireEvent.click(screen.getByRole('button', { name: /44781/ }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('#44781')).toBeInTheDocument();
    expect(within(dialog).getByText(/Kitchen sink drips/)).toBeInTheDocument();
  });
});

/** The office, 2026-12-03: "create a job button then it goes to calendar make it manual first". */
describe('Create job', () => {
  it("goes to the Schedule's Day view holding the work order, and does not open the work order instead", () => {
    mount({}, [row({ jobberSchedule: null })]);
    const link = screen.getByRole('link', { name: 'Create job' });
    expect(link.getAttribute('href')).toBe('/schedule?view=day&wo=inspection-1');

    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is offered for a Jobber job with no visit yet, and not once Jobber has one, nor for one cancelled or done', () => {
    mount({}, [
      row({ id: 'a', workOrderNumber: 1, jobberSchedule: { scheduled: false, date: null, startAt: null, completed: false, team: [] } }),
      row({ id: 'b', workOrderNumber: 2, jobberSchedule: { scheduled: true, date: '2026-12-02', startAt: null, completed: false, team: [] } }),
      row({ id: 'c', workOrderNumber: 3, status: 'CANCELLED', jobberSchedule: null }),
      row({ id: 'd', workOrderNumber: 4, status: 'COMPLETED', jobberSchedule: null }),
    ]);
    expect(screen.getAllByRole('link', { name: 'Create job' }).map((link) => link.getAttribute('href'))).toEqual([
      '/schedule?view=day&wo=a',
    ]);
  });
});

/**
 * A work order whose notes or messages say the work was done (the office,
 * 2026-12-10, with work order 44871: "Job is complete." in a vendor's note
 * while the maintenance app still had it "Open / Scheduled").
 */
describe('a work order its notes say is done', () => {
  beforeEach(() => {
    hooks.readNotes.mockReset();
    permissions.granted = new Set(['inspections:read', 'inspections:assign']);
  });

  it('says so on its row, with the sentence and a way to put it back', () => {
    mount({ open: '1' }, [
      row({
        assignments: [],
        reportedDone: { quote: 'Furnace now heats properly. Job is complete.', source: 'NOTE', saidOn: '2026-12-02T18:00:00.000Z' },
      }),
    ]);
    expect(screen.getByText(/^Notes say done/)).toBeInTheDocument();
    expect(screen.getByText('Furnace now heats properly. Job is complete.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not done' })).toBeInTheDocument();
  });

  it('reads the waiting ones on a press, and shows those found done under the filter', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Read notes of waiting work orders' }));
    expect(hooks.readNotes).toHaveBeenCalledTimes(1);
    const [, options] = hooks.readNotes.mock.calls[0]!;
    options.onSuccess({ checked: 30, done: 2 });
    expect(toast.success).toHaveBeenCalledWith('Read 30 waiting work orders: 2 reported done.', expect.anything());
    expect(url.set).toHaveBeenCalledWith({ open: '1', page: 1 });
  });

  it('is not offered to someone who may not assign', () => {
    permissions.granted = new Set(['inspections:read']);
    mount();
    expect(screen.queryByRole('button', { name: 'Read notes of waiting work orders' })).toBeNull();
  });
});
