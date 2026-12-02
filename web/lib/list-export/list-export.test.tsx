/**
 * @vitest-environment node
 *
 * The PDF is rendered on @react-pdf's Node build, as the purchasing PDFs are
 * tested: the console renders it in the browser, but it has no images -- the
 * one thing the two builds handle differently.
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

import { ListDocument, listSummaryLine } from './list-document';
import { exportFileName, fetchEveryPage, type ListPdfColumn } from './list-export';

/** Pages of invented rows, as a list endpoint answers. */
const page = (ids: string[], pageNumber: number, totalPages: number) => ({
  items: ids.map((id) => ({ id })),
  total: ids.length * totalPages,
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

describe('reading every page of a list', () => {
  it('reads every page, 100 at a time, with the filters on screen', async () => {
    api
      .mockResolvedValueOnce(page(['a'], 1, 3))
      .mockResolvedValueOnce(page(['b'], 2, 3))
      .mockResolvedValueOnce(page(['c'], 3, 3));

    const rows = await fetchEveryPage<{ id: string }>('/api/v1/admin/things', { search: 'katy', kind: 'VACANT', active: true });

    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(api).toHaveBeenCalledTimes(3);
    const first = new URL(`http://x${api.mock.calls[0]![0] as string}`);
    expect(first.pathname).toBe('/api/v1/admin/things');
    expect(Object.fromEntries(first.searchParams)).toEqual({ search: 'katy', kind: 'VACANT', active: 'true', page: '1', pageSize: '100' });
    expect(new URL(`http://x${api.mock.calls[2]![0] as string}`).searchParams.get('page')).toBe('3');
  });

  it('leaves out the filters nobody set', async () => {
    api.mockResolvedValueOnce(page(['a'], 1, 1));
    await fetchEveryPage('/api/v1/admin/things', { search: '', kind: undefined, active: true });
    expect(api.mock.calls[0]![0]).toBe('/api/v1/admin/things?active=true&page=1&pageSize=100');
  });

  it('asks once for a list that fits on one page', async () => {
    api.mockResolvedValueOnce(page(['a'], 1, 1));
    await fetchEveryPage('/api/v1/admin/things', {});
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('stops at its ceiling if the total never ends', async () => {
    // A total that came back wrong must not keep the loop asking forever.
    api.mockImplementation(async () => page(['a'], 1, 10_000));
    const rows = await fetchEveryPage('/api/v1/admin/things', {});
    expect(api).toHaveBeenCalledTimes(50);
    expect(rows).toHaveLength(50);
  });

  it('stops on an empty page whatever the total says', async () => {
    api.mockResolvedValueOnce(page(['a'], 1, 5)).mockResolvedValueOnce(page([], 2, 5));
    await fetchEveryPage('/api/v1/admin/things', {});
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('passes on the server’s refusal', async () => {
    api.mockRejectedValueOnce(new Error('You do not have permission to read this.'));
    await expect(fetchEveryPage('/api/v1/admin/things', {})).rejects.toThrow('You do not have permission to read this.');
  });
});

describe('the file name', () => {
  it('names the list and the day in Texas', () => {
    // 03:00 UTC on the 4th is still the evening of the 3rd in Texas.
    expect(exportFileName('Vacant properties', 'csv', new Date('2026-12-04T03:00:00.000Z'))).toBe('Vacant properties 2026-12-03.csv');
    expect(exportFileName('Active tenants', 'pdf', new Date('2026-12-04T03:00:00.000Z'))).toBe('Active tenants 2026-12-03.pdf');
  });
});

describe('the PDF', () => {
  type Row = { id: string; name: string; count: number };
  const columns: Array<ListPdfColumn<Row>> = [
    { label: 'Name', width: '70%', value: (row) => row.name },
    { label: 'Count', width: '30%', right: true, value: (row) => String(row.count) },
  ];
  const heading = { title: 'Sample list', filters: ['Search: “oak”'], printedAt: new Date('2026-12-03T16:42:00.000Z') };
  const noun = { one: 'row', many: 'rows' };

  it('says how many, what narrowed them and when it was printed', () => {
    expect(listSummaryLine(132, noun, heading)).toBe('132 rows · Search: “oak” · Printed 12/03/2026, 10:42 AM');
    expect(listSummaryLine(1, noun, { ...heading, filters: [] })).toBe('1 row · Printed 12/03/2026, 10:42 AM');
    expect(listSummaryLine(1_204, noun, { ...heading, filters: [] })).toBe('1,204 rows · Printed 12/03/2026, 10:42 AM');
  });

  it('renders every row, over as many pages as it takes, each one numbered', async () => {
    const rows = Array.from({ length: 140 }, (_, index) => ({ id: `r-${index}`, name: `Row ${index + 1}`, count: index }));
    const pdf = await renderToBuffer(<ListDocument columns={columns} heading={heading} noun={noun} rowKey={(row) => row.id} rows={rows} />);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const pages = await pageTexts(pdf);
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((text, index) => {
      // The table's heading repeats, and the footer names the list and the page.
      expect(text).toContain('Count');
      expect(text).toContain('Sample list');
      expect(text).toContain(`Page ${index + 1} of ${pages.length}`);
    });
    const all = pages.join(' ');
    expect(all).toContain('140 rows');
    expect(all).toContain('Row 1 ');
    expect(all).toContain('Row 140');
  });

  it('says so when nothing matches', async () => {
    const pdf = await renderToBuffer(<ListDocument columns={columns} heading={heading} noun={noun} rowKey={(row) => row.id} rows={[]} />);
    expect((await pageTexts(pdf)).join(' ')).toContain('Nothing matches these filters.');
  });
});
