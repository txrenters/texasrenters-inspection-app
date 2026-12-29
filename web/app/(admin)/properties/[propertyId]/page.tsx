'use client';

import { isClientProperty, isDemoProperty, leaseExpiryLabel, leaseExpiryStatus, PLACE_KIND_LABELS, placeKindOf } from '@texasrenters/shared';
import { Building2Icon, PencilIcon, Trash2Icon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { useConsoleShell } from '@/components/console-shell-context';
import { DataTable, type Column } from '@/components/data-table';
import {
  DemoPropertyDeleteDialog,
  type DeletableDemoProperty,
} from '@/components/demo-property-delete-dialog';
import { FloorPlanManager } from '@/components/floor-plan-manager';
import { PropertyJobberClient } from '@/components/jobs/property-jobber-client';
import { PageHeader } from '@/components/page-header';
import { EditPlaceDialog } from '@/components/places/place-dialogs';
import { Panel, SECTION_LABEL } from '@/components/panel';
import { PropertyClientCard } from '@/components/property-client-card';
import { PropertyDetailsPanel } from '@/components/property-details-panel';
import { PropertyGeofenceCard } from '@/components/property-geofence-card';
import { BillingCard } from '@/components/invoices/billing-card';
import { InvoicesCard } from '@/components/invoices/invoice-parts';
import { PropertyLocationCard } from '@/components/property-location-card';
import { PropertyServiceCard } from '@/components/property-service-card';
import { useNewJob } from '@/components/jobs/new-job-context';
import { PropertyCreateMenu, PropertyRecordAside, PropertyWork } from '@/components/record/property-record';
import { FactTable, RecordLayout } from '@/components/record/record-kit';
import { ErrorState, PageSkeleton } from '@/components/states';
import { StatusBadge } from '@/components/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePermissions } from '@/lib/auth';
import {
  EMPTY,
  formatAddress,
  formatCount,
  formatDate,
  formatDateTime,
  formatRelative,
  formatScheduledDate,
} from '@/lib/format';
import { useProperty } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';

/**
 * A lease the sync has stopped confirming.
 *
 * Leases are exempt from absence-based deactivation, because the published
 * report is a view rather than a full inventory — one dropping out of a run does
 * not mean the tenancy ended. So an absent lease stays active and looks exactly
 * like a confirmed one, and `lastSeenAt` is the only thing that says otherwise.
 *
 * A day and a half, so the daily reconciliation has to miss a lease twice before
 * it is called out. One skipped run is noise; two is worth a look.
 */
const LEASE_STALE_AFTER_MS = 36 * 60 * 60 * 1000;

function isStaleLease(lastSeenAt?: string | null) {
  if (!lastSeenAt) return false;
  const seen = new Date(lastSeenAt).getTime();
  return Number.isFinite(seen) && Date.now() - seen > LEASE_STALE_AFTER_MS;
}

/**
 * A lease's term end, with how near it is. `endDate` answers "when does this
 * lease end" for renewal planning; a scheduled move-out is a separate column
 * because it answers a different question and the two can disagree.
 */
function LeaseEnd({ endDate }: { endDate?: string | null }) {
  if (!endDate) return <>{EMPTY}</>;
  const status = leaseExpiryStatus(endDate);
  return (
    <span className="grid gap-0.5">
      {formatScheduledDate(endDate)}
      <span
        className={cn(
          'text-xs',
          status === 'EXPIRED'
            ? 'text-destructive'
            : status === 'EXPIRING_SOON'
              ? 'text-warning'
              : 'text-muted-foreground',
        )}
      >
        {leaseExpiryLabel(endDate)}
      </span>
    </span>
  );
}

type PropertyDetail = NonNullable<ReturnType<typeof useProperty>['data']>;
type UnitRow = NonNullable<PropertyDetail['units']>[number];
type LeaseRow = NonNullable<PropertyDetail['leases']>[number];

const UNIT_COLUMNS: Array<Column<UnitRow>> = [
  { key: 'name', header: 'Unit', primary: true, cell: (unit) => unit.name },
  { key: 'bedrooms', header: 'Bedrooms', numeric: true, cell: (unit) => unit.bedrooms ?? EMPTY },
  {
    key: 'bathrooms',
    header: 'Bathrooms',
    numeric: true,
    cell: (unit) => unit.bathrooms ?? EMPTY,
  },
  {
    key: 'leaseStatus',
    header: 'Lease status',
    hideBelow: 'md',
    cell: (unit) => unit.leaseStatus ?? 'No relevant lease',
  },
  { key: 'leaseEnd', header: 'Lease ends', cell: (unit) => <LeaseEnd endDate={unit.leaseEndDate} /> },
  {
    key: 'moveOut',
    header: 'Scheduled move-out',
    hideBelow: 'lg',
    cell: (unit) => formatScheduledDate(unit.scheduledMoveOutDate),
  },
  {
    key: 'status',
    header: 'Status',
    cell: (unit) => <StatusBadge value={unit.isActive ? 'ACTIVE' : 'INACTIVE'} />,
  },
];

const LEASE_COLUMNS: Array<Column<LeaseRow>> = [
  {
    key: 'lease',
    header: 'Lease',
    primary: true,
    cell: (lease) => (
      <span className="grid gap-0.5">
        {lease.leaseName ?? lease.externalId}
        {/* Only when it has actually gone stale. A lease confirmed by the last
            run needs no annotation, and marking every row with a date would bury
            the two that matter. */}
        {isStaleLease(lease.lastSeenAt) ? (
          <span className="text-warning text-xs">
            Not in the last sync · seen {formatDate(lease.lastSeenAt)}
          </span>
        ) : null}
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    cell: (lease) => lease.sourceStatus ?? EMPTY,
  },
  { key: 'start', header: 'Term start', hideBelow: 'md', cell: (lease) => formatScheduledDate(lease.startDate) },
  { key: 'end', header: 'Term ends', cell: (lease) => <LeaseEnd endDate={lease.endDate} /> },
  {
    key: 'moveOut',
    header: 'Scheduled move-out',
    hideBelow: 'lg',
    cell: (lease) => formatScheduledDate(lease.scheduledMoveOutDate),
  },
];

export default function PropertyDetailPage() {
  const permissions = usePermissions();
  const openNewJob = useNewJob();
  const id = useParams<{ propertyId: string }>().propertyId;
  const property = useProperty(id);
  const [pendingDelete, setPendingDelete] = useState<DeletableDemoProperty | null>(null);
  const [editing, setEditing] = useState(false);
  const [state, setState] = useUrlState({ tab: 'details' });
  /** Jobber's record layout, in the Jobber-style shell only. */
  const jobber = useConsoleShell() === 'jobber';

  // isError first: a failed fetch has no data either, and checking `!data`
  // ahead of it would show a skeleton forever instead of the error.
  if (property.isError)
    return <ErrorState error={property.error} retry={() => void property.refetch()} />;
  if (!property.data) return <PageSkeleton cards={3} />;
  const item = property.data;

  const badges = [
    jobber && item.isActive ? <StatusBadge key="active" value="ACTIVE" /> : null,
    isDemoProperty(item) ? (
      <Badge key="demo" variant="warning">
        Demo
      </Badge>
    ) : null,
    // An address made in this app (2026-12-17), and what it is: not a home from Propertyware.
    isClientProperty(item) ? (
      <Badge key="place" variant="secondary">
        {PLACE_KIND_LABELS[placeKindOf(item.placeKind)]}
      </Badge>
    ) : null,
    isClientProperty(item) && item.appClientId ? (
      <Badge key="client" variant="outline">
        Client
      </Badge>
    ) : null,
    // The office's switches (2026-10-08), beside the Create inspection button,
    // so nobody books a visit here without seeing that nothing more should be.
    item.serviceStatus?.managementEnded ? (
      <Badge key="service" variant="destructive">
        Management ended
      </Badge>
    ) : item.serviceStatus?.tbpOptedOut ? (
      <Badge key="service" variant="warning">
        No benefit package
      </Badge>
    ) : null,
    // Beside the name, not in place of the Create inspection button: the
    // button used to fall back to this badge for anyone without
    // inspections:manage, so an ACTIVE property read "Inactive" to them
    // (console-development).
    !item.isActive ? <StatusBadge key="inactive" value="INACTIVE" /> : null,
  ].filter(Boolean);

  const areaSource =
    item.totalArea?.source === 'PROPERTYWARE_BUILDING'
      ? 'From Propertyware'
      : item.totalArea?.source === 'MANUAL'
        ? 'Entered manually'
        : item.totalArea?.derived
          ? 'Derived from units'
          : 'No reliable value';

  return (
    <>
      <PageHeader
        actions={
          <>
            {/* Only for a demo property, and only for somebody who can manage
                properties. A synced property has no delete endpoint at all, so
                there is nothing to show beside one. */}
            {isDemoProperty(item) && permissions.has('properties:manage') ? (
              <Button
                onClick={() =>
                  setPendingDelete({
                    id: item.id,
                    name: item.name,
                    inspectionCount: item._count?.inspections ?? 0,
                  })
                }
                variant="outline"
              >
                <Trash2Icon />
                Delete demo property
              </Button>
            ) : null}
            {isClientProperty(item) && permissions.has('inspections:manage') ? (
              <Button onClick={() => setEditing(true)} type="button" variant="outline">
                <PencilIcon />
                Edit
              </Button>
            ) : null}
            {item.isActive && permissions.has('inspections:manage') ? (
              // Jobber's "+ Create" on a client, by inspection type, in the
              // Jobber-style shell; the one button in the classic console.
              jobber ? (
                <PropertyCreateMenu propertyId={item.id} />
              ) : (
                <Button onClick={() => openNewJob({ propertyId: item.id, from: 'from the property' })} type="button">
                  New job
                </Button>
              )
            ) : null}
          </>
        }
        /* Carried over from the list, because this is the screen the Create
           inspection button is on — the last place somebody should discover
           they have been looking at a demo property is after booking a visit. */
        badges={badges.length ? badges : null}
        description={formatAddress(item)}
        record={{ icon: Building2Icon, tone: 'text-chart-1', label: isClientProperty(item) ? 'Address' : 'Property' }}
        title={item.name}
      />
      {editing ? <EditPlaceDialog onClose={() => setEditing(false)} place={item} /> : null}

      <RecordContent
        aside={
          <PropertyRecordAside
            inspections={item._count?.inspections}
            lastSyncedAt={item.lastSyncedAt}
            leases={item.leases?.length ?? 0}
            units={item._count?.units ?? item.units?.length}
          />
        }
        billing={
          <div className="grid gap-4">
            <InvoicesCard propertyId={id} />
            <BillingCard propertyId={id} />
          </div>
        }
        jobber={jobber}
      >

      {/* One hairline panel, not six bordered cards (console-development): six
          boxes of one fact each read as six things to look at. Six cells divide
          evenly into two and three columns, so no seam is left empty. */}
      {jobber ? (
        <div className="grid gap-x-8 lg:grid-cols-2">
          <FactTable
            facts={[
              {
                label: 'Portfolio',
                value: item.portfolio?.name ?? 'Unassigned',
                detail: item.portfolio ? undefined : 'Propertyware holds no portfolio for this property',
              },
              { label: 'Total area', value: item.totalArea?.label ?? EMPTY, detail: areaSource },
              {
                label: 'Lease summary',
                value: item.leaseSummary?.summary ?? 'Lease data not synchronized',
                detail:
                  item.leaseSummary?.leaseDataAvailable === false ? (
                    <span className="text-warning">No units have synchronized, so lease status is unknown</span>
                  ) : item.leaseSummary?.nextLeaseEndDate ? (
                    `Next lease ends ${formatScheduledDate(item.leaseSummary.nextLeaseEndDate)}`
                  ) : undefined,
              },
            ]}
            label="Property details"
          />
          <FactTable
            facts={[
              { label: 'Source status', value: item.sourceStatus ?? EMPTY },
              { label: 'External reference', value: <span className="font-mono break-all">{item.externalId}</span> },
              { label: 'Last synchronized', value: formatRelative(item.lastSyncedAt) },
            ]}
            label="Propertyware record"
          />
        </div>
      ) : (
      <dl className="bg-border grid gap-px overflow-hidden rounded-xl border sm:grid-cols-2 lg:grid-cols-3">
        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>Portfolio</dt>
          <dd className="mt-1.5 text-sm font-medium">{item.portfolio?.name ?? 'Unassigned'}</dd>
          {!item.portfolio ? (
            <dd className="text-muted-foreground mt-0.5 text-xs">
              Propertyware holds no portfolio for this property
            </dd>
          ) : null}
        </div>

        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>Total area</dt>
          <dd className="mt-1.5 text-sm font-medium">{item.totalArea?.label ?? EMPTY}</dd>
          <dd className="text-muted-foreground mt-0.5 text-xs">{areaSource}</dd>
        </div>

        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>Lease summary</dt>
          <dd className="mt-1.5 text-sm font-medium">
            {item.leaseSummary?.summary ?? 'Lease data not synchronized'}
          </dd>
          {item.leaseSummary?.leaseDataAvailable === false ? (
            // Never let missing data read as "this property has no lease".
            <dd className="text-warning mt-0.5 text-xs">
              No units have synchronized for this property, so lease status is unknown
            </dd>
          ) : item.leaseSummary?.nextLeaseEndDate ? (
            <dd className="text-muted-foreground mt-0.5 text-xs">
              Next lease ends {formatScheduledDate(item.leaseSummary.nextLeaseEndDate)} ·{' '}
              {leaseExpiryLabel(item.leaseSummary.nextLeaseEndDate).toLowerCase()}
            </dd>
          ) : (
            <dd className="text-muted-foreground mt-0.5 text-xs">No upcoming lease end date</dd>
          )}
        </div>

        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>Source status</dt>
          <dd className="mt-1.5 text-sm font-medium">{item.sourceStatus ?? EMPTY}</dd>
        </div>

        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>External reference</dt>
          <dd className="mt-1.5 font-mono text-sm break-all">{item.externalId}</dd>
        </div>

        <div className="bg-card p-4">
          <dt className={SECTION_LABEL}>Last synchronized</dt>
          <dd
            className="mt-1.5 text-sm font-medium"
            title={item.lastSyncedAt ? formatDateTime(item.lastSyncedAt) : undefined}
          >
            {formatRelative(item.lastSyncedAt)}
          </dd>
        </div>
      </dl>
      )}

      {/*
        Two tabs (the office, 2026-10-01): the property's details, which is
        what the office comes here for, and the floor plan, kept but not the
        way areas are set any more -- they come from earlier inspections and
        the standard template. Details first, and the tab is in the URL so a
        link can open either.
      */}
      <Tabs className="mt-4" onValueChange={(tab) => setState({ tab })} value={state.tab}>
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="floor-plan">Floor plan & areas</TabsTrigger>
          <TabsTrigger value="jobs">Jobs & billing</TabsTrigger>
        </TabsList>

        <TabsContent className="mt-2" value="details">
          {/*
            First, ahead of Propertyware's own details: these are the office's
            word on the property where Propertyware has not caught up, and they
            decide whether anything more is booked here (2026-10-08).
          */}
          {isClientProperty(item) ? (
            <div className="mb-4">
              <PropertyClientCard property={item} />
            </div>
          ) : null}
          <div className="mb-4">
            <PropertyServiceCard propertyId={item.id} propertyName={item.name} />
          </div>
          {/* Only where the server sent both, so an older API does not render an empty card. */}
          {item.location && item.geofence ? (
            <div className="mb-4">
              <PropertyLocationCard geofence={item.geofence} location={item.location} property={item} />
            </div>
          ) : null}
          {jobber ? (
            <div className="mb-4">
              <PropertyWork propertyId={item.id} propertyName={item.name} />
            </div>
          ) : null}
          <PropertyDetailsPanel canSeePrivate={permissions.has('properties:manage')} property={item} />

          {/*
            Above the units, because it is a property-wide setting and because it
            is the one thing on this page a technician's pay depends on. Only where
            the server sent it, so an older API does not render an empty card.
          */}
          {item.geofence ? (
            <div className="mt-4">
              <PropertyGeofenceCard demo={isDemoProperty(item)} geofence={item.geofence} propertyId={item.id} />
            </div>
          ) : null}

          {/* A Panel with a borderless table, not a card around a bordered
              table (console-development): one box per topic. An empty list is a
              quiet line in the panel, not a second bordered box inside it. */}
          <Panel className="mt-4" count={formatCount(item.units?.length ?? 0)} title="Active units">
            {item.units?.length ? (
              <DataTable
                className="rounded-none border-0"
                columns={UNIT_COLUMNS}
                label="Active units"
                rowKey={(unit) => unit.id}
                rows={item.units}
              />
            ) : (
              <p className="text-muted-foreground px-4 py-3 text-sm">
                No active units have synchronized for this property.
              </p>
            )}
          </Panel>

          <Panel className="mt-4" count={formatCount(item.leases?.length ?? 0)} title="Relevant leases">
            {item.leases?.length ? (
              <DataTable
                className="rounded-none border-0"
                columns={LEASE_COLUMNS}
                label="Relevant leases"
                rowKey={(lease) => lease.id}
                rows={item.leases}
              />
            ) : (
              <p className="text-muted-foreground px-4 py-3 text-sm">
                No relevant active leases were returned by the last synchronization.
              </p>
            )}
          </Panel>

        </TabsContent>

        <TabsContent className="mt-2" value="floor-plan">
          <FloorPlanManager
            canDeleteAreas={permissions.has('properties:delete-areas')}
            canManage={permissions.has('properties:manage')}
            propertyId={item.id}
          />
        </TabsContent>

        {/*
          The property's Jobber client, as the Jobber client page shows it
          (2026-12-16: "can we integrate together?"). Read only when opened.
        */}
        <TabsContent className="mt-2" value="jobs">
          <PropertyJobberClient propertyId={item.id} />
        </TabsContent>
      </Tabs>
      </RecordContent>

      {/* Back to the list once it is gone: this page is *about* the property that
          no longer exists, so staying would show a 404 where the record was. */}
      {pendingDelete ? (
        <DemoPropertyDeleteDialog
          onClose={() => setPendingDelete(null)}
          property={pendingDelete}
          redirectTo="/properties"
        />
      ) : null}
    </>
  );
}

/**
 * The page body, with Jobber's side panel beside it from xl in the Jobber-style
 * shell, and exactly as it was in the classic console.
 */
function RecordContent({
  aside,
  billing,
  children,
  jobber,
}: {
  aside: ReactNode;
  /** The property's invoices: in the side panel, or under the page in the classic console. */
  billing?: ReactNode;
  children: ReactNode;
  jobber: boolean;
}) {
  if (!jobber)
    return (
      <>
        {children}
        {billing ? <div className="mt-6 max-w-xl">{billing}</div> : null}
      </>
    );
  return (
    <RecordLayout
      aside={
        <>
          {aside}
          {billing}
        </>
      }
      asideLabel="About this property"
      panelLabel="Overview and invoices"
    >
      {children}
    </RecordLayout>
  );
}
