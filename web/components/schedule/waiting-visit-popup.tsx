'use client';

import type { AdminInspection, JobberDayRow, WorkOrderSuggestion } from '@texasrenters/shared';
import { ClockIcon, EllipsisIcon, GripIcon, PlusIcon, SparklesIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import { toast } from 'sonner';

import { AssignmentDialog } from '@/components/assignment-dialog';
import { InspectionEditDialog } from '@/components/inspection-actions-dialogs';
import { MarkCompleteDialog } from '@/components/inspection-workflow';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PopoverContent } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { isWorkOrderVisit, WorkOrderDialog } from '@/components/work-order-dialog';
import { sentToJobberWords } from '@/lib/jobber-day';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { formatScheduledDate } from '@/lib/format';
import { typeTitle } from '@/lib/inspection-type-tone';
import { jobberClientHref, jobberJobHref } from '@/lib/jobber-jobs';
import { useAssignSuggestedWorkOrder, useInspection, useInspectionWorkOrder } from '@/lib/queries';
import { cn } from '@/lib/utils';

import { AppVisitEditDialog } from './app-visit-windows';
import { FindATimeDialog } from './find-a-time-dialog';
import { NOT_HERE_YET, useDragged } from './jobber-visit-popup';
import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX } from './popup-placement';
import { dayWords } from './suggestion-words';

/*
 * The popup of a visit waiting for somebody, and the windows it opens. It was
 * the Unscheduled panel's alone; the AI suggestions card opens the same one
 * (the office, 2026-12-17, with Jobber's visit popup: "make it modal the same
 * as like this"), so it stands here for both.
 */

/**
 * The windows a waiting visit's popup opens -- assign, the work order's
 * window, Edit, mark complete -- one at a time, and the ways to open each.
 * `windows` is rendered once by whoever holds the popups.
 */
