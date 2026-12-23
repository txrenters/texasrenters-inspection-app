'use client';

import { isUpcomingVisit, visitStateOf } from '@texasrenters/shared';
import { CalendarPlusIcon, FileSearchIcon, HammerIcon } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { DataTable, DataTableSkeleton, type Column } from '@/components/data-table';
import { useConsoleShell } from '@/components/console-shell-context';
import { ExportMenu, type ExportFormat } from '@/components/export-menu';
import { ListToolbar, SelectFilter } from '@/components/list-toolbar';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, ErrorState } from '@/components/states';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { WorkOrderDialog } from '@/components/work-order-dialog';
import { WorkOrderMatchingActions } from '@/components/work-order-matching-actions';
import { WorkOrderReportedDoneNote } from '@/components/work-order-reported-done';
import { EMERGENCY_ROW, EmergencyTag } from '@/components/schedule/work-order-tag';
import { businessTimeOfDay } from '@/lib/clock';
import { EMPTY, formatScheduledDate, humanize } from '@/lib/format';
import { usePermissions } from '@/lib/auth';
import { useInspections, useReadWaitingWorkOrderNotes, useWorkOrderMaintenanceStatuses } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import {
  WORK_ORDERS_TITLE,
  downloadWorkOrdersCsv,
  downloadWorkOrdersPdf,
  fetchWorkOrdersForExport,
  techVisited,
  workOrderScheduledDay,
  workOrderState,
} from '@/lib/work-order-export/work-order-export';

/**
 * The work orders the maintenance app handed over for the in-house crews, by
 * work order.
 *
 * Each one arrived through POST /gateway/work-orders and was filed as a
 * MAINTENANCE or PEST_CONTROL visit with the work order's number on it (see
 * docs/integrations/TX_MAINTENANCE_WORK_ORDERS.md). Only those visits are
 * listed: a visit the office created by hand is not a work order. Since
 * 2026-11-26 the maintenance app can send work orders before anyone approved
 * them; those stay off the calendar until approved, and the work order's own
 * window says which. Nothing is approved, held or sent from here yet.
 *
 * The table itself has no Approval column since 2026-12-18 (the office, with
 * the column boxed on a screenshot of a list that read "No estimate" on every
 * row: "remove this"). In its place the list can be narrowed and ordered:
 * "add a filter in table like unscheduled ones date sorting, and maintenance
 * status filter". All three are answered by this app's own database.
 */

type WorkOrderRow = NonNullable<ReturnType<typeof useInspections>['data']>['items'][number];

const PAGE_SIZE = 20;
/** The filter's name, on its button, over the list and on the export. */
const FINISHED_FILTER = 'Finished, not done in Jobber';
/** Still to be done with nobody on it: what the Schedule lists under Unscheduled. */
const UNSCHEDULED_FILTER = 'Unscheduled';
/**
 * The orders the list can be read in. Its own, with nothing chosen, is the
 * latest scheduled day first.
 */
const SORTS = [
  { value: 'scheduled-asc', label: 'Scheduled: earliest first', query: { scheduledOrder: 'asc' } },
  { value: 'received-desc', label: 'Received: newest first', query: { receivedOrder: 'desc' } },
  { value: 'received-asc', label: 'Received: oldest first', query: { receivedOrder: 'asc' } },
] as const;

const currentTechnician = (row: WorkOrderRow) =>
  (row.assignments ?? []).find((assignment) => assignment.isCurrent)?.technician?.displayName ?? null;

