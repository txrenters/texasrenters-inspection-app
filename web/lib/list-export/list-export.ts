import { api, queryString, type Page } from '../api';
import { businessToday } from '../clock';

/**
 * What the console's list exports share (2026-12-03, Properties then
 * Tenants): reading every page of a list the page is showing, naming the
 * file, and printing it as a PDF table.
 *
 * Made in the browser from the console's own list endpoints. Only our
 * database is read -- nothing billed is called -- and only when somebody
 * presses Export, never on load or on an edit.
 */

export type ListQuery = Record<string, string | number | boolean | undefined>;

/** The most a list endpoint hands out in one page (`PaginationDto`'s `@Max(100)`). */
export const EXPORT_PAGE_SIZE = 100;
/**
 * A ceiling on the pages one export reads: 5,000 rows. No list exported has
 * near that many, so this is never reached; it stops a runaway loop from
 * asking forever if a total ever came back wrong.
 */
export const MAX_EXPORT_PAGES = 50;

/** Every row the filters match, in the list's own order. */
export async function fetchEveryPage<T>(path: string, query: ListQuery, signal?: AbortSignal): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; page <= MAX_EXPORT_PAGES; page += 1) {
    const result = await api<Page<T>>(`${path}${queryString({ ...query, page, pageSize: EXPORT_PAGE_SIZE })}`, { signal });
    rows.push(...result.items);
    if (page >= result.totalPages || !result.items.length) break;
  }
  return rows;
}

/** `Vacant properties 2026-12-03.csv`: the list's name and the day in Texas. */
export const exportFileName = (title: string, extension: 'csv' | 'pdf', now = new Date()) => `${title} ${businessToday(now)}.${extension}`;

/** Saved under its name. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // After the click has handed the file to the browser.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/** What the PDF prints above the table: which list, narrowed how, and when. */
export interface ListPdfHeading {
  title: string;
  /** "Portfolio: Nordway", "Search: “katy”": the filters besides the tab. */
  filters: string[];
  printedAt: Date;
}

/** One column of the PDF's table. The widths of a table's columns add up to 100%. */
export interface ListPdfColumn<T> {
  label: string;
  width: string;
  right?: boolean;
  value: (row: T) => string;
}

/** What the rows are, for "132 properties" and "1 tenant". */
export interface ListNoun {
  one: string;
  many: string;
}

export interface ListPdf<T> {
  rows: readonly T[];
  columns: ReadonlyArray<ListPdfColumn<T>>;
  heading: ListPdfHeading;
  noun: ListNoun;
  rowKey: (row: T) => string;
}

export async function listPdf<T>(list: ListPdf<T>): Promise<Blob> {
  // Loaded on the click, so the PDF library is not part of the page.
  const [{ pdf }, { createElement }, { ListDocument }] = await Promise.all([
    import('@react-pdf/renderer'),
    import('react'),
    import('./list-document'),
  ]);
  return pdf(createElement(ListDocument, list as ListPdf<unknown>) as Parameters<typeof pdf>[0]).toBlob();
}

export async function downloadListPdf<T>(list: ListPdf<T>) {
  saveBlob(await listPdf(list), exportFileName(list.heading.title, 'pdf', list.heading.printedAt));
}