export function useVisitWindows() {
  const [assigning, setAssigning] = useState<AdminInspection | null>(null);
  const [workOrderId, setWorkOrderId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  // Find a time (2026-12-22), for one waiting: the window a visit on the calendar has, opened on today
  // when the day it was booked for has gone by.
  const [finding, setFinding] = useState<AdminInspection | null>(null);
  // A visit scheduled later (2026-12-22) opens Jobber's Edit visit, where the tick is taken back -- not the job's Edit window.
  const [editingLater, setEditingLater] = useState<AdminInspection | null>(null);
  const windows = (
    <>
      {finding ? (
        <FindATimeDialog
          date={finding.scheduledAt.slice(0, 10)}
          onOpenChange={(open) => (open ? undefined : setFinding(null))}
          open
          row={waitingRow(finding)}
          startOn={finding.scheduledAt.slice(0, 10) < businessToday() ? businessToday() : finding.scheduledAt.slice(0, 10)}
        />
      ) : null}
      {assigning ? (
        <AssignmentDialog
          inspectionId={assigning.id}
          onClose={() => setAssigning(null)}
          subject={isWorkOrderVisit(assigning) ? 'work order' : 'inspection'}
        />
      ) : null}
      {workOrderId ? <WorkOrderDialog inspectionId={workOrderId} onClose={() => setWorkOrderId(null)} /> : null}
      {editingId ? <EditVisit inspectionId={editingId} onClose={() => setEditingId(null)} /> : null}
      {editingLater ? (
        <AppVisitEditDialog
          date={editingLater.scheduledAt.slice(0, 10)}
          onOpenChange={(open) => (open ? undefined : setEditingLater(null))}
          open
          person={editingLater.assignments?.find((assignment) => assignment.isCurrent)?.technician?.displayName ?? null}
          row={waitingRow(editingLater)}
        />
      ) : null}
      {completingId ? <MarkCompleteDialog inspectionId={completingId} onClose={() => setCompletingId(null)} /> : null}
    </>
  );
  return { assign: setAssigning, workOrder: setWorkOrderId, edit: setEditingId, editLater: setEditingLater, complete: setCompletingId, findTime: setFinding, windows };
}

/** A waiting visit as Find a time reads one: nobody on it, no hours, called what its card is called. */
const waitingRow = (inspection: AdminInspection): JobberDayRow => ({
  key: inspection.id,
  inspectionId: inspection.id,
  jobberVisitId: null,
  property: placeOf(inspection),
  inspectionType: inspection.inspectionType,
  status: inspection.status,
  // Nobody, but for a visit scheduled later (2026-12-22), which keeps whoever was on it.
  technicianId: inspection.assignments?.find((assignment) => assignment.isCurrent)?.technicianId ?? null,
  here: { startAt: null, technician: null, title: titleOf(inspection) },
  jobber: null,
  state: 'NOT_IN_JOBBER',
  differences: [],
  waitingToSend: false,
  importNote: null,
});

export const placeOf = (inspection: AdminInspection) =>
  `${inspection.propertywareBuilding?.name ?? 'Property snapshot'}${
    inspection.propertywareUnit?.name ? ` · ${inspection.propertywareUnit.name}` : ''
  }`;

/** A visit's name, as Jobber's cards have it: Jobber's own title, else the place, the work and its number. */
export const titleOf = (inspection: AdminInspection, workOrderNumber?: number | null) =>
  inspection.jobberVisitTitle?.trim() ||
  [
    placeOf(inspection),
    typeTitle(inspection.inspectionType),
    (workOrderNumber ?? inspection.workOrderNumber) ? `#${workOrderNumber ?? inspection.workOrderNumber}` : null,
  ]
    .filter(Boolean)
    .join(' - ');

/**
 * The matcher's suggestion in a work order's popup, and the button that acts
 * on it (the office, 2026-12-10: "what if we put the automated assign
 * technician here ... do it, but do not send the assigned to the jobber
 * first"). Asked about before it is done, and it says what it does: the
 * technician and the day, in this app, and nothing to Jobber.
 */
function SuggestedAssign({
  suggestion,
  canAssign,
  onDone,
}: {
  suggestion: WorkOrderSuggestion;
  canAssign: boolean;
  onDone: () => void;
}) {
  const assign = useAssignSuggestedWorkOrder();
  const [asking, setAsking] = useState(false);
  const who = suggestion.technician!.name;
  const day = formatScheduledDate(suggestion.suggestedDate);
  return (
    <section>
      <h3 className="font-semibold">Suggested</h3>
      <p className="mt-0.5">
        {who} · {day}
      </p>
      <p className="text-muted-foreground mt-0.5 text-xs">{dayWords(suggestion)}</p>
      {!canAssign ? null : asking ? (
        <div className="bg-muted mt-1.5 rounded-md px-2 py-1.5 text-xs">
          <p>
            Put {who} on it for {day}? They are told, and Jobber is sent the day and the technician.
          </p>
          <div className="mt-1.5 flex gap-1.5">
            <Button
              className="h-7 px-2 text-xs"
              disabled={assign.isPending}
              onClick={() =>
                assign.mutate(suggestion.inspectionId, {
                  onSuccess: (done) => {
                    toast.success(`${done.technician.name} is on it for ${formatScheduledDate(done.date)}`, {
                      description: sentToJobberWords(done.sentToJobber),
                    });
                    onDone();
                  },
                })
              }
              size="sm"
            >
              {assign.isPending ? 'Assigning…' : 'Assign'}
            </Button>
            <Button className="h-7 px-2 text-xs" disabled={assign.isPending} onClick={() => setAsking(false)} size="sm" variant="outline">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button className="mt-1.5 h-7 px-2 text-xs" onClick={() => setAsking(true)} size="sm" variant="outline">
          <SparklesIcon />
          Assign as suggested
        </Button>
      )}
      {assign.isError ? (
        <p className="text-destructive mt-1 text-xs" role="alert">
          {assign.error instanceof Error ? assign.error.message : 'It could not be assigned.'}
        </p>
      ) : null}
    </section>
  );
}

/** The job's Edit window. It needs the whole visit, which the list does not carry: read once as Edit is pressed. */
function EditVisit({ inspectionId, onClose }: { inspectionId: string; onClose: () => void }) {
  const visit = useInspection(inspectionId);
  return visit.data ? <InspectionEditDialog inspection={visit.data} onClose={onClose} /> : null;
}

/** The popup beside the panel, moved by its handle as Jobber's is. */
export function UnassignedPopover(props: Omit<Parameters<typeof UnassignedPopup>[0], 'onHandle'>) {
  const dragged = useDragged();
  return (
    <PopoverContent
      align="start"
      className="relative flex max-h-(--radix-popover-content-available-height) w-[300px] max-w-[calc(100vw-2rem)] flex-col p-0"
      collisionPadding={POPUP_EDGE_PX}
      side="left"
      style={{ left: dragged.offset.x, top: dragged.offset.y }}
    >
      <UnassignedPopup {...props} onHandle={dragged.onPointerDown} />
    </PopoverContent>
  );
}

/**
 * One unassigned visit's popup, laid out as Jobber's visit popup (the office,
 * 2026-12-08: "the pop up should be the same"): the handle and close, the
 * title and "Visit", Completed, Details, Team with its add, Location, Start,
 * and ··· / Find a time / Edit / Details.
 *
 * What each does here, on a visit that is this app's own:
 *  - Completed asks to mark it done outside the app, behind that window's own
 *    confirmation; it is never ticked by the click alone.
 *  - The property opens its Jobber client's page and "Job #" the Jobber job's,
 *    as Jobber's do; the property's page here where no client is known.
 *  - Team's + assigns, behind the existing assignment window.
 *  - Find a time is not in this app yet, and says so.
 *  - Edit is the job's Edit window: its day, priority and note.
 *  - Details is the work order's window for a work order and the Jobber job's
 *    page for an inspection. It is never the inspection page, which is under
 *    ··· by name -- and not offered for a work order at all.
 *
 * A work order's description is this app's stored copy of what the maintenance
 * app last sent, read once as its popup opens.
 */
function UnassignedPopup({
  inspection,
  onAssign,
  onClose,
  onComplete,
  onEdit,
  onFindTime,
  onHandle,
  onWorkOrder,
  suggestion = null,
  team = [],
}: {
  /** Who the matcher would send and on which day, when somebody can act on it; null otherwise. */
  suggestion?: WorkOrderSuggestion | null;
  /** Who Jobber has on its unscheduled visit; empty when it has nobody, or no such visit. */
  team?: string[];
  inspection: AdminInspection;
  onAssign: () => void;
  onClose: () => void;
  onComplete: () => void;
  onEdit: () => void;
  /** Find a time was pressed, by somebody who may change the visit and give it to a person. Without it, the popup says it is not here yet. */
  onFindTime?: () => void;
  onHandle: (event: ReactPointerEvent<HTMLElement>) => void;
  onWorkOrder: () => void;
}) {
  const { has } = usePermissions();
  const canAssign = has('inspections:assign');
  const workOrder = isWorkOrderVisit(inspection);
  const read = useInspectionWorkOrder(workOrder ? inspection.id : '');
  const wo = read.data;
  const [notice, setNotice] = useState(false);
  const building = inspection.propertywareBuilding;
  const location =
    wo?.address ??
    ([building?.addressLine1, [building?.city, building?.state].filter(Boolean).join(', ')].filter(Boolean).join(' / ') ||
      null);
  const link = 'text-primary underline underline-offset-2';

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex shrink-0 items-center justify-between px-3 pt-2">
        <button
          aria-label="Move"
          className="text-muted-foreground hover:text-heading cursor-grab touch-none rounded p-1 active:cursor-grabbing"
          onPointerDown={onHandle}
          type="button"
        >
          <GripIcon className="size-3.5" />
        </button>
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onClose} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3">
        <div>
          <p className="text-heading leading-snug font-semibold">{titleOf(inspection, wo?.number)}</p>
          <p className="text-muted-foreground text-xs">Visit</p>
        </div>
        <label className={cn('flex w-fit items-center gap-2', has('inspections:finalize') ? 'cursor-pointer' : 'opacity-60')}>
          {/* Never ticked here: the window it opens does the marking, and the visit then leaves the list. */}
          <Checkbox checked={false} disabled={!has('inspections:finalize')} onCheckedChange={onComplete} />
          Completed
        </label>
        <section>
          <h3 className="font-semibold">Details</h3>
          <p className="mt-0.5">
            {inspection.jobberClientId ? (
              <Link className={link} href={jobberClientHref(inspection.jobberClientId)}>
                {placeOf(inspection)}
              </Link>
            ) : building ? (
              <Link className={link} href={`/properties/${building.id}`}>
                {placeOf(inspection)}
              </Link>
            ) : (
              <span>{placeOf(inspection)}</span>
            )}
            {inspection.jobberJobNumber ? (
              <>
                {' - '}
                {inspection.jobberJobId ? (
                  <Link className={link} href={jobberJobHref(inspection.jobberJobId)}>
                    Job #{inspection.jobberJobNumber}
                  </Link>
                ) : (
                  <span>Job #{inspection.jobberJobNumber}</span>
                )}
              </>
            ) : inspection.jobberJobId ? (
              // Its Jobber job, not numbered here yet: one made since this app last read Jobber's jobs.
              <>
                {' - '}
                <Link className={link} href={jobberJobHref(inspection.jobberJobId)}>
                  Jobber job
                </Link>
              </>
            ) : inspection.job ? (
              <>
                {' - '}
                <Link className={link} href={`/jobs/${inspection.job.id}`}>
                  Job {inspection.job.number}
                </Link>
              </>
            ) : null}
          </p>
          {/* Cut short as Jobber's is; the whole of it is under Details. */}
          {workOrder && read.isLoading ? <Skeleton className="mt-1 h-10 w-full" /> : null}
          {wo?.description ? (
            <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">{wo.description}</p>
          ) : null}
        </section>
        <section>
          <h3 className="font-semibold">Team</h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {canAssign ? (
              <button
                aria-label="Add a technician"
                className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border"
                onClick={onAssign}
                type="button"
              >
                <PlusIcon className="size-4" />
              </button>
            ) : null}
            {(team.length ? team : [null]).map((name) => (
              <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5" key={name ?? 'nobody'}>
                <PersonDisc name={name} />
                <span className="truncate">{name ?? 'Unassigned'}</span>
              </span>
            ))}
          </div>
          {team.length ? <p className="text-muted-foreground mt-1 text-xs">In Jobber. Nobody is on it in this app yet.</p> : null}
        </section>
        {suggestion ? <SuggestedAssign canAssign={canAssign} onDone={onClose} suggestion={suggestion} /> : null}
        {location ? (
          <section>
            <h3 className="font-semibold">Location</h3>
            <p className="mt-0.5">{location}</p>
          </section>
        ) : null}
        <section>
          <h3 className="font-semibold">Start</h3>
          <p className="mt-0.5">{formatScheduledDate(inspection.scheduledAt)}</p>
          <p>Anytime</p>
        </section>
      </div>
      {notice ? (
        <p className="bg-muted mx-3 mb-2 shrink-0 rounded-md px-3 py-2 text-xs" role="status">
          {NOT_HERE_YET}
        </p>
      ) : null}
      {/* Jobber's four, in the popup's 300px. */}
      <div className="flex shrink-0 items-center gap-1 px-3 pb-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label="More" className="text-primary has-[>svg]:px-1.5" size="sm" variant="ghost">
              <EllipsisIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {canAssign ? <DropdownMenuItem onSelect={onAssign}>Assign a technician</DropdownMenuItem> : null}
            {workOrder ? (
              <DropdownMenuItem asChild>
                <Link href={`/inspections/${inspection.id}`}>Open the work order’s page</Link>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem asChild>
                <Link href={`/inspections/${inspection.id}`}>Open inspection</Link>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button className="min-w-0 flex-1 shrink has-[>svg]:px-2" onClick={onFindTime && canAssign && has('inspections:manage') ? onFindTime : () => setNotice(true)} size="sm" variant="outline">
          <ClockIcon className="size-4" />
          <span className="truncate">Find a time</span>
        </Button>
        {has('inspections:manage') ? (
          <Button className="px-2.5" onClick={onEdit} size="sm" variant="outline">
            Edit
          </Button>
        ) : null}
        {workOrder ? (
          <Button className="px-2.5" onClick={onWorkOrder} size="sm">
            Details
          </Button>
        ) : inspection.jobberJobId ? (
          <Button asChild className="px-2.5" size="sm">
            <Link href={jobberJobHref(inspection.jobberJobId)}>Details</Link>
          </Button>
        ) : (
          // An inspection Jobber has no job for has nowhere else to go, and the button says where it goes.
          <Button asChild className="px-2.5" size="sm">
            <Link href={`/inspections/${inspection.id}`}>Open inspection</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