const columns: Array<Column<WorkOrderRow>> = [
  {
    key: 'workOrder',
    header: 'Work order',
    primary: true,
    cell: (row) => (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-mono font-medium tabular-nums">{row.workOrderNumber ? `#${row.workOrderNumber}` : EMPTY}</span>
        {/* Said as well as coloured: the row is red, and this is why. */}
        {row.workOrder?.emergency ? <EmergencyTag compact /> : null}
      </span>
    ),
  },
  {
    key: 'property',
    header: 'Property',
    cell: (row) => (
      <div className="grid gap-0.5">
        <span>{row.propertywareBuilding?.name ?? EMPTY}</span>
        {row.propertywareUnit?.name ? (
          <span className="text-muted-foreground text-xs">Unit {row.propertywareUnit.name}</span>
        ) : null}
      </div>
    ),
  },
  {
    key: 'type',
    header: 'Crew',
    hideBelow: 'sm',
    cell: (row) => humanize(row.inspectionType),
  },
  {
    key: 'status',
    header: 'Status',
    cell: (row) =>
      row.reportedDone ? (
        // Its notes or messages say the work was done (2026-12-10): said here, with the sentence.
        <div className="grid gap-1.5">
          <StatusBadge value={workOrderState(row)} />
          <WorkOrderReportedDoneNote inspectionId={row.id} reportedDone={row.reportedDone} />
        </div>
      ) : (
        <StatusBadge value={workOrderState(row)} />
      ),
  },
  {
    // Where the maintenance app has the work, in its own words (2026-12-08), from the last hand-off.
    key: 'maintenance',
    header: 'Maintenance status',
    hideBelow: 'md',
    cell: (row) =>
      row.workOrder?.serviceStatus ? (
        <span className={row.workOrder.finished ? 'text-xs font-medium' : 'text-muted-foreground text-xs'}>{row.workOrder.serviceStatus}</span>
      ) : (
        <span className="text-muted-foreground text-xs">{EMPTY}</span>
      ),
  },
  {
    // Whether its Jobber job already has a visit (2026-11-26), from what the
    // sync stored -- 7 days back to 60 ahead. Nothing here asks Jobber.
    key: 'jobber',
    header: 'In Jobber',
    hideBelow: 'md',
    cell: (row) => <InJobber schedule={row.jobberSchedule} visited={techVisited(row)} />,
  },
  {
    key: 'scheduled',
    header: 'Scheduled',
    hideBelow: 'md',
    // No day for one on nobody's day: the day it is filed on is only the day it arrived (2026-12-23).
    cell: (row) => {
      const day = workOrderScheduledDay(row);
      if (day) return formatScheduledDate(day);
      // On nobody's day, but the maintenance app asked for one: said as asked for, not as booked.
      const asked = row.workOrder?.requestedDay;
      return asked ? (
        <span className="text-muted-foreground text-xs">Requested {formatScheduledDate(asked)}</span>
      ) : (
        <span className="text-muted-foreground text-xs">{EMPTY}</span>
      );
    },
  },
  {
    key: 'technician',
    header: 'Technician',
    cell: (row) =>
      currentTechnician(row) ??
      (isUpcomingVisit(visitStateOf(row)) ? (
        <StatusBadge value="UNASSIGNED" />
      ) : (
        <span className="text-muted-foreground text-xs">{EMPTY}</span>
      )),
  },
  {
    key: 'received',
    header: 'Received',
    hideBelow: 'lg',
    cell: (row) => formatScheduledDate(row.createdAt),
  },
  {
    // The office, 2026-12-03: "create a job button then it goes to calendar make it manual first".
    key: 'createJob',
    header: 'Job',
    cell: (row) =>
      canCreateJob(row) ? (
        // Above the row's own stretched button, which otherwise takes the click (found in the browser, 2026-12-03).
        <Button asChild className="relative z-10" size="sm" variant="outline">
          {/* The row itself opens the work order; this goes to the Schedule instead. */}
          <Link href={createJobHref(row.id)} onClick={(event) => event.stopPropagation()}>
            <CalendarPlusIcon className="size-4" />
            Create job
          </Link>
        </Button>
      ) : (
        <span className="text-muted-foreground text-xs">{EMPTY}</span>
      ),
  },
];

/**
 * A job can be made for a work order still to be done that Jobber has no visit
 * for yet. One cancelled or finished, or already on Jobber's calendar, is not
 * offered: the button would book it twice.
 */
const canCreateJob = (row: WorkOrderRow) => isUpcomingVisit(visitStateOf(row)) && !row.jobberSchedule?.scheduled;

/** The Schedule's Day view, holding this work order until a person and a day are chosen by hand. */
const createJobHref = (inspectionId: string) => `/schedule?view=day&wo=${inspectionId}`;

/** Booked in Jobber: the day and who; or done there; or not booked; or no Jobber job at all. */
function InJobber({ schedule, visited }: { schedule: WorkOrderRow['jobberSchedule']; visited: boolean }) {
  // The maintenance app says somebody has been (2026-12-16): not one waiting to be scheduled, whatever Jobber has.
  if (visited && !schedule?.scheduled)
    return (
      <div className="grid gap-0.5 text-xs">
        <span className="text-success font-medium">Tech visited</span>
        <span className="text-muted-foreground">{schedule ? 'No visit in Jobber' : 'No Jobber job'}</span>
      </div>
    );
  if (!schedule) return <span className="text-muted-foreground text-xs">No Jobber job</span>;
  if (!schedule.scheduled)
    return (
      <span className="border-warning/50 bg-warning/15 text-warning rounded-full border px-1.5 text-xs leading-5 font-semibold whitespace-nowrap">
        Not scheduled
      </span>
    );
  const when = `${schedule.date ? formatScheduledDate(schedule.date) : EMPTY} · ${
    schedule.startAt ? businessTimeOfDay(schedule.startAt) : 'Anytime'
  }`;
  return (
    <div className="grid gap-0.5 text-xs">
      <span className={schedule.completed ? 'text-muted-foreground' : 'text-success font-medium'}>
        {schedule.completed ? `Done · ${when}` : `Scheduled · ${when}`}
      </span>
      <span className="text-muted-foreground">{schedule.team.length ? schedule.team.join(', ') : 'Nobody on it yet'}</span>
    </div>
  );
}

