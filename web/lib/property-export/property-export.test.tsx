/**
 * @vitest-environment node
 *
 * The PDF is rendered on @react-pdf's Node build, as the purchasing PDFs are
 * tested: the console renders it in the browser, but it has no images -- the
 * one thing the two builds handle differently.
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

import { PropertiesDocument, propertiesSummaryLine } from './properties-document';
import { fetchPropertiesForExport, propertiesCsv, propertyExportFileName, propertyExportTitle } from './property-export';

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

const page = (items: AdminProperty[], pageNumber: number, totalPages: number) => ({
  items,
  total: items.length * totalPages,
  page: pageNumber,
  pageSize: 100,
  totalPages,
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

describe('reading the whole list for an export', () => {
  it('reads every page, 100 at a time, with the filters on screen', async () => {
    api
      .mockResolvedValueOnce(page([property({ id: 'a' })], 1, 3))
      .mockResolvedValueOnce(page([property({ id: 'b' })], 2, 3))
      .mockResolvedValueOnce(page([property({ id: 'c' })], 3, 3));

    const rows = await fetchPropertiesForExport({ search: 'katy', portfolioId: 'p-1', occupancy: 'VACANT', active: true });

    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(api).toHaveBeenCalledTimes(3);
    const first = new URL(`http://x${api.mock.calls[0]![0] as string}`).searchParams;
    expect(Object.fromEntries(first)).toEqual({ search: 'katy', portfolioId: 'p-1', occupancy: 'VACANT', active: 'true', page: '1', pageSize: '100' });
    expect(new URL(`http://x${api.mock.calls[2]![0] as string}`).searchParams.get('page')).toBe('3');
  });

  it('leaves out the filters nobody set', async () => {
    api.mockResolvedValueOnce(page([property()], 1, 1));
    await fetchPropertiesForExport({ search: '', portfolioId: '', occupancy: undefined, active: true });
    expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/properties?active=true&page=1&pageSize=100');
  });

  it('asks once for a list that fits on one page', async () => {
    api.mockResolvedValueOnce(page([property()], 1, 1));
    await fetchPropertiesForExport({ occupancy: 'VACANT' });
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('stops at its ceiling if the total never ends', async () => {
    // A total that came back wrong must not keep the loop asking forever.
    api.mockImplementation(async () => page([property()], 1, 10_000));
    const rows = await fetchPropertiesForExport({});
    expect(api).toHaveBeenCalledTimes(50);
    expect(rows).toHaveLength(50);
  });

  it('stops on an empty page whatever the total says', async () => {
    api.mockResolvedValueOnce(page([property()], 1, 5)).mockResolvedValueOnce(page([], 2, 5));
    await fetchPropertiesForExport({});
    expect(api).toHaveBeenCalledTimes(2);
  });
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

describe('the file names', () => {
  it('names the tab and the day in Texas', () => {
    // 03:00 UTC on the 4th is still the evening of the 3rd in Texas.
    const late = new Date('2026-12-04T03:00:00.000Z');
    expect(propertyExportFileName('VACANT', 'csv', late)).toBe('Vacant properties 2026-12-03.csv');
    expect(propertyExportFileName('OCCUPIED', 'pdf', late)).toBe('Occupied properties 2026-12-03.pdf');
    expect(propertyExportFileName(undefined, 'csv', late)).toBe('All properties 2026-12-03.csv');
  });

  it('titles the list as its tab does', () => {
    expect(propertyExportTitle('VACANT')).toBe('Vacant properties');
    expect(propertyExportTitle('')).toBe('All properties');
  });
});

describe('the PDF', () => {
  const heading = { title: 'Vacant properties', filters: ['Portfolio: Example Portfolio'], printedAt: new Date('2026-12-03T16:42:00.000Z') };

  it('says how many, what narrowed them and when it was printed', () => {
    expect(propertiesSummaryLine(132, heading)).toBe('132 properties · Portfolio: Example Portfolio · Printed 12/03/2026, 10:42 AM');
    expect(propertiesSummaryLine(1, { ...heading, filters: [] })).toBe('1 property · Printed 12/03/2026, 10:42 AM');
  });

  it('renders every property, over as many pages as it takes, each one numbered', async () => {
    const rows = Array.from({ length: 140 }, (_, index) => property({ id: `b-${index}`, name: `${index + 1} Sample Way` }));
    rows.push(property({ id: 'demo', name: 'Demo Property 1', sourceSystem: 'demo' }));
    const pdf = await renderToBuffer(<PropertiesDocument heading={heading} rows={rows} />);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const pages = await pageTexts(pdf);
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((text, index) => {
      // The table's heading repeats, and the footer says which page it is.
      expect(text).toContain('Inspections');
      expect(text).toContain(`Page ${index + 1} of ${pages.length}`);
    });
    const all = pages.join(' ');
    expect(all).toContain('141 properties');
    expect(all).toContain('140 Sample Way');
    expect(all).toContain('Demo Property 1 (Demo)');
    expect(all).toContain('12 Sample Way, Katy, TX 77000');
  });

  it('says so when nothing matches', async () => {
    const pages = await pageTexts(await renderToBuffer(<PropertiesDocument heading={heading} rows={[]} />));
    expect(pages.join(' ')).toContain('No property matches these filters.');
  });
});
