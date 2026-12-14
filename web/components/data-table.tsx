'use client';

import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * One column definition, used by the table, its skeleton and its mobile card
 * layout alike.
 *
 * The old app hand-wrote `<TableRow>` markup in each of the twelve list pages
 * and kept a *separate* `headers` array for the loading skeleton, so a column
 * added to one and not the other produced a skeleton that did not match the
 * table it was standing in for. Here there is one list and three renderers.
 */
export type Column<Row> = {
  /** Stable key, also the React key for the cell. */
  key: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /**
   * The cell that identifies the row. Rendered first on mobile, given the
   * stretched link when `rowHref` is set, and never hidden.
   */
  primary?: boolean;
  /** Right-aligned and tabular. For money, counts and durations. */
  numeric?: boolean;
  /** Hidden below this breakpoint. Keeps a wide table readable on a laptop. */
  hideBelow?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  /**
   * Makes the header a button that reorders the whole list by this column.
   *
   * Only meaningful with the table's `sort` prop, because the order is the
   * server's: a list is one page of many, and sorting the twenty rows in hand
   * would reorder the page rather than the list — the wrong answer, silently.
   */
  sortable?: boolean;
};

/**
 * Which column the list is ordered by, and which way.
 *
 * Owned by the page, which keeps it in the URL and sends it to the API, for
 * the same reason the selected set is: the table is a renderer, and a sort it
 * held privately would be lost on every navigation and invisible to the
 * request that actually decides the order.
 */
export interface SortState {
  by: string;
  direction: 'asc' | 'desc';
  /** The column's key. The page decides whether that flips or switches column. */
  onChange: (key: string) => void;
}

const HIDE_BELOW: Record<NonNullable<Column<unknown>['hideBelow']>, string> = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
  xl: 'hidden xl:table-cell',
};

/**
 * Alignment and responsive visibility, shared by the header and the body so a
 * numeric column cannot end up right-aligned in one and left in the other.
 */
function columnClass<Row>(column: Column<Row>) {
  return cn(
    column.numeric && 'text-right',
    column.hideBelow && HIDE_BELOW[column.hideBelow],
    column.className,
  );
}

/**
 * The body cell adds the figures treatment; the header deliberately does not.
 *
 * `font-mono` on numeric columns, not just `tabular-nums`: lining figures hold
 * the digits to one width, which stops a column of totals jittering as it
 * re-renders, but they do nothing for the *left* edge of a mixed value — an
 * inspection reference, a duration, a unit number — and scanning a list of forty
 * for the row that is wrong is exactly an exercise in reading down a column's
 * left edge. Geist Mono is metrically related to Geist, so a mono cell and a
 * sans cell in the same row keep the same baseline rhythm.
 *
 * A *header* is a label, not a figure. Applying this to both put "Fetched" and
 * "Updated" in monospace next to sans-serif neighbours in the same header row,
 * which reads as a rendering fault rather than as emphasis.
 */
function cellClass<Row>(column: Column<Row>) {
  return cn(columnClass(column), column.numeric && 'font-mono tabular-nums');
}

/**
 * A header that reorders the list, or a plain label.
 *
 * `aria-sort` goes on the cell and the arrow is `aria-hidden`: a screen reader
 * announces the column as ascending or descending from the cell itself, so the
 * icon would only repeat it — and "arrow down" is not what the reader needs to
 * hear. The unsorted columns carry a faint two-way chevron that firms up on
 * hover, which is the only thing saying the header can be clicked at all.
 */
function HeaderLabel<Row>({ column, sort }: { column: Column<Row>; sort?: SortState }) {
  if (!column.sortable || !sort) return <>{column.header}</>;
  const active = sort.by === column.key;
  const Arrow = !active ? ChevronsUpDownIcon : sort.direction === 'asc' ? ArrowUpIcon : ArrowDownIcon;
  return (
    <button
      className={cn(
        'group -mx-1 flex items-center gap-1 rounded px-1 py-0.5',
        'hover:text-foreground focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none',
        column.numeric && 'ml-auto',
        active && 'text-foreground',
      )}
      onClick={() => sort.onChange(column.key)}
      type="button"
    >
      {column.header}
      <Arrow
        aria-hidden
        className={cn('size-3 shrink-0', !active && 'opacity-40 group-hover:opacity-100')}
      />
    </button>
  );
}

