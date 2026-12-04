'use client';

import { useState } from 'react';

import { isDemoProperty, type JobberAssignee } from '@texasrenters/shared';

import { DataTable, DataTableSkeleton, type Column } from '@/components/data-table';
import { DetailList } from '@/components/detail-list';
import { JobberMismatches } from '@/components/jobber-mismatches';
import { JobberSyncStatus } from '@/components/jobber-sync-status';
import { PageHeader } from '@/components/page-header';
import { Panel } from '@/components/panel';
import { Stat, StatGroup } from '@/components/stat-card';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/states';
import { StatusBadge } from '@/components/status-badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePermissions } from '@/lib/auth';
import {
  EMPTY,
  formatCount,
  formatDateTime,
  formatRelative,
  formatScheduledDate,
  humanize,
} from '@/lib/format';
import {
  useJobberAssignees,
  useJobberConnection,
  useJobberMismatches,
  useJobberMutations,
  useJobberQueue,
  useJobberVisitImports,
  useLeases,
  usePropertyOptions,
  useUnits,
} from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';

type QueueRow = NonNullable<ReturnType<typeof useJobberQueue>['data']>[number];
type VisitRow = NonNullable<ReturnType<typeof useJobberVisitImports>['data']>[number];

/**
 * Why a link is waiting, in the order a person can act on it.
 *
 * AMBIGUOUS and UNMATCHED need different things — one is "choose between these",
 * the other is "find this property" — so they are not collapsed into a single
 * "needs attention" badge that would tell a coordinator nothing about what to do
 * next.
 */
const QUEUE_COLUMNS = (onLink: (row: QueueRow) => void, canManage: boolean): Column<QueueRow>[] => [
  {
    key: 'address',
    header: 'Jobber property',
    primary: true,
    cell: (row) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{row.jobberAddress ?? 'No address in Jobber'}</div>
        {row.jobberClientName ? (
          <div className="text-muted-foreground truncate text-xs">{row.jobberClientName}</div>
        ) : null}
      </div>
    ),
  },
  { key: 'status', header: 'State', cell: (row) => <StatusBadge value={row.status} /> },
  {
    key: 'reason',
    header: 'What is needed',
    hideBelow: 'md',
    cell: (row) => (
      <span className="text-muted-foreground text-sm">{row.unresolvedReason ?? EMPTY}</span>
    ),
  },
  {
    key: 'suggested',
    header: 'Suggested property',
    hideBelow: 'lg',
    // Present only when address matching got as far as a building but could not
    // finish — showing it saves the coordinator searching for what we already found.
    cell: (row) =>
      row.propertywareBuilding ? (
        <Badge variant="outline">{row.propertywareBuilding.name}</Badge>
      ) : (
        EMPTY
      ),
  },
  {
    key: 'blocked',
    header: 'Visits held',
    numeric: true,
    // The number that says how much work is stuck behind this row, which is why
    // the queue is worth working in any particular order.
    cell: (row) => formatCount(row._count?.visitImports ?? 0),
  },
  {
    key: 'action',
    header: '',
    cell: (row) =>
      canManage ? (
        <Button size="sm" variant="outline" onClick={() => onLink(row)}>
          Resolve
        </Button>
      ) : null,
  },
];

const VISIT_COLUMNS: Column<VisitRow>[] = [
  {
    key: 'property',
    header: 'Property',
    primary: true,
    cell: (row) => (
      <div className="min-w-0">
        <div className="truncate">{row.link?.jobberAddress ?? 'Unknown property'}</div>
        <div className="text-muted-foreground truncate text-xs">Visit {row.jobberVisitId}</div>
      </div>
    ),
  },
  { key: 'status', header: 'State', cell: (row) => <StatusBadge value={row.status} /> },
  {
    key: 'why',
    header: 'Why it was held',
    cell: (row) => (
      <div className="min-w-0">
        <div className="truncate text-sm">{row.failureMessage ?? EMPTY}</div>
        {row.failureCode ? (
          <code className="text-muted-foreground text-xs">{row.failureCode}</code>
        ) : null}
      </div>
    ),
  },
  {
    key: 'attempts',
    header: 'Tries',
    numeric: true,
    hideBelow: 'sm',
    cell: (row) => formatCount(row.attempts),
  },
  {
    key: 'last',
    header: 'Last tried',
    hideBelow: 'lg',
    cell: (row) => formatRelative(row.lastAttemptAt),
  },
];


