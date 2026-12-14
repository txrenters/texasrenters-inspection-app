'use client';

import { formatMoney, stockSummary, type StockCategoryRow, type StockItemRow } from '@texasrenters/shared';
import { BoxesIcon, PencilIcon, PrinterIcon, TagsIcon } from 'lucide-react';
import { useState } from 'react';

import { DataTable, DataTableSkeleton, type Column } from '@/components/data-table';
import { CountsTab } from '@/components/inventory/counts-tab';
import { ReorderTab } from '@/components/inventory/reorder-tab';
import { CategoryDialog, ItemDialog } from '@/components/inventory/inventory-dialogs';
import { StockImportDialog } from '@/components/inventory/stock-import';
import { ItemCodesTab } from '@/components/inventory/item-codes-tab';
import { PlacesTab } from '@/components/inventory/places-tab';
import { PrintLabels } from '@/components/inventory/print-labels';
import { DeleteItemDialog, RemoveStockDialog } from '@/components/inventory/remove-and-delete';
import { InUseBadge, StockStatusBadge } from '@/components/inventory/stock-status';
import { VendorsTab } from '@/components/inventory/vendors-tab';
import { WithdrawalsTab } from '@/components/inventory/withdrawals-tab';
import { PageHeader } from '@/components/page-header';
import { Stat, StatGroup } from '@/components/stat-card';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePermissions } from '@/lib/auth';
import { EMPTY, formatCount } from '@/lib/format';
import { useInventoryEdits, useStock } from '@/lib/inventory-queries';
import { useUrlState } from '@/lib/url-state';

/**
 * Inventory (2026-11-19, phase 1 of the inventory and purchasing plan): what
 * the office stocks and what is on hand, the places it is kept, and the
 * vendors. On hand is added up from the item's movements and is never typed
 * here; an item's page enters its opening balance. An item's code is given by
 * the console from its category (2026-11-19), so nobody types one. The
 * Withdrawals tab records what leaves, comes back and moves (phase 5), and
 * the Counts tab the monthly, quarterly and yearly counts (phase 6). Reorder
 * and usage adds the ledger up and writes nothing (phase 7).
 *
 * The item list is one read of every item -- tens to a few hundred -- so the
 * filters and the search work on the rows in hand and ask for nothing more.
 */

const ALL = 'all';
type Editing<Row> = { row?: Row } | null;
/** The tabs, by their key in the address. Any other key, as /inventory?tab=item-codes, opens Stock. */
const TABS = ['stock', 'codes', 'withdrawals', 'counts', 'reorder', 'categories', 'places', 'vendors'] as const;