/**
 * Row selection, supplied by the page rather than held here.
 *
 * The selected set has to outlive the table — a bulk bar above it reads the
 * count, and the confirmation dialog reads the rows themselves — so owning it
 * internally would mean lifting it out again on the first real use.
 */
export interface RowSelection {
  selected: ReadonlySet<string>;
  onToggle: (id: string, selected: boolean) => void;
  onToggleAll: (ids: string[], selected: boolean) => void;
  /** Announced on the header checkbox, e.g. "inspections". */
  noun: string;
  /**
   * Names one row for its checkbox. Without it every box announces the same
   * thing, and a screen reader user selecting from a list of forty has no way
   * to tell which one they just ticked.
   */
  rowLabel: (id: string) => string;
}

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  rowHref,
  rowOpen,
  rowClassName,
  label,
  actions,
  selection,
  sort,
  className,
  scrollSideways = false,
}: {
  columns: Array<Column<Row>>;
  rows: Row[];
  rowKey: (row: Row) => string;
  selection?: RowSelection;
  /** Reorders the list. Without it a `sortable` column renders a plain label. */
  sort?: SortState;
  /**
   * Makes the whole row navigable.
   *
   * Implemented as a stretched link on the primary cell rather than an onClick
   * on the `<tr>`: a click handler on a row is invisible to the keyboard and
   * unannounced by a screen reader, which is why the old app had to add an
   * "Open" icon button to every row as the only real control. Any interactive
   * element inside a row must carry `relative z-10` to sit above the overlay —
   * `RowActions` does this for you.
   */
  rowHref?: (row: Row) => string | undefined;
  /**
   * Opens a row with no `rowHref` in place -- a dialog -- through the same
   * stretched control on the primary cell, as a button. A work order the
   * maintenance app handed over opens as a work order, not on the inspection
   * page (the office, 2026-11-21).
   */
  rowOpen?: (row: Row) => (() => void) | undefined;
  /**
   * A row that has to stand out from the rest: an emergency work order, drawn
   * red. Say it in a cell too -- colour alone tells a screen reader nothing.
   */
  rowClassName?: (row: Row) => string | undefined;
  label?: string;
  /** Trailing per-row controls, rendered in a final unlabelled column. */
  actions?: (row: Row) => ReactNode;
  className?: string;
  /**
   * Scrolls sideways inside its own box (2026-12-14). `true`: at every width,
   * for a list that sits beside a form -- wider than its column, it ran under
   * the form, its last buttons out of reach. `'below-xl'`: up to 1279px, for a
   * long list whose columns outgrow a 1024px window; its header still pins
   * from `xl`. A scroll box keeps a sticky header from pinning (see `Table`),
   * so the header does not stick where the box scrolls.
   */
  scrollSideways?: boolean | 'below-xl';
}) {
  const pageIds = selection ? rows.map(rowKey) : [];
  const selectedOnPage = pageIds.filter((id) => selection?.selected.has(id)).length;
  const allSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;

  return (
    <div
      className={cn(
        'bg-card rounded-xl border',
        // `max-lg:min-w-0`: below `lg` the table scrolls inside `Table`'s own
        // box, but this one, in a grid or flex parent, kept its automatic
        // minimum width -- the table's -- so a wide table pushed its whole
        // page sideways instead, cards and filters with it (Inventory at
        // 768-1000px, 2026-12-14).
        scrollSideways === true
          ? 'min-w-0 overflow-x-auto'
          : scrollSideways === 'below-xl'
            ? 'max-xl:min-w-0 max-xl:overflow-x-auto xl:overflow-clip'
            : 'overflow-clip max-lg:min-w-0',
        className,
      )}
    >
      <Table aria-label={label}>
        <TableHeader className={scrollSideways === true ? 'lg:static' : scrollSideways === 'below-xl' ? 'lg:static xl:sticky' : undefined}>
          <TableRow className="hover:bg-transparent">
            {selection ? (
              <TableHead className="w-0 pr-0">
                <Checkbox
                  aria-label={`Select all ${selection.noun} on this page`}
                  // Radix carries the third state as a value, so a partial
                  // selection stays visible rather than reading as "none".
                  checked={allSelected ? true : selectedOnPage > 0 ? 'indeterminate' : false}
                  onCheckedChange={(checked) => selection.onToggleAll(pageIds, checked === true)}
                />
              </TableHead>
            ) : null}
            {columns.map((column) => (
              <TableHead
                key={column.key}
                scope="col"
                className={columnClass(column)}
                aria-sort={
                  sort && column.sortable
                    ? sort.by === column.key
                      ? sort.direction === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : 'none'
                    : undefined
                }
              >
                <HeaderLabel column={column} sort={sort} />
              </TableHead>
            ))}
            {actions ? (
              <TableHead scope="col" className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            ) : rowHref || rowOpen ? (
              <TableHead aria-hidden className="w-0" />
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const href = rowHref?.(row);
            const open = href ? undefined : rowOpen?.(row);
            const id = rowKey(row);
            const checked = Boolean(selection?.selected.has(id));
            return (
              <TableRow
                key={id}
                // The selected tint comes from TableRow's `data-[state=selected]`
                // rather than a second class here, so selection looks identical
                // in every table in the console.
                className={cn('group/row relative', (href || open) && 'focus-within:bg-accent', rowClassName?.(row))}
                data-state={checked ? 'selected' : undefined}
              >
                {selection ? (
                  // `relative z-10` for the same reason as the actions cell: the
                  // primary cell's stretched link covers the whole row, and a
                  // checkbox underneath it would navigate instead of tick.
                  <TableCell className="relative z-10 w-0 pr-0">
                    <Checkbox
                      aria-label={`Select ${selection.rowLabel(id)}`}
                      checked={checked}
                      onCheckedChange={(next) => selection.onToggle(id, next === true)}
                    />
                  </TableCell>
                ) : null}
                {columns.map((column) => (
                  <TableCell key={column.key} className={cellClass(column)}>
                    {href && column.primary ? (
                      <Link
                        href={href}
                        className="after:absolute after:inset-0 after:content-[''] font-medium outline-none hover:underline"
                      >
                        {column.cell(row)}
                      </Link>
                    ) : open && column.primary ? (
                      <button
                        type="button"
                        onClick={open}
                        className="after:absolute after:inset-0 after:content-[''] cursor-pointer text-left font-medium outline-none hover:underline"
                      >
                        {column.cell(row)}
                      </button>
                    ) : (
                      column.cell(row)
                    )}
                  </TableCell>
                ))}
                {actions ? (
                  <TableCell className="w-0">
                    <div className="relative z-10 flex items-center justify-end gap-1">
                      {actions(row)}
                    </div>
                  </TableCell>
                ) : href || open ? (
                  // Says the row opens, only on the row being pointed at
                  // (console-development). The row's real link is the stretched
                  // one on the primary cell, so this is decoration to a screen
                  // reader and stays hidden from it.
                  <TableCell aria-hidden className="w-0 pr-4 text-right">
                    <span className="text-muted-foreground text-xs whitespace-nowrap opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100">
                      Open →
                    </span>
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * The loading state, built from the same columns as the table it replaces.
 *
 * No brand animation and no 350ms hand-off. The old app showed a spinning
 * star, then swapped to a skeleton if the request was still running — two
 * different loading treatments for one wait, and a visible flip in the middle
 * of it.
 */
export function DataTableSkeleton<Row>({
  columns,
  rows = 6,
  label = 'Loading records',
  hasActions,
  className,
}: {
  columns: Array<Column<Row>>;
  rows?: number;
  label?: string;
  hasActions?: boolean;
  /** `rounded-none border-0` inside a Panel, as for DataTable itself. */
  className?: string;
}) {
  return (
    <div className={cn('bg-card overflow-clip rounded-xl border', className)} aria-busy="true" aria-live="polite">
      <Table aria-label={label}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column) => (
              <TableHead key={column.key} scope="col" className={columnClass(column)}>
                {column.header}
              </TableHead>
            ))}
            {hasActions ? (
              <TableHead className="w-0">
                <span className="sr-only">Actions</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }, (_, rowIndex) => (
            <TableRow key={rowIndex} className="hover:bg-transparent">
              {columns.map((column, columnIndex) => (
                <TableCell key={column.key} className={cellClass(column)}>
                  <Skeleton
                    className={cn('h-4', column.numeric && 'ml-auto')}
                    // Varied widths so the block reads as text rather than a
                    // progress bar, and deterministic so it does not reflow.
                    style={{ width: `${[70, 45, 60, 38, 52][(rowIndex + columnIndex) % 5]}%` }}
                  />
                </TableCell>
              ))}
              {hasActions ? (
                <TableCell className="w-0">
                  <Skeleton className="ml-auto h-7 w-7 rounded-md" />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
