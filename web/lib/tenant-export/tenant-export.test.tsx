/**
 * @vitest-environment node
 *
 * Paging, naming and the PDF's layout are `list-export`'s and tested there;
 * these are the Tenants list's own columns and words.
 */
import { renderToBuffer } from '@react-pdf/renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({
  api,
  queryString: (input: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams();
    Object.entries(input).forEach(([key, value]) => {
      if (value !== undefined && value !== '') params.set(key, String(value));
    });
    return params.toString() ? `?${params.toString()}` : '';
  },
}));

import { ListDocument } from '../list-export/list-document';
import type { AdminTenant } from '../queries';
import {
  TENANT_PDF_COLUMNS,
  fetchTenantsForExport,
  tenantExportFileName,
  tenantExportTitle,
  tenantsCsv,
} from './tenant-export';

/** A tenancy from the office's Propertyware report. Everything invented. */
const tenant = (over: Partial<AdminTenant> = {}): AdminTenant => ({
  id: 'tenant-1',
  leaseName: 'Sam Example',
  sourceStatus: 'Active',
  startDate: null,
  endDate: null,
  tbpEnrollment: 'Yes',
  zone: 'Zone 1',
  managementPlan: null,
  hvacPlan: 'Monthly',
  hvacFilterSizes: ['16x25x1', '20x20x1'],
  lastFilterDelivery: '04/09/2026 - Pat',
  lastOccupiedInspection: null,
  addressLine1: '100 Example Way',
  city: 'Testville',
  state: 'TX',
  postalCode: '77000',
  building: { id: 'building-1', name: '100 Example Way', addressLine1: '100 Example Way' },
  ...over,
});

/** Every page's text, as a reader of the PDF would see it. */
async function pageTexts(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return pages;
}

beforeEach(() => api.mockReset());

it('reads the tenants list with the tab and search on screen', async () => {
  api.mockResolvedValueOnce({ items: [tenant()], total: 1, page: 1, pageSize: 100, totalPages: 1 });
  await fetchTenantsForExport({ search: 'oak', enrollment: 'TBP', active: true });
  expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/tenants?search=oak&enrollment=TBP&active=true&page=1&pageSize=100');
});

describe('the CSV', () => {
  it('prints the page’s columns, the address split for sorting by city or ZIP', () => {
    const [header, row] = tenantsCsv([tenant()]).split('\r\n');
    expect(header).toBe('Tenant,Address,City,State,ZIP,Matched to a property,Benefit package,Zone,HVAC plan,Filter sizes,Last filter delivery');
    expect(row).toBe('Sam Example,100 Example Way,Testville,TX,77000,Yes,Yes,Zone 1,Monthly,"16x25x1, 20x20x1",04/09/2026 - Pat');
  });

  it('says when a tenancy matched no property, as the page does under its address', () => {
    const [, row] = tenantsCsv([tenant({ building: null })]).split('\r\n');
    expect(row).toContain(',77000,No,');
  });

  it('takes the street from the property when the report gave none, as the page does', () => {
    const [, row] = tenantsCsv([tenant({ addressLine1: null, building: { id: 'b', name: 'Sample Court', addressLine1: '7 Sample Ct' } })]).split('\r\n');
    expect(row!.startsWith('Sam Example,7 Sample Ct,')).toBe(true);
  });

  it('leaves empty what the report left empty', () => {
    const [, row] = tenantsCsv([tenant({ tbpEnrollment: null, zone: null, hvacPlan: null, hvacFilterSizes: [], lastFilterDelivery: null })]).split('\r\n');
    expect(row!.endsWith(',Yes,,,,,')).toBe(true);
  });

  it('never hands a spreadsheet a formula', () => {
    const [, row] = tenantsCsv([tenant({ leaseName: '@SUM(A1)' })]).split('\r\n');
    expect(row!.startsWith(`'@SUM(A1),`)).toBe(true);
  });
});

describe('the names', () => {
  it('titles the list as its tab does', () => {
    expect(tenantExportTitle(undefined)).toBe('Active tenants');
    expect(tenantExportTitle('TBP')).toBe('Benefit package tenants');
    expect(tenantExportTitle('NOT_TBP')).toBe('Tenants not enrolled');
  });

  it('names the file for the tab and the day in Texas', () => {
    const late = new Date('2026-12-04T03:00:00.000Z');
    expect(tenantExportFileName('TBP', 'csv', late)).toBe('Benefit package tenants 2026-12-03.csv');
    expect(tenantExportFileName(undefined, 'pdf', late)).toBe('Active tenants 2026-12-03.pdf');
  });
});

it('prints the PDF with the address on one line', async () => {
  const widths = TENANT_PDF_COLUMNS.reduce((sum, column) => sum + Number.parseFloat(column.width), 0);
  expect(widths).toBe(100);

  const heading = { title: 'Benefit package tenants', filters: ['Search: “oak”'], printedAt: new Date('2026-12-03T16:42:00.000Z') };
  const pdf = await renderToBuffer(
    <ListDocument columns={TENANT_PDF_COLUMNS} heading={heading} noun={{ one: 'tenant', many: 'tenants' }} rowKey={(row) => row.id} rows={[tenant()]} />,
  );
  const text = (await pageTexts(pdf)).join(' ');
  expect(text).toContain('1 tenant · Search: “oak” · Printed 12/03/2026, 10:42 AM');
  expect(text).toContain('100 Example Way, Testville, TX 77000');
  expect(text).toContain('16x25x1, 20x20x1');
  expect(text).toContain('04/09/2026 - Pat');
});
