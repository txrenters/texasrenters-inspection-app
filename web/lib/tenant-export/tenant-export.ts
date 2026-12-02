import { csvText, downloadCsv, type CsvCell } from '../csv';
import { downloadListPdf, exportFileName, fetchEveryPage, type ListPdfColumn, type ListPdfHeading } from '../list-export/list-export';
import type { AdminTenant } from '../queries';

/**
 * The Tenants list as a file (2026-12-03, as Properties): the tab and search
 * in force, every page of it rather than the twenty on screen, as CSV or PDF.
 * Read and made as every list export is (`list-export`).
 */

/** The filters the page is showing, as the list endpoint takes them. */
export interface TenantExportQuery {
  search?: string;
  enrollment?: string;
  active?: boolean;
}

/** Every tenancy the filters match, in the list's own order (by lease name). */
export const fetchTenantsForExport = (query: TenantExportQuery, signal?: AbortSignal) =>
  fetchEveryPage<AdminTenant>('/api/v1/admin/tenants', { ...query }, signal);

/** The list's name for the open tab: "Benefit package tenants". */
export function tenantExportTitle(enrollment: string | undefined) {
  return enrollment === 'TBP' ? 'Benefit package tenants' : enrollment === 'NOT_TBP' ? 'Tenants not enrolled' : 'Active tenants';
}

/** `Benefit package tenants 2026-12-03.csv`, the day in Texas. */
export const tenantExportFileName = (enrollment: string | undefined, extension: 'csv' | 'pdf', now = new Date()) =>
  exportFileName(tenantExportTitle(enrollment), extension, now);

/**
 * The street the page shows: the report's own, else the property it matched.
 * The same fallback as the page's Property column.
 */
const street = (row: AdminTenant) => row.addressLine1 ?? row.building?.addressLine1 ?? row.building?.name ?? '';

/** The CSV's columns: the page's, with the address split so a spreadsheet can sort by city or ZIP. */
const CSV_COLUMNS: Array<{ header: string; value: (row: AdminTenant) => CsvCell }> = [
  { header: 'Tenant', value: (row) => row.leaseName },
  { header: 'Address', value: street },
  { header: 'City', value: (row) => row.city },
  { header: 'State', value: (row) => row.state },
  { header: 'ZIP', value: (row) => row.postalCode },
  // The page says "not matched to a property" under such an address; a file keeps it as a column.
  { header: 'Matched to a property', value: (row) => (row.building ? 'Yes' : 'No') },
  { header: 'Benefit package', value: (row) => row.tbpEnrollment },
  { header: 'Zone', value: (row) => row.zone },
  { header: 'HVAC plan', value: (row) => row.hvacPlan },
  { header: 'Filter sizes', value: (row) => row.hvacFilterSizes.join(', ') },
  // Free text in the report ("04/09/2026 - Moses"), kept as written, as the page shows it.
  { header: 'Last filter delivery', value: (row) => row.lastFilterDelivery },
];

export function tenantsCsv(rows: readonly AdminTenant[]) {
  return csvText(
    CSV_COLUMNS.map((column) => column.header),
    rows.map((row) => CSV_COLUMNS.map((column) => column.value(row))),
  );
}

export function downloadTenantsCsv(rows: readonly AdminTenant[], enrollment: string | undefined) {
  downloadCsv(tenantExportFileName(enrollment, 'csv'), tenantsCsv(rows));
}

/** The PDF's columns: the page's, the address on one line. */
export const TENANT_PDF_COLUMNS: Array<ListPdfColumn<AdminTenant>> = [
  { label: 'Tenant', width: '19%', value: (row) => row.leaseName },
  {
    label: 'Property',
    width: '29%',
    value: (row) => [street(row), row.city, [row.state, row.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
  },
  // Wide enough for its heading on one line: at 10% it broke as "Benefit pack-age".
  { label: 'Benefit package', width: '12%', value: (row) => row.tbpEnrollment ?? '' },
  { label: 'Zone', width: '7%', value: (row) => row.zone ?? '' },
  { label: 'HVAC plan', width: '10%', value: (row) => row.hvacPlan ?? '' },
  { label: 'Filter sizes', width: '10%', value: (row) => row.hvacFilterSizes.join(', ') },
  { label: 'Last filter delivery', width: '13%', value: (row) => row.lastFilterDelivery ?? '' },
];

/** Saved as `Active tenants 2026-12-03.pdf`: the heading's title names the file. */
export const downloadTenantsPdf = (rows: readonly AdminTenant[], heading: ListPdfHeading) =>
  downloadListPdf({ rows, columns: TENANT_PDF_COLUMNS, heading, noun: { one: 'tenant', many: 'tenants' }, rowKey: (row) => row.id });