/**
 * Reads the notes and messages of the work orders already waiting, for whether
 * the work was done (2026-12-10). For those whose last hand-off came before the
 * reader; a work order sent since is read as it arrives. At most 100 a press,
 * a short AI reading each on the server, under its daily ceiling, and one
 * already read with the same text costs nothing, so a second press is free.
 */
function ReadNotesButton({ onDone }: { onDone: () => void }) {
  const allowed = usePermissions().has('inspections:assign');
  const read = useReadWaitingWorkOrderNotes();
  if (!allowed) return null;
  return (
    <Button
      disabled={read.isPending}
      onClick={() => {
        read.mutate(undefined, {
          onSuccess: (result) => {
            if (!result.checked) return void toast.success('No work orders are waiting.');
            toast.success(
              `Read ${result.checked} waiting work order${result.checked === 1 ? '' : 's'}: ${result.done} reported done.`,
              { description: result.done ? `Listed under “${FINISHED_FILTER}”, and out of Unscheduled.` : undefined },
            );
            if (result.done) onDone();
          },
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The reading did not finish.'),
        });
      }}
      size="sm"
      variant="outline"
    >
      <FileSearchIcon />
      {read.isPending ? 'Reading notes…' : 'Read notes of waiting work orders'}
    </Button>
  );
}