export default function InventoryPage() {
  const permissions = usePermissions();
  const canManage = permissions.has('inventory:manage');
  const canWithdraw = permissions.has('inventory:withdraw');
  const canCount = permissions.has('inventory:count');
  const canRequest = permissions.has('purchasing:request');
  const [state, setState] = useUrlState({ tab: 'stock', company: ALL, show: 'in-use', q: '', period: '30d', technician: '' });
  const tab: string = (TABS as readonly string[]).includes(state.tab) ? state.tab : 'stock';
  const [item, setItem] = useState(false);
  // The stock from a spreadsheet (2026-11-23): opening balances, as by hand, so "Manage inventory".
  const [importing, setImporting] = useState(false);
  const [category, setCategory] = useState<Editing<StockCategoryRow>>(null);
  const stock = useStock();
  const edits = useInventoryEdits();
  // Who keeps each list is Purchasing Setup's (2026-11-21), answered by the server; before it answers, the stock keeper as before.
  const keeps = stock.data?.keeps ?? { items: canManage, categories: canManage, places: canManage, vendors: canManage };

  const add =
    tab === 'categories' ? (
      <Button onClick={() => setCategory({})}>New category</Button>
    ) : tab === 'stock' ? (
      <Button onClick={() => setItem(true)}>New item</Button>
    ) : // Every other tab has its own form beside its list.
    undefined;

  // Opened by its address with no inventory permission (production, 2026-11-24): said plainly, as Purchasing says it,
  // rather than eight tabs over a refusal.
  if (!permissions.has('inventory:read'))
    return (
      <>
        <PageHeader description="What the office stocks, where it is, and who it is bought from." title="Inventory" />
        <EmptyState description="Ask an administrator for “View inventory” on the Roles page if you need it." icon={BoxesIcon} title="You do not have access to inventory" />
      </>
    );

  return (
    <>
      <PageHeader
        actions={
          <>
            {tab === 'stock' && canManage && stock.data ? (
              <Button onClick={() => setImporting(true)} variant="outline">
                Import stock
              </Button>
            ) : null}
            {(tab === 'categories' ? keeps.categories : keeps.items) ? add : null}
          </>
        }
        description="What the office stocks, where it is, and who it is bought from."
        info={
          <>
            <p>On hand is added up from each item&apos;s movements. It cannot be typed over.</p>
            <p>
              To bring in what is on the shelf today, open an item and enter its opening balance, or bring in the whole list from a spreadsheet with Import stock. A wrong entry is reversed, never
              edited.
            </p>
          </>
        }
        infoLabel="About inventory"
        title="Inventory"
      />

      {/* Another tab is everybody's slips again: the technician is the Reorder tab's link, not a setting. */}
      <Tabs onValueChange={(next) => setState({ tab: next, technician: '' })} value={tab}>
        <TabsList>
          <TabsTrigger value="stock">Stock</TabsTrigger>
          <TabsTrigger value="codes">Item codes</TabsTrigger>
          <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
          <TabsTrigger value="counts">Counts</TabsTrigger>
          <TabsTrigger value="reorder">Reorder and usage</TabsTrigger>
          <TabsTrigger value="categories">Categories</TabsTrigger>
          <TabsTrigger value="places">Places</TabsTrigger>
          <TabsTrigger value="vendors">Vendors</TabsTrigger>
        </TabsList>

        <TabsContent value="stock">
          {stock.isLoading ? (
            <DataTableSkeleton columns={STOCK_COLUMNS} label="Loading stock" rows={8} />
          ) : stock.isError || !stock.data ? (
            <ErrorState error={stock.error} retry={() => void stock.refetch()} />
          ) : (
            <StockTab
              canDelete={keeps.items && canManage}
              canManage={keeps.items}
              canRemove={canManage}
              items={stock.data.items}
              onAdd={() => setItem(true)}
              companies={stock.data.companies}
              setState={setState}
              state={state}
            />
          )}
        </TabsContent>
        <TabsContent value="codes">
          {stock.isError ? (
            <ErrorState error={stock.error} retry={() => void stock.refetch()} />
          ) : !stock.data ? (
            <DataTableSkeleton columns={STOCK_COLUMNS} label="Loading item codes" rows={6} />
          ) : (
            <ItemCodesTab
              canDelete={keeps.items && canManage}
              canManage={keeps.items}
              categories={stock.data.categories}
              companies={stock.data.companies}
              items={stock.data.items}
              lineTypes={stock.data.lineTypes}
              units={stock.data.units}
            />
          )}
        </TabsContent>
        <TabsContent value="withdrawals">
          {/* Keep at least is saved with "Manage inventory" on top of keeping the places. */}
          <WithdrawalsTab canKeep={keeps.places && canManage} canWithdraw={canWithdraw} technicianId={state.technician} />
        </TabsContent>
        <TabsContent value="counts">
          <CountsTab canCount={canCount} />
        </TabsContent>
        <TabsContent value="reorder">
          <ReorderTab canRequest={canRequest} onPeriod={(period) => setState({ period })} period={state.period} />
        </TabsContent>
        <TabsContent value="categories">
          {stock.isError ? (
            <ErrorState error={stock.error} retry={() => void stock.refetch()} />
          ) : !stock.data ? (
            <DataTableSkeleton columns={CATEGORY_COLUMNS} label="Loading categories" rows={3} />
          ) : !stock.data.categories.length ? (
            <EmptyState
              description={keeps.categories ? 'Add a category for each kind of stock, with the prefix its codes start with. Items are then numbered by the console.' : 'No category has been added yet.'}
              icon={TagsIcon}
              title="No categories yet"
            />
          ) : (
            <DataTable
              actions={keeps.categories ? (row) => <EditButton label={`Edit ${row.name}`} onClick={() => setCategory({ row })} /> : undefined}
              columns={CATEGORY_COLUMNS}
              label="Categories and their codes"
              rowKey={(row) => row.id}
              rows={stock.data.categories}
            />
          )}
        </TabsContent>
        <TabsContent value="places">
          <PlacesTab canKeep={canManage} canManage={keeps.places} enabled={tab === 'places'} />
        </TabsContent>
        <TabsContent value="vendors">
          <VendorsTab canManage={keeps.vendors} enabled={tab === 'vendors'} />
        </TabsContent>
      </Tabs>
      {importing && stock.data ? <StockImportDialog onClose={() => setImporting(false)} stock={stock.data} /> : null}

      {item && stock.data ? (
        <ItemDialog
          categories={stock.data.categories}
          companies={stock.data.companies}
          units={stock.data.units}
          error={edits.createItem.error}
          onClose={() => {
            setItem(false);
            edits.createItem.reset();
          }}
          onSave={(input) => edits.createItem.mutateAsync(input)}
          pending={edits.createItem.isPending}
          vendors={stock.data.vendors}
        />
      ) : null}
      {category ? (
        <CategoryDialog
          category={category.row}
          error={(category.row ? edits.updateCategory : edits.createCategory).error}
          onClose={() => {
            setCategory(null);
            edits.updateCategory.reset();
            edits.createCategory.reset();
          }}
          onSave={(input) => (category.row ? edits.updateCategory.mutateAsync({ categoryId: category.row.id, input }) : edits.createCategory.mutateAsync(input))}
          pending={edits.updateCategory.isPending || edits.createCategory.isPending}
        />
      ) : null}
    </>
  );
}

