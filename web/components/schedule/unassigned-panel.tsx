'use client';

import type { AdminInspection, JobberUnscheduledVisit, WorkOrderSuggestion } from '@texasrenters/shared';
import { ClockIcon, EllipsisIcon, GripIcon, PlusIcon, SparklesIcon, UserRoundXIcon, XIcon } from 'lucide-react';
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { isWorkOrderVisit, WorkOrderDialog } from '@/components/work-order-dialog';
import { usePermissions } from '@/lib/auth';
import { formatScheduledDate } from '@/lib/format';
import { typeTitle, typeTone } from '@/lib/inspection-type-tone';
import { jobberClientHref, jobberJobHref } from '@/lib/jobber-jobs';
import {
  useAssignSuggestedWorkOrder,
  useInspection,
  useInspectionWorkOrder,
  useInspections,
  useJobberUnscheduled,
  useUnassignedCount,
} from '@/lib/queries';
import { NOBODY, technicianKey } from '@/lib/schedule-calendar';
import { cn } from '@/lib/utils';

import { dayWords, useWorkOrderSuggestions } from './ai-suggestions-card';
import { NOT_HERE_YET, useDragged } from './jobber-visit-popup';
import { useHeightToScreenBottom } from './panel-height';
import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX } from './popup-placement';

/** How many the panel lists; the rest are on the Inspections list it links to. */
const LISTED = 50;

type Order = 'asc' | 'desc';

/**
 * The toolbar's way to the Unassigned panel, with how many are waiting. The
 * count is the sidebar's own query (one counted row), so the two cannot
 * disagree. Nothing for an account that may not read inspections.
 */