export default function WorkOrdersPage() {
  // `open`: only the work orders finished in the maintenance app whose Jobber job nobody completed (2026-12-08).
  // `un`: only those still to be done with nobody on them. `ms`: one maintenance status. `sort`: one of SORTS.
  const [state, setState] = useUrlState({ page: 1, q: '', open: '', un: '', ms: '', sort: '' });
  const finishedOnly = state.open === '1';
  const unscheduledOnly = state.un === '1';
  const sort = SORTS.find((option) => option.value === state.sort);
  /** What narrows and orders the list, as the list endpoint takes it: the page and the export ask the same. */
  const narrowing = {
    finishedNotInJobber: finishedOnly || undefined,
    unassignedOnly: unscheduledOnly || undefined,
    maintenanceStatus: state.ms || undefined,
    ...sort?.query,
  };
  // The choices of the status filter: one read of this app's own hand-offs as the page opens, kept five minutes.
  const statuses = useWorkOrderMaintenanceStatuses();
  const statusOptions = useMemo(() => {
    const options = (statuses.data ?? []).map((entry) => ({ value: entry.status, label: `${entry.status} (${entry.count})` }));
    // One chosen from a link, or that no work order is at any longer, is still shown as the choice.
    return state.ms && !options.some((option) => option.value.toLowerCase() === state.ms.toLowerCase())
      ? [{ value: state.ms, label: state.ms }, ...options]
      : options;
  }, [statuses.data, state.ms]);
  const [openId, setOpenId] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(state.q);
  const isSearchPending = state.q.trim() !== debouncedSearch.trim();

  const inspections = useInspections({
    page: state.page,
    pageSize: PAGE_SIZE,
    search: debouncedSearch || undefined,
    // The hand-offs and nothing else; newest first is the list's own order.
    source: 'WORK_ORDER',
    ...narrowing,
  });
  const rows = useMemo(() => inspections.data?.items ?? [], [inspections.data?.items]);
  const total = inspections.data?.total ?? 0;
  const searching = debouncedSearch.trim() !== '';
  const jobber = useConsoleShell() === 'jobber';

  /**
   * The list as a file, as on Properties and Tenants: the search in force,
   * every page of it rather than the twenty on screen.
   *
   * Read on the click from the same endpoint the list uses, 100 at a time —
   * our own database, nothing billed — and made into the file in the browser.
   */
  const exportList = async (format: ExportFormat) => {
    const rows = await fetchWorkOrdersForExport({ search: debouncedSearch, ...narrowing });
    if (format === 'csv') return downloadWorkOrdersCsv(rows);
    await downloadWorkOrdersPdf(rows, {
      title: WORK_ORDERS_TITLE,
      filters: [
        ...(searching ? [`Search: “${debouncedSearch.trim()}”`] : []),
        ...(finishedOnly ? [FINISHED_FILTER] : []),
        ...(unscheduledOnly ? [UNSCHEDULED_FILTER] : []),
        ...(state.ms ? [`Maintenance status: ${state.ms}`] : []),
        ...(sort ? [sort.label] : []),
      ],
      printedAt: new Date(),
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Work orders"
        actions={<WorkOrderMatchingActions />}
        description="Repair and pest-control work orders handed over by the maintenance app for the in-house crews."
      />

      <ListToolbar
        filters={
          <>
            <SelectFilter
              allLabel="All maintenance statuses"
              label="Maintenance status"
              onChange={(ms) => setState({ ms, page: 1 })}
              options={statusOptions}
              value={statusOptions.find((option) => option.value.toLowerCase() === state.ms.toLowerCase())?.value ?? ''}
            />
            <SelectFilter
              allLabel="Scheduled: latest first"
              label="Sort"
              onChange={(next) => setState({ sort: next, page: 1 })}
              options={SORTS.map(({ value, label }) => ({ value, label }))}
              value={sort?.value ?? ''}
            />
          </>
        }
        heading={finishedOnly ? FINISHED_FILTER : unscheduledOnly ? 'Unscheduled work orders' : 'All work orders'}
        onSearch={(q) => setState({ q, page: 1 })}
        pending={isSearchPending}
        resultLabel={total === 1 ? '1 work order' : `${total} work orders`}
        search={state.q}
        searchLabel="Search work orders"
        searchPlaceholder="Work order number or address"
      >
        {/* The work orders somebody finished and nobody closed in Jobber (the office, 2026-12-08). One read of
            this app's own list a press; nothing asks Jobber or the maintenance app. */}
        {/* Still to be done and nobody on them (2026-12-18): the Schedule's Unscheduled, as a list. */}
        <Button
          aria-pressed={unscheduledOnly}
          onClick={() => setState({ un: unscheduledOnly ? '' : '1', page: 1 })}
          size="sm"
          variant={unscheduledOnly ? 'default' : 'outline'}
        >
          {UNSCHEDULED_FILTER}
        </Button>
        <Button
          aria-pressed={finishedOnly}
          onClick={() => setState({ open: finishedOnly ? '' : '1', page: 1 })}
          size="sm"
          variant={finishedOnly ? 'default' : 'outline'}
        >
          {FINISHED_FILTER}
        </Button>
        <ReadNotesButton onDone={() => setState({ open: '1', page: 1 })} />
        {/* At the row's end in the classic shell; in the Jobber-style one the
            search field already takes the right-hand side. */}
        <ExportMenu
          className={jobber ? undefined : 'ml-auto'}
          disabled={inspections.isLoading || isSearchPending || inspections.isPlaceholderData || !total}
          onExport={exportList}
        />
      </ListToolbar>

      {inspections.isLoading ? (
        <DataTableSkeleton columns={columns} label="Loading work orders" rows={8} />
      ) : inspections.isError ? (
        <ErrorState error={inspections.error} retry={() => void inspections.refetch()} />
      ) : rows.length === 0 ? (
        finishedOnly ? (
          <EmptyState
            description="Every work order the maintenance app has as finished, or whose notes or messages say it is done, is completed in Jobber too, as far as the last sync read."
            icon={HammerIcon}
            title="Nothing finished is still open in Jobber"
          />
        ) : unscheduledOnly || state.ms ? (
          <EmptyState
            description="No work order matches what the list is narrowed to. Remove a filter to see more."
            icon={HammerIcon}
            title="No work orders match"
          />
        ) : searching ? (
          <EmptyState
            description="No handed-over work order has that number or address."
            icon={HammerIcon}
            title="No work orders match"
          />
        ) : (
          <EmptyState
            description="Work orders arrive from the maintenance app the moment one of the in-house crews is assigned, and are filed as Maintenance and Pest control visits. None has arrived yet."
            icon={HammerIcon}
            title="No work orders yet"
          />
        )
      ) : (
        <>
          <DataTable
            columns={columns}
            label="Work orders"
            // An emergency is red, so it is seen before the rest (the office, 2026-12-01).
            rowClassName={(row) => (row.workOrder?.emergency ? EMERGENCY_ROW : undefined)}
            rowOpen={(row) => () => setOpenId(row.id)}
            rowKey={(row) => row.id}
            rows={rows}
          />
          <Pagination
            onPage={(page) => setState({ page })}
            page={state.page}
            total={total}
            totalPages={inspections.data?.totalPages ?? 1}
          />
        </>
      )}

      {openId ? <WorkOrderDialog inspectionId={openId} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}
