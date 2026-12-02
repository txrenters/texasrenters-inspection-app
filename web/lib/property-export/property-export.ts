import { isDemoProperty, type AdminProperty } from '@texasrenters/shared';

import { api, queryString, type Page } from '../api';
import { businessToday } from '../clock';
import { csvText, downloadCsv, type CsvCell } from '../csv';
import { formatDateTime } from '../format';

/**
 * The Properties list as a file (2026-12-03): the tab, search and portfolio in
 * force, every page of it rather than the twenty on screen, as CSV or PDF.
 *
 * Made in the browser from the console's own list endpoint, read 100 at a time
 * (the most it hands out). Only our database is read -- nothing billed is
 * called -- and only when somebody presses Export, never on load or on an edit.
 */

/** The filters the page is showing, as the list endpoint takes them. */
export interface PropertyExportQuery {
  search?: string;
  portfolioId?: string;
  occupancy?: string;
  active?: boolean;
}

/** The most the list endpoint hands out in one page. */
const EXPORT_PAGE_SIZE = 100;
/**
 * A ceiling on the pages one export reads: 5,000 properties. The portfolio
 * holds under 600, so this is never reached; it stops a runaway loop from
 * asking forever if the total ever came back wrong.
 */
const MAX_EXPORT_PAGES = 50;

/** Every property the filters match, in the list's own order (by name). */
export async function fetchPropertiesForExport(query: PropertyExportQuery, signal?: AbortSignal): Promise<AdminProperty[]> {
  const rows: AdminProperty[] = [];
  for (let page = 1; page <= MAX_EXPORT_PAGES; page += 1) {
    const result = await api<Page<AdminProperty>>(
      `/api/v1/admin/properties${queryString({ ...query, page, pageSize: EXPORT_PAGE_SIZE })}`,
      { signal },
    );
    rows.push(...result.items);
    if (page >= result.totalPages || !result.items.length) break;
  }
  return rows;
}

/** The list's name for what is shown: "Vacant properties". */
export function propertyExportTitle(occupancy: string | undefined) {
  return occupancy === 'OCCUPIED' ? 'Occupied properties' : occupancy === 'VACANT' ? 'Vacant properties' : 'All properties';
}

/** `Vacant properties 2026-12-03.csv`, the day in Texas. */
export function propertyExportFileName(occupancy: string | undefined, extension: 'csv' | 'pdf', now = new Date()) {
  return `${propertyExportTitle(occupancy)} ${businessToday(now)}.${extension}`;
}

/**
 * The name as the export prints it. A demo property says so on its name, as
 * the page's badge does: every other row is a house somebody lives in, and a
 * file passed around loses the badge.
 */
export const exportName = (row: AdminProperty) => (isDemoProperty(row) ? `${row.name} (Demo)` : row.name);

/** Street lines on one line: "4468 Chimera Bend, Unit 2". */
export const exportStreet = (row: AdminProperty) => [row.addressLine1, row.addressLine2].filter(Boolean).join(', ');

/** The column Status shows: whether TexasRenters still manages it. */
export const exportStatus = (row: AdminProperty) => (row.isActive ? 'Active' : 'Inactive');

/** The CSV's columns: the page's, with the address split so a spreadsheet can sort by city or ZIP. */
const CSV_COLUMNS: Array<{ header: string; value: (row: AdminProperty) => CsvCell }> = [
  { header: 'Property', value: exportName },
  { header: 'Address', value: exportStreet },
  { header: 'City', value: (row) => row.city },
  { header: 'State', value: (row) => row.state },
  { header: 'ZIP', value: (row) => row.postalCode },
  { header: 'Portfolio', value: (row) => row.portfolio?.name ?? 'Unassigned' },
  { header: 'Units', value: (row) => row._count?.units ?? 0 },
  { header: 'Total area', value: (row) => row.totalArea?.label },
  { header: 'Inspections', value: (row) => row._count?.inspections ?? 0 },
  { header: 'Occupancy', value: (row) => row.sourceStatus },
  { header: 'Status', value: exportStatus },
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

/** What the PDF prints above the table: which list, narrowed how, and when. */
export interface PropertiesPdfHeading {
  title: string;
  /** "Portfolio: Nordway", "Search: katy": the filters besides the tab. */
  filters: string[];
  printedAt: Date;
}

export async function propertiesPdf(rows: readonly AdminProperty[], heading: PropertiesPdfHeading): Promise<Blob> {
  // Loaded on the click, so the PDF library is not part of the page.
  const [{ pdf }, { createElement }, { PropertiesDocument }] = await Promise.all([
    import('@react-pdf/renderer'),
    import('react'),
    import('./properties-document'),
  ]);
  return pdf(createElement(PropertiesDocument, { rows, heading }) as Parameters<typeof pdf>[0]).toBlob();
}

export async function downloadPropertiesPdf(rows: readonly AdminProperty[], heading: PropertiesPdfHeading, occupancy: string | undefined) {
  const url = URL.createObjectURL(await propertiesPdf(rows, heading));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = propertyExportFileName(occupancy, 'pdf', heading.printedAt);
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // After the click has handed the file to the browser.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}
