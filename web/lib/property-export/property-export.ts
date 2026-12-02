import { isDemoProperty, type AdminProperty } from '@texasrenters/shared';

import { csvText, downloadCsv, type CsvCell } from '../csv';
import { formatDateTime } from '../format';
import { downloadListPdf, exportFileName, fetchEveryPage, type ListPdfColumn, type ListPdfHeading } from '../list-export/list-export';

/**
 * The Properties list as a file (2026-12-03): the tab, search and portfolio in
 * force, every page of it rather than the twenty on screen, as CSV or PDF.
 * Read and made as every list export is (`list-export`).
 */

/** The filters the page is showing, as the list endpoint takes them. */
export interface PropertyExportQuery {
  search?: string;
  portfolioId?: string;
  occupancy?: string;
  active?: boolean;
}

/** Every property the filters match, in the list's own order (by name). */
export const fetchPropertiesForExport = (query: PropertyExportQuery, signal?: AbortSignal) =>
  fetchEveryPage<AdminProperty>('/api/v1/admin/properties', { ...query }, signal);

/** The list's name for what is shown: "Vacant properties". */
export function propertyExportTitle(occupancy: string | undefined) {
  return occupancy === 'OCCUPIED' ? 'Occupied properties' : occupancy === 'VACANT' ? 'Vacant properties' : 'All properties';
}

/** `Vacant properties 2026-12-03.csv`, the day in Texas. */
export const propertyExportFileName = (occupancy: string | undefined, extension: 'csv' | 'pdf', now = new Date()) =>
  exportFileName(propertyExportTitle(occupancy), extension, now);

/**
 * The name as the export prints it. A demo property says so on its name, as
 * the page's badge does: every other row is a house somebody lives in, and a
 * file passed around loses the badge.
 */
export const exportName = (row: AdminProperty) => (isDemoProperty(row) ? `${row.name} (Demo)` : row.name);

/** Street lines on one line: "4468 Chimera Bend, Unit 2". */
const street = (row: AdminProperty) => [row.addressLine1, row.addressLine2].filter(Boolean).join(', ');

/** The CSV's columns: the page's, with the address split so a spreadsheet can sort by city or ZIP. */
const CSV_COLUMNS: Array<{ header: string; value: (row: AdminProperty) => CsvCell }> = [
  { header: 'Property', value: exportName },
  { header: 'Address', value: street },
  { header: 'City', value: (row) => row.city },
  { header: 'State', value: (row) => row.state },
  { header: 'ZIP', value: (row) => row.postalCode },
  { header: 'Portfolio', value: (row) => row.portfolio?.name ?? 'Unassigned' },
  { header: 'Units', value: (row) => row._count?.units ?? 0 },
  { header: 'Total area', value: (row) => row.totalArea?.label },
  { header: 'Inspections', value: (row) => row._count?.inspections ?? 0 },
  { header: 'Occupancy', value: (row) => row.sourceStatus },
  { header: 'Status', value: (row) => (row.isActive ? 'Active' : 'Inactive') },
  { header: 'Last synced', value: (row) => (row.lastSyncedAt ? formatDateTime(row.lastSyncedAt) : null) },
  { header: 'Propertyware ID', value: (row) => row.externalId },
];

export function propertiesCsv(rows: readonly AdminProperty[]) {
  return csvText(
    CSV_COLUMNS.map((column) => column.header),
    rows.map((row) => CSV_COLUMNS.map((column) => column.value(row))),
  );
}

export function downloadPropertiesCsv(rows: readonly AdminProperty[], occupancy: string | undefined) {
  downloadCsv(propertyExportFileName(occupancy, 'csv'), propertiesCsv(rows));
}

/** The PDF's columns: the page's, the address on one line. */
export const PROPERTY_PDF_COLUMNS: Array<ListPdfColumn<AdminProperty>> = [
  { label: 'Property', width: '21%', value: exportName },
  {
    label: 'Address',
    width: '29%',
    value: (row) => [street(row), row.city, [row.state, row.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
  },
  { label: 'Portfolio', width: '16%', value: (row) => row.portfolio?.name ?? 'Unassigned' },
  { label: 'Units', width: '6%', right: true, value: (row) => String(row._count?.units ?? 0) },
  { label: 'Total area', width: '11%', value: (row) => row.totalArea?.label ?? '' },
  { label: 'Inspections', width: '9%', right: true, value: (row) => String(row._count?.inspections ?? 0) },
  { label: 'Occupancy', width: '8%', value: (row) => row.sourceStatus ?? '' },
];

/** Saved as `Vacant properties 2026-12-03.pdf`: the heading's title names the file. */
export const downloadPropertiesPdf = (rows: readonly AdminProperty[], heading: ListPdfHeading) =>
  downloadListPdf({ rows, columns: PROPERTY_PDF_COLUMNS, heading, noun: { one: 'property', many: 'properties' }, rowKey: (row) => row.id });