/**
 * Somebody Jobber assigns work to who cannot be assigned it here.
 *
 * Sorted by the only number that costs anything -- inspections left with nobody
 * named. Most rows read zero, and that is the honest picture: a Jobber visit
 * can name several people and the first recognised one is assigned, and most of
 * these people do cleaning and repairs that never become inspections. One
 * technician had 81 visits and not a single inspection among them.
 */
const ASSIGNEE_COLUMNS: Array<Column<JobberAssignee>> = [
  {
    key: 'name',
    header: 'Jobber assignee',
    primary: true,
    cell: (row) => (
      <div className="min-w-0">
        <div className="font-medium">{row.name ?? 'Unnamed'}</div>
        <div className="text-muted-foreground truncate text-xs">{row.email ?? 'No email'}</div>
      </div>
    ),
  },
  {
    key: 'state',
    header: 'Why not assignable',
    cell: (row) => (
      <StatusBadge
        value={
          row.accountState === 'NONE'
            ? 'NO ACCOUNT'
            : row.accountState === 'DEACTIVATED'
              ? 'DEACTIVATED'
              : 'NOT A TECHNICIAN'
        }
      />
    ),
  },
  {
    key: 'unassigned',
    header: 'Inspections unassigned',
    numeric: true,
    cell: (row) => formatCount(row.unassignedInspections),
  },
  { key: 'visits', header: 'Jobber visits', numeric: true, hideBelow: 'sm', cell: (row) => formatCount(row.visits) },
  {
    key: 'last',
    header: 'Last seen',
    hideBelow: 'md',
    cell: (row) => (row.lastVisitOn ? formatScheduledDate(row.lastVisitOn) : EMPTY),
  },
];