// ── Stock ─────────────────────────────────────────────────────────────────

const STOCK_COLUMNS: Array<Column<StockItemRow>> = [
  { key: 'code', header: 'Code', cell: (row) => row.code, className: 'whitespace-nowrap' },
  {
    key: 'item',
    header: 'Item',
    primary: true,
    cell: (row) => (
      <span className="grid gap-0.5">
        <span className="font-medium">{row.name}</span>
        <span className="text-muted-foreground text-xs">{row.category ? `${row.category.name} · ${row.unit}` : row.unit}</span>
      </span>
    ),
  },
  // `xl`, not `lg`: at a 1024px window the company's name pushed the page sideways (2026-12-14).
  { key: 'company', header: 'Company', hideBelow: 'xl', cell: (row) => row.company?.name ?? EMPTY },
  { key: 'stockrooms', header: 'Storeroom', numeric: true, hideBelow: 'md', cell: (row) => formatCount(row.inStockrooms) },
  { key: 'vans', header: 'In trucks', numeric: true, hideBelow: 'md', cell: (row) => formatCount(row.inVans) },
  { key: 'onHand', header: 'On hand', numeric: true, cell: (row) => <span className="font-semibold">{formatCount(row.onHand)}</span> },
  { key: 'reorder', header: 'Reorder at', numeric: true, hideBelow: 'sm', cell: (row) => (row.reorderLevel ? formatCount(row.reorderLevel) : EMPTY) },
  { key: 'value', header: 'Value', numeric: true, hideBelow: 'xl', cell: (row) => formatMoney(row.valueCents) },
  { key: 'status', header: 'Stock', cell: (row) => <StockStatusBadge item={row} /> },
];

const SHOWN: { value: string; label: string; keeps: (row: StockItemRow) => boolean }[] = [
  { value: 'in-use', label: 'Items in use', keeps: (row) => row.active },
  { value: 'low', label: 'Low or out', keeps: (row) => row.active && row.status !== 'ENOUGH' },
  { value: 'off', label: 'Switched off', keeps: (row) => !row.active },
];

