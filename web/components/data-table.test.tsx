import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DataTable, type Column } from './data-table';

type Row = { id: string; day: string };

const ROWS: Row[] = [
  { id: 'a', day: 'Dec 31, 2026' },
  { id: 'b', day: 'Dec 24, 2026' },
];

const COLUMNS: Array<Column<Row>> = [
  { key: 'property', header: 'Property', primary: true, cell: (row) => row.id },
  { key: 'scheduled', header: 'Scheduled', sortable: true, cell: (row) => row.day },
];

const table = (props: Partial<Parameters<typeof DataTable<Row>>[0]> = {}) => (
  <DataTable columns={COLUMNS} rowKey={(row) => row.id} rows={ROWS} {...props} />
);

/**
 * Turning the list around (the office, 2026-09-21: "can we add a function also
 * in this column that if I click the sort will rotate from that to newest?").
 *
 * The order belongs to the API — these are twenty rows of 1,533 — so the table
 * reports the click and renders what it is given. It never reorders `rows`,
 * which would sort the page and call it the list.
 */
describe('a sortable column header', () => {
  it('reports the column that was clicked, and leaves the rows alone', () => {
    const onChange = vi.fn();

    render(table({ sort: { by: 'scheduled', direction: 'desc', onChange } }));
    fireEvent.click(screen.getByRole('button', { name: /scheduled/i }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith('scheduled');
    const cells = screen.getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells).toEqual(['a', 'Dec 31, 2026', 'b', 'Dec 24, 2026']);
  });

  /** What a screen reader is told. The arrow is decoration and says nothing. */
  it('announces the direction on the cell, not on the arrow', () => {
    const { rerender } = render(
      table({ sort: { by: 'scheduled', direction: 'desc', onChange: vi.fn() } }),
    );

    expect(screen.getByRole('columnheader', { name: /scheduled/i })).toHaveAttribute(
      'aria-sort',
      'descending',
    );

    rerender(table({ sort: { by: 'scheduled', direction: 'asc', onChange: vi.fn() } }));

    expect(screen.getByRole('columnheader', { name: /scheduled/i })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  });

  it('says so when the list is ordered by some other column', () => {
    render(table({ sort: { by: 'property', direction: 'asc', onChange: vi.fn() } }));

    expect(screen.getByRole('columnheader', { name: /scheduled/i })).toHaveAttribute(
      'aria-sort',
      'none',
    );
  });

  /**
   * Every other table in the console passes no `sort`. A header that offers a
   * click nothing listens for is worse than a plain label.
   */
  it('is a plain label in a table that does not sort', () => {
    render(table());

    expect(screen.queryByRole('button', { name: /scheduled/i })).toBeNull();
    expect(screen.getByRole('columnheader', { name: /scheduled/i })).not.toHaveAttribute(
      'aria-sort',
    );
  });

  it('turns around and back again, one click at a time', () => {
    function Harness() {
      const [asc, setAsc] = useState(false);
      return (
        <>
          {table({
            sort: { by: 'scheduled', direction: asc ? 'asc' : 'desc', onChange: () => setAsc(!asc) },
          })}
        </>
      );
    }
    render(<Harness />);
    const header = () => screen.getByRole('columnheader', { name: /scheduled/i });

    expect(header()).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(screen.getByRole('button', { name: /scheduled/i }));
    expect(header()).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: /scheduled/i }));
    expect(header()).toHaveAttribute('aria-sort', 'descending');
  });
});

/**
 * A wide list beside a form ran under it, and at a 1024px window a wide list
 * pushed the whole Inventory page sideways (2026-12-14). The list's own box
 * scrolls instead -- and where it scrolls, the header must not be sticky: in a
 * scroll box a sticky header is pushed down by the app bar's height and lies
 * over the first row.
 */
describe('a list that scrolls sideways', () => {
  const box = () => screen.getByRole('table').closest('[data-slot="table-container"]')!.parentElement!;
  const head = () => screen.getByRole('table').querySelector('thead')!;

  it('shrinks with its column below lg, and keeps the sticky header, by default', () => {
    render(table());

    expect(box().className).toContain('max-lg:min-w-0');
    expect(box().className).toContain('overflow-clip');
    expect(head().className).toContain('lg:sticky');
  });

  it('scrolls in its own box at every width, with a header that stays put', () => {
    render(table({ scrollSideways: true }));

    expect(box().className).toContain('min-w-0 overflow-x-auto');
    expect(box().className).not.toContain('overflow-clip');
    expect(head().className).toContain('lg:static');
    expect(head().className).not.toContain('lg:sticky');
  });

  it('scrolls only up to xl, and pins its header from xl', () => {
    render(table({ scrollSideways: 'below-xl' }));

    expect(box().className).toContain('max-xl:overflow-x-auto');
    expect(box().className).toContain('xl:overflow-clip');
    expect(head().className).toContain('lg:static');
    expect(head().className).toContain('xl:sticky');
  });
});
