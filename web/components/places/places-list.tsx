'use client';

import { PLACE_KIND_LABELS, placeKindOf } from '@texasrenters/shared';
import { MapPinIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { DataTable, DataTableSkeleton, type Column } from '@/components/data-table';
import { ListToolbar } from '@/components/list-toolbar';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PLACES_TITLE } from '@/lib/admin-navigation';
import { usePermissions } from '@/lib/auth';
import { formatAddress } from '@/lib/format';
import { useProperties } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { AddPlaceDialog, EditPlaceDialog } from './place-dialogs';

type PlaceRow = NonNullable<ReturnType<typeof useProperties>['data']>['items'][number];

const COLUMNS: Array<Column<PlaceRow>> = [
  {
    key: 'name',
    header: 'Name',
    primary: true,
    cell: (row) => (
      <span>
        <span className="flex items-center gap-1.5">
          {row.name}
          {/* Who work is done for there, where somebody is (2026-12-17). */}
          {row.appClientId ? <Badge variant="outline">Client</Badge> : null}
        </span>
        {/* On a phone, where the Address column is not: two stores of a chain have one name. */}
        <span className="text-muted-foreground block text-xs font-normal md:hidden">{formatAddress(row)}</span>
      </span>
    ),
  },
  { key: 'kind', header: 'Type', cell: (row) => PLACE_KIND_LABELS[placeKindOf(row.placeKind)] },
  { key: 'address', header: 'Address', cell: (row) => formatAddress(row), hideBelow: 'md' },
  { key: 'inspections', header: 'Inspections', numeric: true, hideBelow: 'sm', cell: (row) => row._count?.inspections ?? 0 },
];

const TABS = [
  { value: '', label: 'All', heading: 'All addresses' },
  { value: 'STORE', label: 'Stores', heading: 'Stores' },
  { value: 'OFFICE', label: 'Offices', heading: 'Offices' },
  { value: 'OTHER', label: 'Others', heading: 'Other addresses' },
];

/**
 * "Stores, offices & others" (the office, 2026-12-30): every address that is
 * not a managed home. The ones made from the Schedule's "New address or client"
 * are the same rows, so they are here too, and one added here is found there,
 * can be booked at, and is on the map.
 */
export function PlacesList() {
  const [state, setState] = useUrlState({ page: 1, q: '', kind: '' });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<PlaceRow | null>(null);
  // The permission the Schedule's window asks for: an address is made for a job.
  const canManage = usePermissions().has('inspections:manage');
  const search = useDebouncedValue(state.q);
  const isSearchPending = state.q.trim() !== search.trim();

  const base = { directory: 'PLACES', search, active: true };
  const places = useProperties({ ...base, page: state.page, pageSize: 20, placeKind: state.kind || undefined });
  // One row each, for its `total`: this app's own database, as the homes' tabs are counted.
  const totals: Record<string, number | undefined> = {
    '': useProperties({ ...base, pageSize: 1 }).data?.total,
    STORE: useProperties({ ...base, pageSize: 1, placeKind: 'STORE' }).data?.total,
    OFFICE: useProperties({ ...base, pageSize: 1, placeKind: 'OFFICE' }).data?.total,
    OTHER: useProperties({ ...base, pageSize: 1, placeKind: 'OTHER' }).data?.total,
  };

  const busy = places.isLoading || isSearchPending || places.isPlaceholderData;
  const filtered = Boolean(state.q.trim() || state.kind);
  const total = places.data?.total ?? 0;
  // Not the URL state's own reset, which would leave this list for the homes.
  const clear = () => setState({ q: '', kind: '', page: 1 });
  const add = canManage ? (
    <Button onClick={() => setAdding(true)} type="button">
      <PlusIcon />
      Add address
    </Button>
  ) : null;

  return (
    <>
      <PageHeader
        actions={add}
        description="Addresses that are not managed homes: the stores, our office, and anywhere else work is done."
        title={PLACES_TITLE}
      />

      <Tabs onValueChange={(kind) => setState({ kind, page: 1 })} value={state.kind}>
        <TabsList>
          {TABS.map((tab) => (
            <TabsTrigger key={tab.value || 'all'} value={tab.value}>
              {tab.label}
              {totals[tab.value] === undefined ? null : (
                <span className="text-muted-foreground font-mono text-xs tabular-nums">{totals[tab.value]!.toLocaleString()}</span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <ListToolbar
        activeFilters={[]}
        heading={TABS.find((tab) => tab.value === state.kind)?.heading ?? 'All addresses'}
        onClear={clear}
        onSearch={(q) => setState({ q, page: 1 })}
        pending={isSearchPending}
        resultLabel={busy ? 'Searching addresses…' : `${total.toLocaleString()} ${total === 1 ? 'address' : 'addresses'}`}
        search={state.q}
        searchLabel="Search by name or address"
        searchPlaceholder="Search addresses…"
      />

      {busy ? (
        <DataTableSkeleton columns={COLUMNS} label="Loading addresses" rows={6} />
      ) : places.isError ? (
        <ErrorState error={places.error} retry={() => void places.refetch()} />
      ) : !places.data?.items.length ? (
        <EmptyState
          description={
            filtered
              ? 'Try a different name, street or city, or another tab.'
              : 'Add a store, our office or any other address. Type its name and pick it from the list.'
          }
          icon={MapPinIcon}
          title={filtered ? 'No matching addresses' : 'No other addresses yet'}
        >
          {filtered ? (
            <Button onClick={clear} type="button" variant="outline">
              Clear filters
            </Button>
          ) : (
            add
          )}
        </EmptyState>
      ) : (
        <>
          <DataTable
            actions={
              canManage
                ? (row) => (
                    <Button
                      aria-label={`Edit ${row.name}`}
                      className="text-muted-foreground"
                      onClick={() => setEditing(row)}
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                    >
                      <PencilIcon />
                    </Button>
                  )
                : undefined
            }
            columns={COLUMNS}
            label="Stores, offices and other addresses"
            rowHref={(row) => `/properties/${row.id}`}
            rowKey={(row) => row.id}
            rows={places.data.items}
          />
          <Pagination onPage={(page) => setState({ page })} page={state.page} total={places.data.total} totalPages={places.data.totalPages} />
        </>
      )}

      {adding ? <AddPlaceDialog onClose={() => setAdding(false)} /> : null}
      {editing ? <EditPlaceDialog onClose={() => setEditing(null)} place={editing} /> : null}
    </>
  );
}