export function UnassignedButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const allowed = usePermissions().has('inspections:read');
  const count = useUnassignedCount(allowed).data;
  if (!allowed) return null;
  return (
    <Button aria-pressed={open} onClick={onToggle} size="sm" variant={open ? 'default' : 'outline'}>
      <UserRoundXIcon />
      Unscheduled
      {count ? (
        <span
          className={cn(
            'rounded-full px-1.5 font-mono text-[11px] leading-5',
            open ? 'bg-primary-foreground/20' : 'bg-warning/10 text-warning',
          )}
        >
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Button>
  );
}

const NO_ONE_HIDDEN: ReadonlySet<string> = new Set();
const NO_VISITS: JobberUnscheduledVisit[] = [];
const NO_SUGGESTIONS: WorkOrderSuggestion[] = [];

/** A suggestion somebody can act on: a technician was picked, and the work order is approved. */
const isReady = (item: WorkOrderSuggestion) => item.kind === 'SUGGESTED' && Boolean(item.technician) && item.approved;

/** A card: a visit waiting here, with Jobber's unscheduled visit of its job when there is one. */
interface PanelCard {
  inspection: AdminInspection;
  visit: JobberUnscheduledVisit | null;
}

/**
 * The panel's cards: the visits waiting here, in the order they were read,
 * each with Jobber's unscheduled visit of its job -- by the work order the
 * server named, or by the Jobber job the two share. A visit only Jobber has
 * is not a card: Jobber keeps unscheduled visits of work long finished, and
 * they filled the panel (the office, 2026-12-10: "it fetch the old work
 * order, can we only use the data from the current work order we got in the
 * inspection app").
 */
function cardsOf(items: readonly AdminInspection[], inJobber: readonly JobberUnscheduledVisit[]): PanelCard[] {
  const ofJob = new Map(inJobber.flatMap((visit) => (visit.jobId ? [[visit.jobId, visit] as const] : [])));
  const ofWorkOrder = new Map(inJobber.flatMap((visit) => (visit.inspectionId ? [[visit.inspectionId, visit] as const] : [])));
  return items.map((inspection) => ({
    inspection,
    visit: ofWorkOrder.get(inspection.id) ?? (inspection.jobberJobId ? ofJob.get(inspection.jobberJobId) : undefined) ?? null,
  }));
}

/** Shown while anyone on it is ticked under Team; a card with nobody, while "Unassigned" is. */
function isTicked(card: PanelCard, hidden: ReadonlySet<string>): boolean {
  if (!hidden.size) return true;
  const people = card.visit?.technicianIds ?? [];
  return people.length ? people.some((id) => !hidden.has(technicianKey(id))) : !hidden.has(NOBODY);
}

const placeOf = (inspection: AdminInspection) =>
  `${inspection.propertywareBuilding?.name ?? 'Property snapshot'}${
    inspection.propertywareUnit?.name ? ` · ${inspection.propertywareUnit.name}` : ''
  }`;

/** A visit's name, as Jobber's cards have it: Jobber's own title, else the place, the work and its number. */
const titleOf = (inspection: AdminInspection, workOrderNumber?: number | null) =>
  inspection.jobberVisitTitle?.trim() ||
  [
    placeOf(inspection),
    typeTitle(inspection.inspectionType),
    (workOrderNumber ?? inspection.workOrderNumber) ? `#${workOrderNumber ?? inspection.workOrderNumber}` : null,
  ]
    .filter(Boolean)
    .join(' - ');

/**
 * Jobber's "Unscheduled" panel, in the console's terms: the upcoming
 * inspections and work orders nobody is on yet. It stands where Jobber's does,
 * a column between the calendar and the map, and is laid out as Jobber's -- a
 * count, a close, the order, and a card a visit (the office, 2026-12-08, with
 * Jobber's panel: "make unassigned the same as unscheduled also put it there
 * not in side also the pop up should be the same"). It was a drawer over the
 * right of the page.
 *
 * A click on a card opens the visit's popup, as a click on one of Jobber's
 * does. A work order never opens as an inspection ("when i clicked maintenance
 * it goes to inspection").
 *
 * The list is read only while the panel is open: once as it opens, again when
 * the order changes or a visit is assigned. Nothing is polled.
 *
 * A card carries whoever Jobber has on the work's unscheduled visit (the
 * office, 2026-12-10, with Jobber's panel: "in jobber the unscheduled is
 * already assigned by technicians, so when select or filter by team the
 * unscheduled card also change"), from this app's own copies of Jobber's
 * visits -- read with the panel, and every two minutes while it is open,
 * never of Jobber. Only for the work waiting here: nothing is listed because
 * Jobber alone has it. The calendar's Team filter narrows the panel as it
 * does Jobber's: a card is shown while anyone on it is ticked, and a card
 * with nobody while "Unassigned" is.
 */
export function UnassignedPanel({
  onClose,
  beside = false,
  hiddenTechnicians = NO_ONE_HIDDEN,
}: {
  onClose: () => void;
  beside?: boolean;
  /** What the calendar's Team filter has unticked: technician ids, and `NOBODY`. */
  hiddenTechnicians?: ReadonlySet<string>;
}) {
  const [order, setOrder] = useState<Order>('asc');
  const list = useInspections({ unassignedOnly: true, page: 1, pageSize: LISTED, scheduledOrder: order });
  const inJobber = useJobberUnscheduled().data?.visits ?? NO_VISITS;
  // The matcher's stored suggestions, read with the panel (2026-12-10): who it would send, and on which day.
  const suggested = useWorkOrderSuggestions(true).data?.items ?? NO_SUGGESTIONS;
  const suggestionOf = new Map(suggested.filter(isReady).map((item) => [item.inspectionId, item] as const));
  const canAssign = usePermissions().has('inspections:assign');
  const assignSuggested = useAssignSuggestedWorkOrder();
  // "Assign N suggested": asked about first, then one work order at a time.
  const [bulk, setBulk] = useState<'idle' | 'asking' | 'running'>('idle');
  const panel = useHeightToScreenBottom<HTMLElement>();
  // One popup at a time, as Jobber's: opening another puts the first away.
  const [cardId, setCardId] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<AdminInspection | null>(null);
  const [workOrderId, setWorkOrderId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? null;
  const cards = cardsOf(items, inJobber).filter((card) => isTicked(card, hiddenTechnicians));
  // What is shown, and the waiting visits past the first page, which the Team filter has not been asked about.
  const count = total === null ? null : cards.length + Math.max(0, total - items.length);
  // Put the popup away, then open the window it asked for.
  const from = (open: () => void) => () => {
    setCardId(null);
    open();
  };
  // The cards shown that have a suggestion somebody can act on.
  const ready = cards.flatMap((card) => suggestionOf.get(card.inspection.id) ?? []);
  const assignAll = async () => {
    setBulk('running');
    setCardId(null);
    let done = 0;
    let failed = 0;
    // One at a time: each is its own decision on the server, and one refused does not stop the rest.
    for (const item of ready) {
      try {
        await assignSuggested.mutateAsync(item.inspectionId);
        done += 1;
      } catch {
        failed += 1;
      }
    }
    setBulk('idle');
    const words = `${done} work ${done === 1 ? 'order' : 'orders'} assigned`;
    if (failed) toast.error(`${words}, ${failed} not`, { description: 'Those are still listed. Nothing was sent to Jobber.' });
    else toast.success(words, { description: 'In this app only. Nothing was sent to Jobber.' });
  };

  return (
    <section
      aria-label="Unscheduled"
      className={cn(
        'bg-card flex min-h-40 min-w-0 flex-col overflow-hidden rounded-xl border',
        // In its own column it goes no lower than the bottom of the screen, and stays in view as the calendar scrolls.
        'max-h-[calc(100svh-var(--app-header-height)-2rem)] lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:max-h-[var(--panel-height,calc(100svh-var(--app-header-height)-2rem))]',
        // Under the calendar, with the map beside it, it is as tall as the map.
        beside && 'h-[28rem] lg:h-auto',
      )}
      ref={panel}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <h2 className="text-heading text-sm font-semibold">Unscheduled</h2>
        {count !== null ? (
          <span className="bg-muted rounded-full px-1.5 text-[11px] leading-5 font-semibold tabular-nums">{count}</span>
        ) : null}
        <button
          aria-label="Close Unscheduled"
          className="text-muted-foreground hover:text-heading ml-auto rounded p-1"
          onClick={onClose}
          type="button"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="border-b px-3 pt-1.5 pb-2.5">
        <Select onValueChange={(next) => setOrder(next as Order)} value={order}>
          <SelectTrigger aria-label="Order" className="h-8 w-fit text-xs font-semibold" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="asc">Oldest first</SelectItem>
            <SelectItem value="desc">Newest first</SelectItem>
          </SelectContent>
        </Select>
        {canAssign && ready.length ? (
          bulk === 'idle' ? (
            <Button className="mt-2 h-8 w-full text-xs" onClick={() => setBulk('asking')} size="sm" variant="outline">
              <SparklesIcon />
              Assign {ready.length} suggested
            </Button>
          ) : (
            <div className="bg-muted mt-2 rounded-md px-2 py-1.5 text-xs" role="group" aria-label="Assign the suggested">
              <p>
                {bulk === 'running'
                  ? 'Assigning…'
                  : `Put the suggested technician on ${ready.length === 1 ? 'this work order' : `these ${ready.length} work orders`}, on the day suggested? In this app only: nothing is sent to Jobber.`}
              </p>
              {bulk === 'asking' ? (
                <div className="mt-1.5 flex gap-1.5">
                  <Button className="h-7 px-2 text-xs" onClick={() => void assignAll()} size="sm">
                    Assign all
                  </Button>
                  <Button className="h-7 px-2 text-xs" onClick={() => setBulk('idle')} size="sm" variant="outline">
                    Cancel
                  </Button>
                </div>
              ) : null}
            </div>
          )
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {list.isError ? (
          <p className="text-destructive px-1 py-2 text-sm" role="alert">
            {list.error instanceof Error ? list.error.message : 'The unscheduled visits could not be read.'}{' '}
            <button className="text-primary font-medium underline" onClick={() => void list.refetch()} type="button">
              Try again
            </button>
          </p>
        ) : list.isLoading ? (
          <div className="flex flex-col gap-1.5">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton className="h-12 rounded-md" key={index} />
            ))}
          </div>
        ) : !cards.length ? (
          <p className="text-muted-foreground px-1 py-4 text-sm">
            {items.length
              ? 'Nothing unscheduled for the people ticked under Team.'
              : 'Nothing is unscheduled: every upcoming inspection and work order has somebody on it.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {cards.map((entry) => {
              const inspection = entry.inspection;
              const team = entry.visit?.team ?? [];
              const tone = typeTone(inspection.inspectionType);
              const suggestion = suggestionOf.get(inspection.id) ?? null;
              return (
                <li key={inspection.id}>
                  <Popover onOpenChange={(next) => setCardId(next ? inspection.id : null)} open={cardId === inspection.id}>
                    <PopoverTrigger asChild>
                      {/* The calendar's own card: who is on it -- nobody -- then its name, on its type's colour. */}
                      <button
                        className={cn(
                          'focus-visible:ring-ring/50 flex w-full min-w-0 items-start gap-1.5 rounded-md border-l-[3px] px-1.5 py-1 text-left text-xs leading-tight outline-none focus-visible:ring-[3px]',
                          tone.bar,
                          tone.tint,
                          cardId === inspection.id && 'ring-ring/60 ring-2',
                        )}
                        title={`${typeTitle(inspection.inspectionType)} · ${formatScheduledDate(inspection.scheduledAt)}`}
                        type="button"
                      >
                        {/* Whoever Jobber has on its unscheduled visit; nobody otherwise. */}
                        <PersonDisc className="size-4 text-[8px]" name={team[0] ?? null} />
                        <span className="min-w-0">
                          <span className="text-heading block font-medium wrap-anywhere">{titleOf(inspection)}</span>
                          {suggestion ? (
                            <span className="text-muted-foreground mt-0.5 block text-[10.5px]">
                              Suggested: {suggestion.technician!.name} · {formatScheduledDate(suggestion.suggestedDate)}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </PopoverTrigger>
                    {cardId === inspection.id ? (
                      <UnassignedPopover
                        inspection={inspection}
                        onAssign={from(() => setAssigning(inspection))}
                        onClose={() => setCardId(null)}
                        onComplete={from(() => setCompletingId(inspection.id))}
                        onEdit={from(() => setEditingId(inspection.id))}
                        onWorkOrder={from(() => setWorkOrderId(inspection.id))}
                        suggestion={bulk === 'running' ? null : suggestion}
                        team={team}
                      />
                    ) : null}
                  </Popover>
                </li>
              );
            })}
          </ul>
        )}
        {total !== null && total > items.length ? (
          <p className="text-muted-foreground px-1 pt-3 text-xs">
            {total - items.length} more.{' '}
            <Link className="text-primary font-medium underline" href="/inspections?tech=unassigned&day=all">
              All of them on Inspections
            </Link>
          </p>
        ) : null}
      </div>
      {/* The popup closes as one of these opens. Once somebody is on a visit it leaves the list. */}
      {assigning ? (
        <AssignmentDialog
          inspectionId={assigning.id}
          onClose={() => setAssigning(null)}
          subject={isWorkOrderVisit(assigning) ? 'work order' : 'inspection'}
        />
      ) : null}
      {workOrderId ? <WorkOrderDialog inspectionId={workOrderId} onClose={() => setWorkOrderId(null)} /> : null}
      {editingId ? <EditVisit inspectionId={editingId} onClose={() => setEditingId(null)} /> : null}
      {completingId ? <MarkCompleteDialog inspectionId={completingId} onClose={() => setCompletingId(null)} /> : null}
    </section>
  );
}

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
            Put {who} on it for {day}? In this app only: nothing is sent to Jobber.
          </p>
          <div className="mt-1.5 flex gap-1.5">
            <Button
              className="h-7 px-2 text-xs"
              disabled={assign.isPending}
              onClick={() =>
                assign.mutate(suggestion.inspectionId, {
                  onSuccess: (done) => {
                    toast.success(`${done.technician.name} is on it for ${formatScheduledDate(done.date)}`, {
                      description: 'In this app only. Nothing was sent to Jobber.',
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
function UnassignedPopover(props: Omit<Parameters<typeof UnassignedPopup>[0], 'onHandle'>) {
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
        <Button className="min-w-0 flex-1 shrink has-[>svg]:px-2" onClick={() => setNotice(true)} size="sm" variant="outline">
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