export default function JobberIntegrationPage() {
  const permissions = usePermissions();
  const canManage = permissions.has('integrations:manage');
  // The first thing the page answers: is Jobber in step with the console (2026-12-04).
  const [state, setState] = useUrlState({ tab: 'mismatches' });
  const connection = useJobberConnection();
  const queue = useJobberQueue();
  const visits = useJobberVisitImports();
  const assignees = useJobberAssignees();
  const mismatches = useJobberMismatches();
  const mutations = useJobberMutations();
  const [linking, setLinking] = useState<QueueRow | null>(null);
  const queueColumns = QUEUE_COLUMNS((row) => setLinking(row), canManage);

  if (connection.isLoading) return <PageSkeleton />;
  if (connection.isError)
    return <ErrorState error={connection.error} retry={() => void connection.refetch()} />;

  const jobber = connection.data;
  const connected = jobber?.status === 'CONNECTED';
  /**
   * A run in flight, from either side.
   *
   * `mutations.sync.isPending` only knows about a sync this tab started. The
   * cron fires every few minutes and another administrator may press the button
   * at any time, and neither showed here at all — the page looked idle while
   * the server was mid-run.
   */
  const syncing = mutations.sync.isPending || (jobber?.syncInProgress ?? false);

  /**
   * Consent happens in Jobber, in a browser, as a Jobber admin.
   *
   * The backend returns the URL rather than redirecting, because a 302 would be
   * followed by fetch and land Jobber's login page inside an XHR response. The
   * new tab is opened here, from the click, so the browser does not treat it as
   * a popup.
   */
  const connect = async () => {
    const { authorizationUrl } = await mutations.authorize.mutateAsync();
    window.open(authorizationUrl, '_blank', 'noopener,noreferrer');
  };

  /**
   * Why a connected account still needs this.
   *
   * Widening the app's scopes in Jobber invalidates its refresh token, so a
   * connection that looks healthy stops working at the next refresh. Consenting
   * again is the fix, and it is the same flow as the first connection — the
   * backend upserts onto the existing row and keeps the account identity.
   */
  const reconnectHint =
    connected && jobber?.status === 'CONNECTED'
      ? 'Reconnect after changing the app’s scopes in Jobber — a scope change invalidates the stored credentials.'
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Jobber"
        description="Scheduling comes from Jobber. Inspections are created from its visits."
        info={
          <>
            <p>
              Scheduling comes from Jobber. Inspections are created from its visits, and a Jobber
              property has to be mapped to one of ours before its visits can become inspections.
            </p>
            {/* Was a paragraph over the People to add list; the reason it is a
                list and not an automatic provisioner (console-development). */}
            <p>
              Adding somebody Jobber assigns work to is deliberately a decision, not a sync. Create
              them on the Technicians page and their Jobber visits are assigned from the next sync
              onwards.
            </p>
          </>
        }
        infoLabel="How Jobber feeds the console"
        // Status by the name, not in the row of buttons where it read as one
        // more control (console-development).
        badges={jobber ? <StatusBadge value={jobber.status} /> : undefined}
        actions={
          canManage ? (
            connected ? (
              <>
                {/* Disabled while *any* run is in flight, not just one this
                    tab started. A second sync launched over a running one
                    races it for the same visits and wins nothing. */}
                <Button
                  variant="outline"
                  disabled={syncing}
                  onClick={() => mutations.sync.mutate()}
                >
                  {syncing ? <Spinner className="size-4" /> : null}
                  {syncing ? 'Syncing…' : 'Sync now'}
                </Button>
                {/* Re-authorizing is a normal thing to need: Jobber
                    invalidates the refresh token whenever the app's scopes
                    change, and the only route was previously Disconnect then
                    Connect — unobvious, and it revokes a working connection
                    to fix one that merely needs widening. */}
                <Button
                  variant="outline"
                  disabled={mutations.authorize.isPending}
                  onClick={() => void connect()}
                >
                  Reconnect
                </Button>
                {/* Confirmed (console-development): one ghost click used to
                    remove the app from the Jobber account, and getting it back
                    needs a Jobber administrator. */}
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="ghost" disabled={mutations.disconnect.isPending}>
                      Disconnect
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Disconnect Jobber?</AlertDialogTitle>
                      <AlertDialogDescription>
                        The app is removed from the Jobber account and the stored credentials are
                        cleared. Nothing moves between Jobber and this console — no visits are
                        imported or updated — until a Jobber administrator connects it again.
                        Inspections already created stay as they are.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        className={buttonVariants({ variant: 'destructive' })}
                        onClick={() => mutations.disconnect.mutate()}
                      >
                        Disconnect
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            ) : (
              <Button disabled={mutations.authorize.isPending} onClick={() => void connect()}>
                Connect Jobber
              </Button>
            )
          ) : undefined
        }
      />

      {mutations.disconnect.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            Jobber could not be disconnected: {mutations.disconnect.error.message}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Re-authorization is not a transient error: nothing syncs until a Jobber
          admin consents again, so it is stated rather than left to a badge. */}
      {jobber?.status === 'REAUTHORIZATION_REQUIRED' ? (
        <Alert variant="destructive">
          <AlertDescription>
            Jobber refused the stored credentials{' '}
            {jobber.lastRefreshError ? `— ${jobber.lastRefreshError}` : ''}. A Jobber administrator
            has to connect it again before any scheduling syncs.
          </AlertDescription>
        </Alert>
      ) : null}

      {jobber?.lastSyncError ? (
        <Alert variant="destructive">
          <AlertDescription>Last sync failed: {jobber.lastSyncError}</AlertDescription>
        </Alert>
      ) : null}

      {mutations.sync.isSuccess ? (
        <Alert>
          <AlertDescription>
            {formatCount(mutations.sync.data.visitsSeen)} visits seen,{' '}
            {formatCount(mutations.sync.data.imported)} imported,{' '}
            {formatCount(mutations.sync.data.unmatched)} waiting on a property,{' '}
            {formatCount(mutations.sync.data.rejected)} held.
            {/* Only when it happened. This one takes inspections out of the
                scheduled list, so a reader needs to see it — but printing
                "0 closed" on every ordinary sync is noise. */}
            {mutations.sync.data.completedFromJobber > 0
              ? ` ${formatCount(mutations.sync.data.completedFromJobber)} closed because Jobber finished the visit.`
              : null}
            {mutations.sync.data.withdrawn > 0
              ? ` ${formatCount(mutations.sync.data.withdrawn)} taken off their day because Jobber no longer has them on one.`
              : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* One panel (console-development). It was a card holding five figures
          at three columns, which left two empty cells showing through as a
          block of border colour, and set "2025-01-20" and an account name at
          28px as though they were counts. The two numbers somebody reads stay
          figures; the rest are facts. The account name is said once, in the
          sentence, not again as a figure. */}
      <Panel title="Connection">
        <StatGroup className="rounded-none border-0 border-b" columns="grid-cols-2">
          <Stat
            detail={jobber?.lastSyncCompletedAt ? formatDateTime(jobber.lastSyncCompletedAt) : undefined}
            label="Last sync"
            value={formatRelative(jobber?.lastSyncCompletedAt)}
          />
          {/* `?? EMPTY`, not `?? 0`. A connection that has never synced read
              "0 visits", which is a claim about a run that never happened —
              and it was the symptom that hid the missing select behind it. */}
          <Stat
            label="Visits last read"
            value={
              jobber?.lastSyncVisitCount === null || jobber?.lastSyncVisitCount === undefined
                ? EMPTY
                : formatCount(jobber.lastSyncVisitCount)
            }
          />
        </StatGroup>
        <div className="space-y-4 p-4">
          <p className="text-muted-foreground text-sm">
            {connected ? (
              <>
                Reading the calendar for{' '}
                <span className="text-foreground font-medium">
                  {jobber?.jobberAccountName ?? 'this Jobber account'}
                </span>
                .
              </>
            ) : (
              'Not connected. Nothing is being imported.'
            )}
          </p>
          {reconnectHint ? (
            <p className="text-muted-foreground text-xs">{reconnectHint}</p>
          ) : null}
          {/* Only while connected. A disconnected account is not "waiting to
              sync", and a countdown against it would be a promise nothing
              intends to keep. */}
          {connected ? (
            <JobberSyncStatus
              cron={jobber?.schedule?.cron}
              enabled={jobber?.schedule?.enabled ?? false}
              nextRunAt={jobber?.schedule?.nextRunAt}
              syncing={syncing}
            />
          ) : null}
          <DetailList
            items={[
              {
                label: 'Schema version',
                value: <span className="font-mono">{jobber?.apiVersion ?? EMPTY}</span>,
              },
              { label: 'Connected', value: formatDateTime(jobber?.connectedAt) },
            ]}
          />
        </div>
      </Panel>

      <Tabs value={state.tab} onValueChange={(tab) => setState({ tab })}>
        <TabsList>
          <TabsTrigger value="mismatches">
            Out of step
            {mismatches.data?.check?.mismatches.length ? ` (${mismatches.data.check.mismatches.length})` : ''}
          </TabsTrigger>
          <TabsTrigger value="queue">
            Properties to map
            {queue.data?.length ? ` (${queue.data.length})` : ''}
          </TabsTrigger>
          <TabsTrigger value="visits">
            Held visits
            {visits.data?.length ? ` (${visits.data.length})` : ''}
          </TabsTrigger>
          {/* Counted by people, not by inspections: the tab says how many
              names need a decision, and the column inside says what each one
              is costing. */}
          <TabsTrigger value="assignees">
            People to add
            {assignees.data?.length ? ` (${assignees.data.length})` : ''}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="mismatches" className="mt-4">
          {mismatches.isLoading ? (
            <PageSkeleton cards={1} />
          ) : mismatches.isError ? (
            <ErrorState error={mismatches.error} retry={() => void mismatches.refetch()} />
          ) : (
            <JobberMismatches
              canCheck={permissions.has('inspections:manage')}
              check={mismatches.data?.check ?? null}
              checkError={mutations.checkMismatches.error}
              checking={mutations.checkMismatches.isPending}
              onCheck={() => mutations.checkMismatches.mutate()}
            />
          )}
        </TabsContent>

        <TabsContent value="queue" className="mt-4">
          {/* A failed list is said, not drawn as a table with only its header
              (console-development). */}
          {queue.isLoading ? (
            <DataTableSkeleton columns={queueColumns} />
          ) : queue.isError ? (
            <ErrorState error={queue.error} retry={() => void queue.refetch()} />
          ) : queue.data?.length === 0 ? (
            <EmptyState
              title="Every Jobber property is mapped"
              description="New properties appear here the first time a visit is seen at one."
            />
          ) : (
            <DataTable
              rows={queue.data ?? []}
              columns={queueColumns}
              rowKey={(row) => row.id}
              label="Jobber properties awaiting mapping"
            />
          )}
        </TabsContent>

        <TabsContent value="assignees" className="mt-4">
          {assignees.isLoading ? (
            <DataTableSkeleton columns={ASSIGNEE_COLUMNS} />
          ) : assignees.isError ? (
            <ErrorState error={assignees.error} retry={() => void assignees.refetch()} />
          ) : assignees.data?.length === 0 ? (
            <EmptyState
              title="Everybody Jobber assigns work to is a technician here"
              description="Somebody appears here the first time Jobber assigns them a visit and this console cannot match them to an active technician."
            />
          ) : (
            <DataTable
              rows={assignees.data ?? []}
              columns={ASSIGNEE_COLUMNS}
              rowKey={(row) => row.email ?? (row.name ?? 'unknown')}
              label="Jobber assignees who are not technicians here"
            />
          )}
        </TabsContent>

        <TabsContent value="visits" className="mt-4">
          {visits.isLoading ? (
            <DataTableSkeleton columns={VISIT_COLUMNS} />
          ) : visits.isError ? (
            <ErrorState error={visits.error} retry={() => void visits.refetch()} />
          ) : visits.data?.length === 0 ? (
            <EmptyState
              title="No visits are held"
              description="Visits appear here when a scheduling rule refuses them or their property is unmapped."
            />
          ) : (
            <DataTable
              rows={visits.data ?? []}
              columns={VISIT_COLUMNS}
              rowKey={(row) => row.id}
              label="Jobber visits that were held"
            />
          )}
        </TabsContent>
      </Tabs>

      <LinkDialog
        row={linking}
        onClose={() => setLinking(null)}
        onLink={async (input) => {
          await mutations.link.mutateAsync(input);
          setLinking(null);
        }}
        onIgnore={async (linkId) => {
          await mutations.ignore.mutateAsync({ linkId });
          setLinking(null);
        }}
      />
    </div>
  );
}

/**
 * Ties one Jobber property to a building, and to a unit where the building has
 * them.
 *
 * The unit step is not optional decoration: a building with units cannot back
 * an inspection without one, which is why such a property reaches this queue
 * even when its address matched exactly.
 */
function LinkDialog({
  row,
  onClose,
  onLink,
  onIgnore,
}: {
  row: QueueRow | null;
  onClose: () => void;
  onLink: (input: {
    linkId: string;
    buildingId: string;
    unitId?: string;
    leaseId?: string;
  }) => Promise<void>;
  onIgnore: (linkId: string) => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [buildingId, setBuildingId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [leaseId, setLeaseId] = useState('');
  const [busy, setBusy] = useState(false);
  // What the server said when a link or an ignore failed. Both were awaited
  // with no catch, so a refusal left the dialog sitting there as if nothing
  // had been pressed (console-development).
  const [failure, setFailure] = useState<string | null>(null);

  // Seeded from the partial match the backend already found, so a coordinator
  // confirms an answer instead of searching for one we have.
  const selectedBuilding = buildingId || row?.propertywareBuildingId || '';
  const properties = usePropertyOptions('', search);
  const units = useUnits(selectedBuilding);
  const leases = useLeases(unitId);
  const unitOptions = units.data?.items ?? [];
  const needsUnit = unitOptions.length > 0;

  const reset = () => {
    setSearch('');
    setBuildingId('');
    setUnitId('');
    setLeaseId('');
    setFailure(null);
  };

  if (!row) return null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          reset();
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Map this Jobber property</DialogTitle>
          <DialogDescription>
            {row.jobberAddress ?? 'No address in Jobber'}
            {row.jobberClientName ? ` — ${row.jobberClientName}` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="jobber-property-search">
              Our property
            </label>
            <Input
              id="jobber-property-search"
              placeholder="Search by address or name"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {properties.data?.pages
                .flatMap((page) => page.items)
                .map((property) => (
                  <button
                    key={property.id}
                    type="button"
                    // Says which one is chosen, not only by its border
                    // (console-development).
                    aria-pressed={selectedBuilding === property.id}
                    onClick={() => {
                      setBuildingId(property.id);
                      setUnitId('');
                      setLeaseId('');
                    }}
                    className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
                      selectedBuilding === property.id ? 'border-highlight bg-highlight/10' : 'border-border'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      <span className="min-w-0 truncate">{property.name}</span>
                      {/* Linking a Jobber property to a demo one is almost
                          certainly a mistake, and this list is where it would be
                          made. Marked rather than filtered out: hiding it would
                          be a rule nobody could see. */}
                      {isDemoProperty(property) ? (
                        <Badge className="shrink-0" variant="warning">
                          Demo
                        </Badge>
                      ) : null}
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {[property.addressLine1, property.city, property.postalCode]
                        .filter(Boolean)
                        .join(', ')}
                    </div>
                  </button>
                ))}
            </div>
          </div>

          {selectedBuilding && needsUnit ? (
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="jobber-link-unit">
                Unit
              </label>
              <Select value={unitId} onValueChange={setUnitId}>
                <SelectTrigger id="jobber-link-unit">
                  <SelectValue placeholder="Choose the unit Jobber means" />
                </SelectTrigger>
                <SelectContent>
                  {unitOptions.map((unit) => (
                    <SelectItem key={unit.id} value={unit.id}>
                      {unit.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                This property has units, so an inspection cannot be created without knowing which
                one.
              </p>
            </div>
          ) : null}

          {unitId && leases.data?.items.length ? (
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="jobber-link-lease">
                Lease (optional)
              </label>
              <Select value={leaseId} onValueChange={setLeaseId}>
                <SelectTrigger id="jobber-link-lease">
                  <SelectValue placeholder="No lease" />
                </SelectTrigger>
                <SelectContent>
                  {leases.data.items.map((lease) => (
                    <SelectItem key={lease.id} value={lease.id}>
                      {lease.leaseName ?? humanize(lease.sourceStatus ?? 'Lease')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {failure ? (
            <Alert variant="destructive">
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFailure(null);
              try {
                await onIgnore(row.id);
                reset();
              } catch (error) {
                setFailure(error instanceof Error ? error.message : 'The property could not be set aside.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Not ours to inspect
          </Button>
          <Button
            disabled={busy || !selectedBuilding || (needsUnit && !unitId)}
            onClick={async () => {
              setBusy(true);
              setFailure(null);
              try {
                await onLink({
                  linkId: row.id,
                  buildingId: selectedBuilding,
                  unitId: unitId || undefined,
                  leaseId: leaseId || undefined,
                });
                reset();
              } catch (error) {
                setFailure(error instanceof Error ? error.message : 'The property could not be linked.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Link property
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
