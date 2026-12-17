'use client';

import {
  completedWithNothingFromApp,
  isFinishedStatus,
  isWorkedVisit,
  titleForInspectionType,
  visitStateOf,
} from '@texasrenters/shared';
import { MoreHorizontalIcon, PencilIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Suspense, useState } from 'react';

import { AreaEvidenceWorkspace } from '@/components/area-evidence/AreaEvidenceWorkspace';
import { JobAutoLabor } from '@/components/jobs/job-auto-labor';
import { JobView } from '@/components/jobs/jobber-job-view';
import { ReportDetailsCard, ReportDetailsDialog } from '@/components/report-details-card';
import { AssignmentDialog } from '@/components/assignment-dialog';
import { DataTable, DataTableSkeleton, type Column } from '@/components/data-table';
import { InspectionDeleteDialog } from '@/components/inspection-delete-dialog';
import {
  InspectionCancelDialog,
  InspectionEditDialog,
  InspectionUnassignDialog,
} from '@/components/inspection-actions-dialogs';
import { InspectionTabs } from '@/components/inspection-tabs';
import { MarkCompleteDialog } from '@/components/inspection-workflow';
import { JobHeadline } from '@/components/job-headline';
import { JobKeyFacts } from '@/components/job-key-facts';
import { JobNotes } from '@/components/job-notes';
import { EvidenceRequestsCard } from '@/components/evidence-request/evidence-requests-card';
import { RequestEvidenceDialog } from '@/components/evidence-request/request-evidence-dialog';
import { MoveInReportButtons, OpenReportButton } from '@/components/open-report-button';
import { Pagination } from '@/components/pagination';
import { Panel } from '@/components/panel';
import { InvoicesCard } from '@/components/invoices/invoice-parts';
import { ReportShareDialog } from '@/components/report-share-dialog';
import { ErrorState, PageSkeleton } from '@/components/states';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { VisitCard } from '@/components/visit-card';
import { VisitInstructionsDialog } from '@/components/visit-instructions-dialog';
import { isWorkOrderVisit, WorkOrderSummary, WorkOrderTabs } from '@/components/work-order-dialog';
import { usePermissions } from '@/lib/auth';
import { EMPTY, formatDateTime, humanize } from '@/lib/format';
import { typeTitle, typeTone } from '@/lib/inspection-type-tone';
import { jobKeyFacts } from '@/lib/job-facts';
import { useInvoices } from '@/lib/invoice-queries';
import { instructionsCanBeEdited, NOTHING_FROM_APP_WORDS, openWorkWords, reviewComesFirst } from '@/lib/job-page';
import {
  useAreaEvidenceSummary,
  useAssignments,
  useInspection,
  useInspectionAudit,
  useInspectionFindings,
  useInspectionOnFile,
  useInspectionWorkOrder,
} from '@/lib/queries';
import { businessToday } from '@/lib/clock';
import { jobOfInspection } from '@/lib/inspection-job';
import { useJobberJob } from '@/lib/jobber-jobs';
import { reschedulesHref } from '@/lib/reschedule-queries';
import { useUrlState } from '@/lib/url-state';
import { cn } from '@/lib/utils';

type AssignmentRow = NonNullable<ReturnType<typeof useAssignments>['data']>['items'][number];

const ASSIGNMENT_COLUMNS: Array<Column<AssignmentRow>> = [
  {
    key: 'technician',
    header: 'Technician',
    primary: true,
    cell: (row) => row.technician?.displayName ?? row.technicianId ?? EMPTY,
  },
  {
    key: 'assignedBy',
    header: 'Assigned by',
    hideBelow: 'md',
    cell: (row) => row.assignedBy?.displayName ?? row.assignedById ?? EMPTY,
  },
  { key: 'assigned', header: 'Assigned', cell: (row) => formatDateTime(row.assignedAt) },
  { key: 'ended', header: 'Ended', hideBelow: 'lg', cell: (row) => formatDateTime(row.endedAt) },
  {
    key: 'status',
    header: 'Status',
    cell: (row) => <StatusBadge value={row.isCurrent ? 'CURRENT' : row.status} />,
  },
  {
    key: 'reason',
    header: 'Reason',
    hideBelow: 'xl',
    cell: (row) => <span className="text-muted-foreground">{row.reason ?? EMPTY}</span>,
  },
];