function StockTab({
  items,
  companies,
  state,
  setState,
  canManage,
  canRemove,
  canDelete,
  onAdd,
}: {
  items: StockItemRow[];
  companies: readonly { tenantId: string; name: string }[];
  state: { company: string; show: string; q: string };
  setState: (next: Partial<{ company: string; show: string; q: string }>) => void;
  canManage: boolean;
  /** "Manage inventory": stock comes off the books from here as on the item's page (2026-11-24). */
  canRemove: boolean;
  /** Delete, as on Item codes (2026-12-14): who keeps the item codes and manages stock. */
  canDelete: boolean;
  onAdd: () => void;
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<StockItemRow | null>(null);
  /**
   * Labels are printed from here (2026-12-14): the stock is what gets a label
   * and what the technician scans, and the office looked for printing on this
   * tab. The ids ticked when the label page opens; null while it is closed.
   */
  const [printing, setPrinting] = useState<readonly string[] | null>(null);
  if (printing) return <PrintLabels backLabel="Back to stock" items={items} onBack={() => setPrinting(null)} ticked={printing} />;
  if (!items.length)
    return (
      <EmptyState
        description={canManage ? 'Add the first item the office stocks, then enter what is on hand as its opening balance.' : 'Nothing has been added to the inventory yet.'}
        icon={BoxesIcon}
        title="No items yet"
      >
        {canManage ? <Button onClick={onAdd}>New item</Button> : null}
      </EmptyState>
    );

  const summary = stockSummary(items);
  const shown = SHOWN.find((option) => option.value === state.show) ?? SHOWN[0]!;
  const words = state.q.trim().toLowerCase();
  const rows = items.filter(
    (row) =>
      shown.keeps(row) &&
      (state.company === ALL || row.company?.tenantId === state.company) &&
      (!words || `${row.code} ${row.name} ${row.category?.name ?? ''}`.toLowerCase().includes(words)),
  );

  return (
    <div className="grid gap-4">
      <StatGroup columns="grid-cols-1 sm:grid-cols-3">
        <Stat label="Items" value={formatCount(summary.items)} />
        <Stat label="Low or out" tone={summary.lowOrOut ? 'warning' : 'default'} value={formatCount(summary.lowOrOut)} />
        <Stat detail="What is on hand, at what it cost" label="Stock value" value={formatMoney(summary.valueCents)} />
      </StatGroup>

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="stock-show">Show</Label>
          <Select onValueChange={(show) => setState({ show })} value={shown.value}>
            <SelectTrigger className="w-44" id="stock-show">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SHOWN.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {companies.length ? (
          <div className="grid gap-1.5">
            <Label htmlFor="stock-company">Company</Label>
            <Select onValueChange={(company) => setState({ company })} value={state.company}>
              <SelectTrigger className="w-52" id="stock-company">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All companies</SelectItem>
                {companies.map((company) => (
                  <SelectItem key={company.tenantId} value={company.tenantId}>
                    {company.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <div className="ml-auto grid w-full gap-1.5 sm:w-64">
          <Label htmlFor="stock-search">Search items</Label>
          <Input id="stock-search" onChange={(event) => setState({ q: event.target.value })} placeholder="Code, name or category" type="search" value={state.q} />
        </div>
        <Button disabled={!items.some((item) => item.active)} onClick={() => setPrinting([])} type="button" variant="outline">
          <PrinterIcon aria-hidden="true" />
          Print labels
        </Button>
      </div>

      {rows.length ? (
        <DataTable
          // Remove stock and Delete outgrow a 1024px window: the list scrolls in its own box until xl.
          scrollSideways="below-xl"
          actions={(row) => (
            <>
              {/* Anybody who sees the stock may print its label: a label changes nothing. */}
              {row.active ? (
                <Button aria-label={`Print a label for ${row.code}`} onClick={() => setPrinting([row.id])} size="icon-sm" title="Print a label" variant="ghost">
                  <PrinterIcon />
                </Button>
              ) : null}
              {canRemove && row.onHand > 0 ? (
                <Button aria-label={`Remove stock of ${row.code}`} onClick={() => setRemoving(row.id)} size="sm" variant="outline">
                  Remove stock
                </Button>
              ) : null}
              {canDelete ? (
                <Button aria-label={`Delete ${row.code}`} className="border-destructive text-destructive hover:text-destructive" onClick={() => setDeleting(row)} size="sm" variant="outline">
                  Delete
                </Button>
              ) : null}
            </>
          )}
          columns={STOCK_COLUMNS}
          label="Stock on hand"
          rowHref={(row) => `/inventory/items/${row.id}`}
          rowKey={(row) => row.id}
          rows={rows}
        />
      ) : (
        <EmptyState description="No item matches what is chosen above." icon={BoxesIcon} title="Nothing to show" />
      )}
      <p className="text-muted-foreground text-xs">
        On hand is added up from the movements and cannot be typed here. Open an item to enter its opening balance or reverse a movement. Remove stock takes it off the books with a reason. The printer
        prints the item&apos;s label, the one a technician scans.
      </p>
      {removing ? <RemoveStockDialog itemId={removing} onClose={() => setRemoving(null)} /> : null}
      {deleting ? <DeleteItemDialog item={deleting} onClose={() => setDeleting(null)} /> : null}
    </div>
  );
}

// ── Categories ────────────────────────────────────────────────────────────

const CATEGORY_COLUMNS: Array<Column<StockCategoryRow>> = [
  { key: 'name', header: 'Category', primary: true, cell: (row) => <span className="font-medium">{row.name}</span> },
  { key: 'prefix', header: 'Prefix', cell: (row) => row.prefix },
  { key: 'next', header: 'Next code', cell: (row) => row.nextCode },
  { key: 'items', header: 'Items', numeric: true, cell: (row) => formatCount(row.itemCount) },
  { key: 'status', header: 'Status', cell: (row) => <InUseBadge active={row.active} /> },
];

function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button aria-label={label} onClick={onClick} size="icon-sm" variant="ghost">
      <PencilIcon />
    </Button>
  );
}
