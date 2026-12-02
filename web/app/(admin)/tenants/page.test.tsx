import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TenantsPage from './page';

/** Tenancies from the office's Propertyware report. Everything invented. */

const hooks = vi.hoisted(() => ({ useTenants: vi.fn() }));
vi.mock('@/lib/queries', () => hooks);
const url = vi.hoisted(() => ({
  state: { page: 1, q: '', enrollment: '' },
  set: vi.fn(),
  reset: vi.fn(),
}));
vi.mock('@/lib/url-state', () => ({ useUrlState: () => [url.state, url.set, url.reset] }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
/** The file is made and saved by the export module, tested on its own; here it records what it was asked for. */
const exporter = vi.hoisted(() => ({
  fetchTenantsForExport: vi.fn(),
  downloadTenantsCsv: vi.fn(),
  downloadTenantsPdf: vi.fn(),
  tenantExportTitle: (enrollment?: string) => (enrollment === 'TBP' ? 'Benefit package tenants' : 'Active tenants'),
}));
vi.mock('@/lib/tenant-export/tenant-export', () => exporter);

const tenant = (over: Record<string, unknown> = {}) => ({
  id: 'tenant-1',
  leaseName: 'Sam Example',
  sourceStatus: 'Active',
  startDate: null,
  endDate: null,
  tbpEnrollment: 'Yes',
  zone: 'Zone 1',
  managementPlan: null,
  hvacPlan: null,
  hvacFilterSizes: [],
  lastFilterDelivery: null,
  lastOccupiedInspection: null,
  addressLine1: '100 Example Way',
  city: 'Testville',
  state: 'TX',
  postalCode: '77000',
  building: { id: 'building-1', name: '100 Example Way', addressLine1: '100 Example Way' },
  ...over,
});

function mount(items = [tenant()]) {
  hooks.useTenants.mockReturnValue({
    isLoading: false,
    isError: false,
    data: { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 },
  });
  return render(<TenantsPage />);
}

beforeEach(() => {
  url.state = { page: 1, q: '', enrollment: '' };
  url.reset.mockReset();
  vi.mocked(toast.error).mockReset();
  exporter.fetchTenantsForExport.mockReset();
  exporter.downloadTenantsCsv.mockReset();
  exporter.downloadTenantsPdf.mockReset();
});

/** Opens a menu as a pointer does: Radix opens on pointer-down, not on click. */
const openMenu = (name: string) =>
  fireEvent.pointerDown(screen.getByRole('button', { name }), { button: 0, pointerId: 1, pointerType: 'mouse' });

/** Exporting the list, as on Properties: the tab and search on screen, every page of it. */
describe('exporting the list', () => {
  it('saves the open tab as a CSV, every page of it, with the search on screen', async () => {
    url.state = { page: 4, q: 'oak', enrollment: 'TBP' };
    const rows = [tenant()];
    exporter.fetchTenantsForExport.mockResolvedValue(rows);
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV (spreadsheet)' }));

    await waitFor(() => expect(exporter.downloadTenantsCsv).toHaveBeenCalledWith(rows, 'TBP'));
    // The whole list, not the page on screen: no page number goes with it.
    expect(exporter.fetchTenantsForExport).toHaveBeenCalledWith({ search: 'oak', active: true, enrollment: 'TBP' });
    expect(exporter.downloadTenantsPdf).not.toHaveBeenCalled();
  });

  it('prints a PDF headed by the tab and the search', async () => {
    url.state = { page: 1, q: 'oak', enrollment: 'TBP' };
    const rows = [tenant()];
    exporter.fetchTenantsForExport.mockResolvedValue(rows);
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF' }));

    await waitFor(() => expect(exporter.downloadTenantsPdf).toHaveBeenCalledTimes(1));
    const [sent, heading] = exporter.downloadTenantsPdf.mock.calls[0]!;
    expect(sent).toBe(rows);
    expect(heading).toMatchObject({ title: 'Benefit package tenants', filters: ['Search: “oak”'] });
  });

  it('exports every active tenant when no tab or search is set', async () => {
    exporter.fetchTenantsForExport.mockResolvedValue([tenant()]);
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF' }));

    await waitFor(() => expect(exporter.downloadTenantsPdf).toHaveBeenCalled());
    expect(exporter.fetchTenantsForExport).toHaveBeenCalledWith({ search: '', active: true, enrollment: undefined });
    expect(exporter.downloadTenantsPdf.mock.calls[0]![1]).toMatchObject({ title: 'Active tenants', filters: [] });
  });

  it('says why when the list could not be read', async () => {
    exporter.fetchTenantsForExport.mockRejectedValue(new Error('The console could not reach the server.'));
    mount();

    openMenu('Export');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV (spreadsheet)' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The console could not reach the server.'));
    expect(exporter.downloadTenantsCsv).not.toHaveBeenCalled();
  });

  it('cannot be pressed on an empty list', () => {
    mount([]);
    expect(screen.getByRole('button', { name: 'Export' }).hasAttribute('disabled')).toBe(true);
  });
});

describe('the tenants list', () => {
  it('opens the property a tenancy matched', () => {
    mount();

    const table = screen.getByRole('table', { name: 'Active tenancies' });
    expect(within(table).getByRole('link', { name: '100 Example Way' }).getAttribute('href')).toBe(
      '/properties/building-1',
    );
  });

  it('says so, and links nothing, when the address matched no property', () => {
    mount([tenant({ building: null })]);

    const table = screen.getByRole('table', { name: 'Active tenancies' });
    expect(within(table).queryByRole('link')).toBeNull();
    expect(within(table).getByText(/not matched to a property/)).toBeTruthy();
  });

  it('gives a way back from a filter that matched nothing', () => {
    url.state = { page: 1, q: 'nobody', enrollment: '' };
    mount([]);

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(url.reset).toHaveBeenCalled();
  });
});
