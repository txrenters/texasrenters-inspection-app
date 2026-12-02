/**
 * @vitest-environment node
 *
 * Paging, naming and the PDF's layout are `list-export`'s and tested there;
 * these are the Properties list's own columns and words.
 */
import { renderToBuffer } from '@react-pdf/renderer';
import type { AdminProperty } from '@texasrenters/shared';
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
import {
  PROPERTY_PDF_COLUMNS,
  fetchPropertiesForExport,
  propertiesCsv,
  propertyExportFileName,
  propertyExportTitle,
} from './property-export';

/** Every name and address invented. */
const property = (over: Partial<AdminProperty> = {}): AdminProperty => ({
  id: 'building-1',
  externalId: 'pw-1',
  name: '12 Sample Way',
  addressLine1: '12 Sample Way',
  addressLine2: null,
  city: 'Katy',
  state: 'TX',
  postalCode: '77000',
  sourceStatus: 'Vacant',
  sourceSystem: 'propertyware',
  isActive: true,
  lastSyncedAt: '2026-12-02T13:00:00.000Z',
  portfolio: { id: 'p-1', name: 'Example Portfolio', externalId: 'pw-p-1' },
  totalArea: { value: 1850, unit: 'sq ft', source: 'PROPERTYWARE_BUILDING', derived: false, updatedAt: null, label: '1,850 sq ft' },
  _count: { units: 1, inspections: 3 },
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

it('reads the properties list with the filters on screen', async () => {
  api.mockResolvedValueOnce({ items: [property()], total: 1, page: 1, pageSize: 100, totalPages: 1 });
  await fetchPropertiesForExport({ search: 'katy', portfolioId: 'p-1', occupancy: 'VACANT', active: true });
  expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/properties?search=katy&portfolioId=p-1&occupancy=VACANT&active=true&page=1&pageSize=100');
});

describe('the CSV', () => {
  it('prints the columns, the address split for sorting by city or ZIP', () => {
    const [header, row] = propertiesCsv([property({ addressLine2: 'Unit 2' })]).split('\r\n');
    expect(header).toBe('Property,Address,City,State,ZIP,Portfolio,Units,Total area,Inspections,Occupancy,Status,Last synced,Propertyware ID');
    expect(row).toMatch(/^12 Sample Way,"12 Sample Way, Unit 2",Katy,TX,77000,Example Portfolio,1,"1,850 sq ft",3,Vacant,Active,"Dec 2, 2026, 7:00\sAM",pw-1$/);
  });

  it('says a demo property is one, on its name', () => {
    // The page badges it; a file passed around loses the badge.
    const [, row] = propertiesCsv([property({ name: 'Demo Property 1', sourceSystem: 'demo' })]).split('\r\n');
    expect(row!.startsWith('Demo Property 1 (Demo),')).toBe(true);
  });

  it('names a property with no portfolio as unassigned, as the page does', () => {
    const [, row] = propertiesCsv([property({ portfolio: null })]).split('\r\n');
    expect(row).toContain(',Unassigned,');
  });

  it('never hands a spreadsheet a formula', () => {
    const [, row] = propertiesCsv([property({ name: '=HYPERLINK("x")' })]).split('\r\n');
    expect(row!.startsWith(`"'=HYPERLINK(""x"")",`)).toBe(true);
  });

  it('is only the header for an empty list', () => {
    expect(propertiesCsv([]).split('\r\n')).toHaveLength(1);
  });
});

describe('the names', () => {
  it('titles the list as its tab does', () => {
    expect(propertyExportTitle('VACANT')).toBe('Vacant properties');
    expect(propertyExportTitle('OCCUPIED')).toBe('Occupied properties');
    expect(propertyExportTitle('')).toBe('All properties');
  });

  it('names the file for the tab and the day in Texas', () => {
    const late = new Date('2026-12-04T03:00:00.000Z');
    expect(propertyExportFileName('VACANT', 'csv', late)).toBe('Vacant properties 2026-12-03.csv');
    expect(propertyExportFileName(undefined, 'pdf', late)).toBe('All properties 2026-12-03.pdf');
  });
});

it('prints the PDF with the address on one line and the demo property marked', async () => {
  const widths = PROPERTY_PDF_COLUMNS.reduce((sum, column) => sum + Number.parseFloat(column.width), 0);
  expect(widths).toBe(100);

  const rows = [property(), property({ id: 'demo', name: 'Demo Property 1', sourceSystem: 'demo', portfolio: null })];
  const heading = { title: 'Vacant properties', filters: ['Portfolio: Example Portfolio'], printedAt: new Date('2026-12-03T16:42:00.000Z') };
  const pdf = await renderToBuffer(
    <ListDocument columns={PROPERTY_PDF_COLUMNS} heading={heading} noun={{ one: 'property', many: 'properties' }} rowKey={(row) => row.id} rows={rows} />,
  );
  const text = (await pageTexts(pdf)).join(' ');
  expect(text).toContain('2 properties · Portfolio: Example Portfolio · Printed 12/03/2026, 10:42 AM');
  expect(text).toContain('12 Sample Way, Katy, TX 77000');
  expect(text).toContain('Demo Property 1 (Demo)');
  expect(text).toContain('Unassigned');
});