function InspectionDetail() {
  const id = useParams<{ inspectionId: string }>().inspectionId;
  const permissions = usePermissions();
  const inspection = useInspection(id);
  /**
   * A repair or pest-control work order the maintenance app handed over is kept
   * as a visit, and every list, card and notice that links to a visit links
   * here -- some forty of them. So this page tells the two apart itself (the
   * office, 2026-12-08: "the system should differentiate between maintenance,
   * tbp, inspection"): a work order is shown as one -- what is broken, the
   * estimate, the approval, the notes -- and never as rooms to walk. Its copy
   * is this app's own, read once; nothing is read for an inspection.
   */
  const workOrderVisit = isWorkOrderVisit(inspection.data ?? {});
  const workOrderRead = useInspectionWorkOrder(workOrderVisit ? id : '');
  // The tenant and the way in this app holds for the property, for an inspection and a work order alike (2026-12-17).
  const onFile = useInspectionOnFile(id);
  /**
   * The page is laid out as Jobber's job page, whatever the job is (the office,
   * 2026-12-15: "why job always go to inspection detail, can we just make all
   * the same layout as jobber? ... inspection or not"). A visit on a Jobber job
   * is framed with Jobber's copy of that job -- the one read the job's own page
   * makes, kept five minutes and capped a day by the server -- and any other,
   * or one Jobber could not be read for, with this app's own record.
   */
  const jobberJob = useJobberJob(inspection.data?.jobberJobId ?? '');
  const [state, setState] = useUrlState({ assignmentPage: 1, auditPage: 1 });
  const assignments = useAssignments({
    inspectionId: id,
    includeUnassigned: false,
    // This panel is the assignment *history*, so it wants the superseded rows
    // the work lists deliberately hide — who held this inspection before, and
    // when it changed hands.
    includeSuperseded: true,
    page: state.assignmentPage,
    pageSize: 20,
  });
  const audit = useInspectionAudit(id, state.auditPage);
  const [assigning, setAssigning] = useState(false);
  const [changingTechnician, setChangingTechnician] = useState(false);
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [unassigning, setUnassigning] = useState(false);
  const [markingComplete, setMarkingComplete] = useState(false);
  const [requestingEvidence, setRequestingEvidence] = useState(false);
  const [sharing, setSharing] = useState(false);
  /** The report title or date the office pressed the pencil beside (2026-12-15). */
  const [reportField, setReportField] = useState<'title' | 'date' | null>(null);
  /** The pencil beside the visit's instructions was pressed (2026-12-17). */
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Defects only: room condition summaries are context, never a decision.
  const pendingFindings = useInspectionFindings(
    id,
    1,
    'PENDING_REVIEW',
    'DEFECTS',
    permissions.has('findings:read'),
  );
  // The same read the Areas card makes, for the review summary's count.
  const areaSummary = useAreaEvidenceSummary(id);
  // The same read the Invoices card makes (one request for both): whether this job has one already.
  const visitInvoices = useInvoices({ inspectionId: id, pageSize: 5 }, permissions.has('invoices:read'));

  if (inspection.isError)
    return <ErrorState error={inspection.error} retry={() => void inspection.refetch()} />;
  /**
   * `!inspection.data`, not `isLoading`.
   *
   * `isLoading` is only true on the *first* fetch, so it is false in every state
   * where the cache has been emptied under a mounted page — a delete removing
   * the query, a mutation patching it, an invalidation racing a navigation.
   * `inspection.data!` asserted those away and turned each one into a crash
   * rather than a frame of skeleton.
   */
  if (!inspection.data) return <PageSkeleton cards={3} />;

  const item = inspection.data;
  /**
   * Defensive `?? []`.
   *
   * A mutation response merged into this cache entry is a *projection* — the
   * unassign endpoint returns an assignment, not an inspection — and the
   * merge in `patchEntityInQueries` can leave a partially-shaped record in the
   * cache between the patch and the refetch that follows it. Reading `.find`
   * off that directly is what threw "Cannot read properties of undefined".
   */
  const current = (item.assignments ?? []).find((assignment) => assignment.isCurrent);
  // The queue opens searched for this visit's property, on whichever list it is.
  const address = item.propertywareBuilding?.addressLine1 ?? item.propertywareBuilding?.name ?? null;
  /**
   * The visit is over: submitted, or cancelled.
   *
   * Submitted is done (the office, 2026-10-05). Nobody finalizes: the
   * technician's submission ends the visit -- Jobber is told, their paid time
   * stops -- and what is left is the office's review of the findings, which this
   * page is for. So scheduling, assigning and editing the visit stop there, as
   * they used to stop only at a finalize that no longer comes. Reviewing does not.
   */
  const visitOver = isFinishedStatus(item.status) || item.status === 'CANCELLED';
  /**
   * The move-in a move-out is compared against, as the comparison and the AI
   * both choose it. The link written at creation is only the fallback for the
   * other types: on a move-out it said "No move-in baseline is linked" while
   * the comparison was reading a move-in all along (5819 Flower Gate Dr).
   */
  const baseline =
    item.inspectionType === 'MOVE_OUT' && item.comparisonBaseline !== undefined
      ? item.comparisonBaseline
      : item.baselineInspection;
  // Only the types compared against a move-in: a move-in is the record, and an
  // HVAC visit is not compared with anything.
  const comparesToMoveIn =
    item.inspectionType === 'MOVE_OUT' ||
    item.inspectionType === 'OCCUPIED' ||
    item.inspectionType === 'BACK_TO_MARKET';
  const showsFindings = permissions.has('findings:read');
  const visitState = visitStateOf(item);
  /**
   * The key information, under the title on every job (the office,
   * 2026-11-17). It took the place of the three review figures, which only a
   * walked job had, and of the Visit card's own four facts, which on a
   * finished job sat a screen and a half down.
   */
  const facts = jobKeyFacts({
    inspection: item,
    technicianName: current?.technician?.displayName ?? null,
    baseline: comparesToMoveIn ? baseline : undefined,
    // A work order has no rooms to inspect or review, whatever layout its property carries.
    areas: workOrderVisit
      ? null
      : areaSummary.data
        ? { reviewed: areaSummary.data.totals.areasReviewed, total: areaSummary.data.totals.areas }
        : null,
    pendingFindings: showsFindings && pendingFindings.data ? pendingFindings.data.total : null,
  });
  /**
   * Deletion is deliberately *not* gated on the visit being over, unlike
   * everything else in this menu: deleting removes the record outright, which
   * is a different act -- and the permission is the gate on it.
   */
  const canDelete = permissions.has('inspections:delete');
  const canEditOrAssign =
    !visitOver &&
    (permissions.has('inspections:manage') || (current && permissions.has('inspections:assign')));
  // For a walkthrough done outside this app, with nothing here to submit; see
  // `MarkCompleteDialog`. Before a submission only, like the server's rule.
  const canMarkComplete =
    (item.status === 'SCHEDULED' || item.status === 'IN_PROGRESS') &&
    permissions.has('inspections:finalize');
  /**
   * Asking the technician for more evidence, once there is a walkthrough to
   * have read (the office, 2026-12-12: ask "even if the ... inspection is
   * completed", for the photos a report turns out to be missing). It no longer
   * sends the job back, which is why it could return; see `RequestEvidenceDialog`.
   */
  const canRequestEvidence =
    reviewComesFirst(item) &&
    item.status !== 'CANCELLED' &&
    !workOrderVisit &&
    permissions.has('inspections:manage');
  const canUseMenu = canDelete || canEditOrAssign || canMarkComplete || canRequestEvidence;
  const canEditJob = !visitOver && permissions.has('inspections:manage');
  /**
   * Who did a finished visit, corrected (the office, 2026-11-25). Reassigning
   * stops when the visit is over, but the record of who did it can be wrong --
   * a visit Jobber completed still names whoever it was booked for.
   */
  const canChangeDoneTechnician = isFinishedStatus(item.status) && permissions.has('inspections:assign');
  // A report has a title and a date; a work order prints neither (2026-12-15).
  const canEditReport = !workOrderVisit && permissions.has('inspections:manage');
  // Its instructions at any stage, every job and work order alike (2026-12-17); see `instructionsCanBeEdited`.
  const canEditInstructions = permissions.has('inspections:manage') && instructionsCanBeEdited(item);
  /** The other inspection on the same Jobber visit, which changes with this one. */
  const bookedWith = item.jobberCompanionOf ?? item.jobberCompanions?.[0] ?? null;

  /** Nothing to review until it has been walked; see `reviewComesFirst`. */
  const reviewing = reviewComesFirst(item);
  const visit = (
      <VisitCard
        key="visit"
        action={
          canEditJob ? (
            <Button onClick={() => setEditing(true)} size="sm" variant="outline">
              Edit job
            </Button>
          ) : null
        }
        facts={false}
        inspection={item}
        // What the technician was sent to do stays readable after the visit:
        // the office reads it against what was done (2026-11-17).
        instructionsOpen
        onEditInstructions={canEditInstructions ? () => setEditingInstructions(true) : undefined}
        onFile={onFile.data}
        rescheduleHref={permissions.hasAny('inspections:manage', 'planning:publish') ? reschedulesHref(address) : undefined}
        technicianName={current?.technician?.displayName ?? null}
      />
  );
  /*
   * Area-first: recordings, photos, condition summaries and findings are read
   * through the area they belong to rather than through four page-wide,
   * media-type-first sections.
   *
   * The comparison has its own page: the "Move-in comparison" tab. Three cards
   * used to follow the areas, and are gone (the office, 2026-10-05): "Charges &
   * pet review" (no charge had ever been recorded on any of 326 inspections with
   * evidence), "Report closing notes" (filled on 8 of 1,615, all HVAC, where the
   * technician writes them in the app) and "Finalization & follow-up" with its
   * sticky "Finalize inspection" bar -- the office does not finalize, and its
   * reopen and request-more-evidence both sent the job back to the technician,
   * marking the Jobber visit incomplete and restarting their paid time. Marking
   * a job done survives in the More menu, and asking for more evidence came
   * back there on 2026-12-12, once it no longer sent the job back.
   */
  const technicianName = current?.technician?.displayName ?? null;
  const areas = workOrderVisit ? (
    // The work order, where an inspection has its rooms: the same summary and tabs as the work order window.
    <section aria-label="Work order" className="bg-card mt-4 overflow-hidden rounded-xl border" key="work-order">
      {workOrderRead.isLoading ? (
        <div className="p-6">
          <PageSkeleton cards={1} />
        </div>
      ) : (
        <>
          {workOrderRead.data ? (
            <div className="grid gap-3 border-b p-6 pb-4">
              <WorkOrderSummary technician={technicianName} visit={item} workOrder={workOrderRead.data} />
            </div>
          ) : null}
          <WorkOrderTabs technician={technicianName} visit={item} workOrder={workOrderRead.data} />
        </>
      )}
    </section>
  ) : (
    <div className="mt-4 grid gap-4" key="areas">
      {/* What the office asked the technician to go back for, when it has. */}
      <EvidenceRequestsCard canManage={permissions.has('inspections:manage')} inspectionId={id} />
      <AreaEvidenceWorkspace inspectionId={id} />
    </div>
  );

  /** What kind of job it is: "Move-in inspection", "Maintenance work order". */
  const kind = `${typeTitle(item.inspectionType)} ${workOrderVisit ? 'work order' : 'inspection'}`;
  // Jobber's job title says the kind this is here (2026-12-17): "Zone 2 - Move in inspection" made a
  // move-out heads its page "Zone 2 - Move out inspection" before Jobber's own copy is renamed.
  const job = jobberJob.data
    ? { ...jobberJob.data, title: titleForInspectionType(jobberJob.data.title, item.inspectionType) }
    : jobOfInspection(item, { kind, technician: technicianName, today: businessToday() });

  return (
    <>
      <JobView
        actions={
          <>
            {/* The one thing to do next is the main button, as Jobber's "Show
                Late Visit": assigning while nobody is on a visit to come, sharing
                once it has been walked. Before that there is no report to share. */}
            {!visitOver && permissions.has('inspections:assign') ? (
              <Button onClick={() => setAssigning(true)} variant={current ? 'outline' : 'default'}>
                {current ? 'Reassign' : 'Assign technician'}
              </Button>
            ) : null}
            {/* Sharing is the rarer act and goes out to an owner or a tenant;
                opening the report is what the office does on every job, so
                that is the filled button (2026-11-17). */}
            {reviewing && permissions.has('reports:share') ? (
              <Button onClick={() => setSharing(true)} variant="outline">
                Share report
              </Button>
            ) : null}
            {/* A move-in has two: the owner's, and the office's (2026-12-12). */}
            {reviewing ? (
              item.inspectionType === 'MOVE_IN' ? (
                <MoveInReportButtons inspectionId={id} />
              ) : (
                <OpenReportButton inspectionId={id} primary />
              )
            ) : null}
            {canUseMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button aria-label="More actions" size="icon" variant="outline">
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  {canRequestEvidence ? (
                    <DropdownMenuItem onSelect={() => setRequestingEvidence(true)}>
                      Request more evidence…
                    </DropdownMenuItem>
                  ) : null}
                  {canEditOrAssign && current && permissions.has('inspections:assign') ? (
                    <DropdownMenuItem onSelect={() => setUnassigning(true)}>
                      Unassign technician
                    </DropdownMenuItem>
                  ) : null}
                  {canMarkComplete ? (
                    <DropdownMenuItem onSelect={() => setMarkingComplete(true)}>
                      Mark done outside the app…
                    </DropdownMenuItem>
                  ) : null}
                  {canEditOrAssign && permissions.has('inspections:manage') ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => setCancelling(true)} variant="destructive">
                        {workOrderVisit ? 'Cancel work order' : 'Cancel inspection'}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  {canDelete ? (
                    <>
                      {canEditOrAssign || canMarkComplete ? <DropdownMenuSeparator /> : null}
                      {/* Last, and separated: cancelling is the reversible way
                          to close an inspection, so it stays the neighbour a
                          misfire lands on rather than this. */}
                      <DropdownMenuItem onSelect={() => setDeleting(true)} variant="destructive">
                        Delete permanently…
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
        badges={
          <>
            {/* Where the visit stands first -- Complete, Partially complete,
                Could not get in -- as the list says it; then, on a walked job,
                where the office's review of it stands. */}
            <StatusBadge value={visitState} />
            {isWorkedVisit(visitState) && item.status !== 'TECHNICIAN_SUBMITTED' && item.status !== 'COMPLETED' ? (
              <StatusBadge value={item.status} />
            ) : null}
            {/* Priority only when it is an exception, as on the list
                (console-development). What the job is reads under the address. */}
            {item.priority && item.priority !== 'STANDARD' ? <StatusBadge value={item.priority} /> : null}
          </>
        }
        // Who was at the property on the job's days, from where their phones were (2026-12-15).
        labor={<JobAutoLabor inspectionId={id} />}
        billing={
          // The report's title and date first (2026-12-15), then the invoices.
          <div className="grid gap-4">
            {workOrderVisit ? null : <ReportDetailsCard inspection={item} />}
            {/* Its Generate invoice is under the total, at the side (2026-12-17). */}
            <InvoicesCard inspectionId={id} />
          </div>
        }
        // Any job and any work order, at any stage (the office, 2026-12-17: "any job, any stage"), under the total.
        invoiceStarts={[
          {
            key: id,
            href: `/invoices/new?inspection=${encodeURIComponent(id)}`,
            // A job invoiced already takes another only on purpose (2026-11-13); the form asks again.
            label: visitInvoices.data?.items.length ? 'Generate another invoice' : 'Generate invoice',
          },
        ]}
        // The property's own page here: the client is the property once Jobber is gone.
        clientHref={item.propertywareBuilding ? `/properties/${item.propertywareBuilding.id}` : undefined}
        // The Visit card below prints what the technician was sent to do.
        hideInstructions
        job={job}
        notes={<JobNotes className="" inspection={item} />}
        source={jobberJob.data ? 'jobber' : 'app'}
      >
        <div>
          {/* What kind of job it is, and its report's title: Jobber's page has neither. Not said twice
              for a job with no title of its own, whose heading is already its kind. */}
          {job.title === kind ? null : (
            <p className={cn('text-xs font-semibold tracking-wide uppercase', typeTone(item.inspectionType).text)}>{kind}</p>
          )}
          <JobHeadline item={item} onEditTitle={canEditReport ? () => setReportField('title') : undefined} />
          <InspectionTabs active="overview" inspectionId={id} inspectionType={item.inspectionType} />

        <JobKeyFacts
          actions={{
            ...(canChangeDoneTechnician
              ? {
                  technician: (
                    <Button
                      aria-label="Change technician"
                      className="h-auto p-0 text-xs"
                      onClick={() => setChangingTechnician(true)}
                      variant="link"
                    >
                      Change
                    </Button>
                  ),
                }
              : {}),
            // A pencil beside the date it changes: the report's (2026-12-15).
            ...(canEditReport
              ? {
                  date: (
                    <Button
                      aria-label="Change the date"
                      className="text-muted-foreground hover:text-foreground -my-1 size-6"
                      onClick={() => setReportField('date')}
                      size="icon"
                      variant="ghost"
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                  ),
                }
              : {}),
          }}
          className="mt-3"
          facts={facts}
        />
        {reportField ? (
          <ReportDetailsDialog field={reportField} inspection={item} onClose={() => setReportField(null)} />
        ) : null}

        {/* A service still owed is said in the Visit card just below, with the
            technician's reason; this is for the other inspection on the visit. */}
        {visitState === 'PARTIALLY_COMPLETE' && !item.openWork?.services.length ? (
          <Alert className="mt-3" variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>{openWorkWords(item.openWork)}</AlertTitle>
            <AlertDescription>
              This visit stays Partially complete until that is done on a return visit, or the
              office takes it off the job in Reschedules.
              {permissions.hasAny('inspections:manage', 'planning:publish') ? (
                <Link className="text-foreground mt-1 block font-medium underline underline-offset-4" href={reschedulesHref(address)}>
                  Open Reschedules
                </Link>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Closed in Jobber with nothing from the app (2026-12-02): the report
            the office opens would be empty, and this says why before they do. */}
        {completedWithNothingFromApp(item) ? (
          <Alert className="mt-3" variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>Completed in Jobber, nothing from the app</AlertTitle>
            <AlertDescription>{NOTHING_FROM_APP_WORDS}</AlertDescription>
          </Alert>
        ) : null}

        <div className="mt-3 empty:hidden">
          {/*
            A move-out with nothing to compare against.

            `ComparisonService.generate` refuses this outright with
            MOVE_IN_BASELINE_NOT_FOUND, so the report this inspection exists to
            produce cannot be written. Said here, on the record somebody opens to
            work it -- true of a scheduled move-out as much as a walked one, and it
            is the scheduled ones that are still fixable.
          */}
          {item.baselineMissing ? (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertTitle>No move-in to compare against</AlertTitle>
              <AlertDescription>
                This property has no move-in inspection before this date for the same unit and
                lease, so the move-in comparison cannot be generated. Import the move-in report if
                the walkthrough was done outside this app, or record the move-in first.
              </AlertDescription>
            </Alert>
          ) : null}
        </div>


        {/* The Jobber-style layout keeps the notes in the side panel, beside the
            work, where they used to be a scroll below it (the office, 2026-11-09). */}
        {/* What the visit was for and what was done on it, then the rooms. Until
            2026-11-17 a walked job led with the rooms and kept the visit a
            screen and a half down. */}
        {[visit, areas]}
        </div>
      </JobView>

      {/* Assignment history and activity are reference material, not the task.
          Collapsed by default so they stop competing with the review workspace
          for attention; `open` on a details element keeps them one click away
          and keyboard-reachable without any custom disclosure logic. */}
      <div className="mt-4">
        <details className="group">
          <summary className="bg-card hover:bg-accent flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm font-medium select-none">
            History
            <span className="text-muted-foreground font-normal">Assignments and activity</span>
          </summary>

          {/* Panels, each one surface: the Card around a table and an empty
              state that each brought their own border drew two boxes, one
              inside the other (console-development). */}
          <div className="mt-4 grid items-start gap-4 xl:grid-cols-2">
            <Panel title="Assignment history">
              {assignments.isLoading ? (
                <DataTableSkeleton
                  className="rounded-none border-0"
                  columns={ASSIGNMENT_COLUMNS}
                  label="Loading assignment history"
                  rows={3}
                />
              ) : assignments.isError ? (
                <ErrorState
                  className="rounded-none border-0"
                  error={assignments.error}
                  retry={() => void assignments.refetch()}
                />
              ) : assignments.data?.items.length ? (
                <>
                  <DataTable
                    className="rounded-none border-0"
                    columns={ASSIGNMENT_COLUMNS}
                    label="Inspection assignment history"
                    rowKey={(row) => row.id}
                    rows={assignments.data.items}
                  />
                  {assignments.data.totalPages > 1 ? (
                    <div className="border-t px-4 pb-3">
                      <Pagination
                        onPage={(assignmentPage) => setState({ assignmentPage })}
                        page={state.assignmentPage}
                        total={assignments.data.total}
                        totalPages={assignments.data.totalPages}
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground px-4 py-6 text-center text-sm">
                  No assignment history has been recorded.
                </p>
              )}
            </Panel>

            <Panel title="Recent activity">
              {audit.isLoading ? (
                <div className="p-3">
                  <PageSkeleton cards={1} />
                </div>
              ) : audit.isError ? (
                <ErrorState
                  className="rounded-none border-0"
                  error={audit.error}
                  retry={() => void audit.refetch()}
                />
              ) : audit.data?.items.length ? (
                <>
                  <ol className="divide-y">
                    {audit.data.items.map((event) => (
                      <li className="flex items-start justify-between gap-3 px-4 py-2.5" key={event.id}>
                        {/* What, to what, and who: "Finding approved · Leak
                            under the sink -- Ernie". The time alone could not
                            say who approved a finding or reviewed an area. */}
                        <span className="grid min-w-0 gap-0.5">
                          <span className="text-sm font-medium">{humanize(event.action)}</span>
                          {event.detail ? (
                            <span className="text-muted-foreground truncate text-xs">
                              {event.detail}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-muted-foreground shrink-0 text-right text-xs">
                          {event.actorName ? (
                            <span className="text-foreground block">{event.actorName}</span>
                          ) : null}
                          {formatDateTime(event.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ol>
                  {audit.data.totalPages > 1 ? (
                    <div className="border-t px-4 pb-3">
                      <Pagination
                        onPage={(auditPage) => setState({ auditPage })}
                        page={state.auditPage}
                        total={audit.data.total}
                        totalPages={audit.data.totalPages}
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground px-4 py-6 text-center text-sm">
                  No audit activity has been recorded.
                </p>
              )}
            </Panel>
          </div>
        </details>
      </div>

      {assigning ? (
        <AssignmentDialog
          current={current}
          inspectionId={id}
          onClose={() => setAssigning(false)}
          subject={workOrderVisit ? 'work order' : 'inspection'}
        />
      ) : null}
      {changingTechnician ? (
        <AssignmentDialog
          afterVisit
          bookedWith={bookedWith ? typeTitle(bookedWith.inspectionType) : null}
          current={current}
          inspectionId={id}
          onClose={() => setChangingTechnician(false)}
        />
      ) : null}
      {editing ? (
        <InspectionEditDialog inspection={item} onClose={() => setEditing(false)} />
      ) : null}
      {cancelling ? (
        <InspectionCancelDialog inspectionId={id} onClose={() => setCancelling(false)} />
      ) : null}
      {unassigning ? (
        <InspectionUnassignDialog inspectionId={id} onClose={() => setUnassigning(false)} />
      ) : null}
      {markingComplete ? (
        <MarkCompleteDialog inspectionId={id} onClose={() => setMarkingComplete(false)} />
      ) : null}
      {requestingEvidence ? (
        <RequestEvidenceDialog
          inspectionId={id}
          onClose={() => setRequestingEvidence(false)}
          technicianName={technicianName}
        />
      ) : null}
      {sharing ? <ReportShareDialog inspectionId={id} onClose={() => setSharing(false)} /> : null}
      {editingInstructions ? (
        <VisitInstructionsDialog inspection={item} onClose={() => setEditingInstructions(false)} />
      ) : null}
      {deleting ? (
        <InspectionDeleteDialog
          inspection={{
            id: item.id,
            name: item.propertywareBuilding?.name ?? 'Inspection',
            unitName: item.propertywareUnit?.name,
            finalized: Boolean(item.finalizedAt),
          }}
          onClose={() => setDeleting(false)}
          // This page is about the record that just disappeared.
          redirectTo="/inspections"
        />
      ) : null}
    </>
  );
}

/** The review figures' columns, by how many figures there are: whole rows only. */
export default function InspectionDetailPage() {
  // `useUrlState` and the evidence workspace both read `useSearchParams`, which
  // needs a Suspense boundary or the whole segment opts out of prerendering.
  return (
    <Suspense fallback={<PageSkeleton cards={3} />}>
      <InspectionDetail />
    </Suspense>
  );
}
