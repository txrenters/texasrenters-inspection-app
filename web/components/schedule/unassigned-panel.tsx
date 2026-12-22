'use client';

import type { AdminInspection, JobberUnscheduledVisit, WorkOrderSuggestion } from '@texasrenters/shared';
import { GripIcon, SparklesIcon, UserRoundXIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { isWorkOrderVisit } from '@/components/work-order-dialog';
import { sentToJobberWords } from '@/lib/jobber-day';
import { usePermissions } from '@/lib/auth';
import { formatScheduledDate } from '@/lib/format';
import { typeTitle, typeTone } from '@/lib/inspection-type-tone';
import { jobberClientHref, jobberJobHref } from '@/lib/jobber-jobs';
import { useAssignSuggestedWorkOrder, useInspections, useJobberUnscheduled, useUnassignedCount } from '@/lib/queries';
import { NOBODY, technicianKey } from '@/lib/schedule-calendar';
import { useHoverAmong, useHoverStore, waitingHover } from '@/lib/schedule-hover';
import { cn } from '@/lib/utils';

import { useWorkOrderSuggestions } from './ai-suggestions-card';
import { JOBBER_WORK_CARD } from './calendar-visit';
import { useDragged } from './jobber-visit-popup';
import { useHeightToScreenBottom } from './panel-height';
import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX } from './popup-placement';
import { isReady } from './suggestion-words';
import { useWaitingDrag, waitingCardDrag } from './waiting-drag';
import { titleOf, UnassignedPopover, useVisitWindows } from './waiting-visit-popup';

/** How many the panel lists; the rest are on the Inspections list it links to. */
const LISTED = 50;

type Order = 'asc' | 'desc';

/**
 * The toolbar's way to the Unscheduled panel, with how many it holds: the
 * work waiting here -- the sidebar's own query (one counted row) -- and
 * Jobber's unscheduled visits that are not one of those (2026-12-15), from
 * the read the panel shares, of this app's own copies. Nothing for an account
 * that may not read inspections.
 */
export function UnassignedButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const allowed = usePermissions().has('inspections:read');
  const waiting = useUnassignedCount(allowed).data;
  // One for a work order waiting here is already counted as that work order.
  const inJobber = useJobberUnscheduled(allowed).data?.visits.filter((visit) => !visit.waitingHere).length ?? 0;
  const count = (waiting ?? 0) + inJobber;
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

/** A card: a visit waiting here, with Jobber's unscheduled visit of its job when there is one, or Jobber's visit alone. */
type PanelCard =
  | { inspection: AdminInspection; visit: JobberUnscheduledVisit | null; at: string | null }
  | { inspection: null; visit: JobberUnscheduledVisit; at: string | null };

/**
 * The panel's cards, one a piece of work: the visits waiting here, then
 * Jobber's unscheduled visits that are not one of them -- by the work order
 * the server named, or by the Jobber job the two share. Jobber's alone are
 * cards too (the office, 2026-12-15: "house card should also visible in
 * inspection app ... show the jobs in unscheduled section, when tech is assign
 * on that job, but no scheduled yet"): for five days they were not, and a work
 * order the sync had put Jobber's technician on was in Jobber's panel and not
 * in this one.
 */
function cardsOf(items: readonly AdminInspection[], inJobber: readonly JobberUnscheduledVisit[], order: Order): PanelCard[] {
  const ofJob = new Map(inJobber.flatMap((visit) => (visit.jobId ? [[visit.jobId, visit] as const] : [])));
  const ofWorkOrder = new Map(inJobber.flatMap((visit) => (visit.inspectionId ? [[visit.inspectionId, visit] as const] : [])));
  const taken = new Set<string>();
  const waiting: PanelCard[] = items.map((inspection) => {
    const visit = ofWorkOrder.get(inspection.id) ?? (inspection.jobberJobId ? ofJob.get(inspection.jobberJobId) : undefined) ?? null;
    if (visit) taken.add(visit.jobberVisitId);
    return { inspection, visit, at: inspection.scheduledAt ?? null };
  });
  const jobbers: PanelCard[] = inJobber
    .filter((visit) => !taken.has(visit.jobberVisitId))
    .map((visit) => ({ inspection: null, visit, at: visit.createdAt }));
  const way = order === 'asc' ? 1 : -1;
  // One with no date goes last, either way round.
  return [...waiting, ...jobbers].sort((x, y) => (x.at && y.at ? way * x.at.localeCompare(y.at) : x.at ? -1 : y.at ? 1 : 0));
}

/** Whoever is on a waiting visit now: nobody, but for one scheduled later, which keeps its technician. */
const onIt = (inspection: AdminInspection | null) => {
  const current = inspection?.assignments?.find((assignment) => assignment.isCurrent);
  return current ? { technicianId: current.technicianId, name: current.technician?.displayName ?? 'Assigned' } : null;
};

/** Shown while anyone on it is ticked under Team; a card with nobody, while "Unassigned" is. */
function isTicked(card: PanelCard, hidden: ReadonlySet<string>): boolean {
  if (!hidden.size) return true;
  // Jobber's people on its visit; for one of this app's own scheduled later, whoever is still on it.
  const here = onIt(card.inspection);
  const people = card.visit?.technicianIds?.length ? card.visit.technicianIds : here ? [here.technicianId] : [];
  return people.length ? people.some((id) => !hidden.has(technicianKey(id))) : !hidden.has(NOBODY);
}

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
 * And it holds what Jobber's Unscheduled holds (the office, 2026-12-10, with
 * Jobber's panel: "in jobber the unscheduled is already assigned by
 * technicians, so when select or filter by team the unscheduled card also
 * change"; 2026-12-15: "for now sync mirror what is in jobber"): Jobber's
 * visits with no day that somebody is on, from this app's own copies of them
 * -- the read the toolbar's button already makes, every two minutes, never of
 * Jobber. A work order waiting here whose Jobber job has one is one card, the
 * work order's, with Jobber's person on it; anything else of Jobber's is
 * Jobber's green card, read-only. The calendar's Team filter narrows the
 * panel as it does Jobber's: a card is shown while anyone on it is ticked,
 * and a card with nobody while "Unassigned" is.
 */
export function UnassignedPanel({
  onClose,
  beside = false,
  hiddenTechnicians = NO_ONE_HIDDEN,
  onPlaces,
}: {
  onClose: () => void;
  beside?: boolean;
  /** What the calendar's Team filter has unticked: technician ids, and `NOBODY`. */
  hiddenTechnicians?: ReadonlySet<string>;
  /**
   * Told the properties of the cards shown, each time they change, and none as
   * the panel closes: the map beside it pins them red (the office, 2026-12-15:
   * "show the unscheduled card as red in map"). Must keep its identity between
   * renders -- a state setter does.
   */
  onPlaces?: (buildingIds: string[]) => void;
}) {
  const [order, setOrder] = useState<Order>('asc');
  // With the visits of this app's own that were scheduled later (2026-12-22): they wait for a day with whoever is on them.
  const list = useInspections({ unassignedOnly: true, withScheduledLater: true, page: 1, pageSize: LISTED, scheduledOrder: order });
  const inJobber = useJobberUnscheduled().data?.visits ?? NO_VISITS;
  // The matcher's stored suggestions, read with the panel (2026-12-10): who it would send, and on which day.
  const suggested = useWorkOrderSuggestions(true).data?.items ?? NO_SUGGESTIONS;
  const suggestionOf = new Map(suggested.filter(isReady).map((item) => [item.inspectionId, item] as const));
  /*
   * A work order's card can be dragged onto the calendar (the office, 2026-12-16: "can we make it like able to
   * drag? in ai suggestion and unscheduled section?"). Approved or not ("doesnt matter if approve or not"):
   * one the suggestions say is not approved yet says so in the question. An inspection, and Jobber's own card, stay where they are.
   */
  const waiting = useWaitingDrag();
  const unapproved = new Set(suggested.filter((item) => !item.approved).map((item) => item.inspectionId));
  const canAssign = usePermissions().has('inspections:assign');
  const assignSuggested = useAssignSuggestedWorkOrder();
  // "Assign N suggested": asked about first, then one work order at a time.
  const [bulk, setBulk] = useState<'idle' | 'asking' | 'running'>('idle');
  const panel = useHeightToScreenBottom<HTMLElement>();
  // One popup at a time, as Jobber's: opening another puts the first away.
  const [cardId, setCardId] = useState<string | null>(null);
  const windows = useVisitWindows();
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? null;
  const cards = cardsOf(items, inJobber, order).filter((card) => isTicked(card, hiddenTechnicians));
  // The properties of the cards shown, as words: the same cards read again tell the map nothing.
  const places = [
    ...new Set(cards.flatMap((card) => card.inspection?.propertywareBuilding?.id ?? card.visit?.buildingId ?? [])),
  ]
    .sort()
    .join('|');
  useEffect(() => {
    if (!onPlaces) return;
    onPlaces(places ? places.split('|') : []);
    return () => onPlaces([]);
  }, [onPlaces, places]);
  // The map marks the property of the card the pointer is on (2026-12-21); a card no longer shown is let go.
  const hoverStore = useHoverStore();
  useHoverAmong(
    hoverStore,
    'unscheduled:',
    cards.map((card) => (card.inspection ? `unscheduled:${card.inspection.id}` : `unscheduled:jobber:${card.visit.jobberVisitId}`)),
  );
  // What is shown, and the waiting visits past the first page, which the Team filter has not been asked about.
  const count = total === null ? null : cards.length + Math.max(0, total - items.length);
  // Put the popup away, then open the window it asked for.
  const from = (open: () => void) => () => {
    setCardId(null);
    open();
  };
  // The cards shown that have a suggestion somebody can act on.
  const ready = cards.flatMap((card) => (card.inspection ? (suggestionOf.get(card.inspection.id) ?? []) : []));
  const assignAll = async () => {
    setBulk('running');
    setCardId(null);
    let done = 0;
    let failed = 0;
    let sent = 0;
    // One at a time: each is its own decision on the server, and one refused does not stop the rest.
    for (const item of ready) {
      try {
        const assigned = await assignSuggested.mutateAsync(item.inspectionId);
        done += 1;
        if (assigned.sentToJobber) sent += 1;
      } catch {
        failed += 1;
      }
    }
    setBulk('idle');
    const words = `${done} work ${done === 1 ? 'order' : 'orders'} assigned`;
    const jobber = !done ? '' : sent === done ? sentToJobberWords(true) : sent ? `${sent} of them are being sent to Jobber; the others have no Jobber job.` : sentToJobberWords(false);
    if (failed) toast.error(`${words}, ${failed} not`, { description: `Those are still listed. ${jobber}`.trim() });
    else toast.success(words, { description: jobber });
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
                  : `Put the suggested technician on ${ready.length === 1 ? 'this work order' : `these ${ready.length} work orders`}, on the day suggested? Each technician is told, and Jobber is sent the day and the technician.`}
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
            {items.length || inJobber.length
              ? 'Nothing unscheduled for the people ticked under Team.'
              : 'Nothing is unscheduled: every upcoming inspection and work order has somebody on it.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {cards.map((entry) => {
              if (!entry.inspection)
                return (
                  <li key={`jobber:${entry.visit.jobberVisitId}`}>
                    <JobberUnscheduledCard visit={entry.visit} />
                  </li>
                );
              const inspection = entry.inspection;
              const still = onIt(inspection);
              const team = entry.visit?.team?.length ? entry.visit.team : still ? [still.name] : [];
              const tone = typeTone(inspection.inspectionType);
              const suggestion = suggestionOf.get(inspection.id) ?? null;
              const drag = waitingCardDrag(
                waiting,
                // A work order nobody is on; and a visit scheduled later, whoever is on it, as Jobber's card is.
                bulk !== 'running' && (inspection.scheduledLater || (isWorkOrderVisit(inspection) && !still))
                  ? {
                      inspectionId: inspection.id,
                      title: titleOf(inspection),
                      suggested: suggestion ? { technician: suggestion.technician!, date: suggestion.suggestedDate } : null,
                      unapproved: unapproved.has(inspection.id),
                      later: inspection.scheduledLater
                        ? { technicianId: still?.technicianId ?? null, name: still?.name ?? null, date: inspection.scheduledAt.slice(0, 10) }
                        : undefined,
                    }
                  : null,
                // The popup is put away as its card is picked up.
                () => setCardId(null),
              );
              const hover = waitingHover(hoverStore, `unscheduled:${inspection.id}`, inspection.propertywareBuilding?.id, 'Unscheduled');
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
                          drag.draggable && 'cursor-grab active:cursor-grabbing',
                          waiting?.dragging?.inspectionId === inspection.id && 'opacity-50',
                        )}
                        title={`${typeTitle(inspection.inspectionType)} · ${formatScheduledDate(inspection.scheduledAt)}${
                          drag.draggable ? ' · drag onto a technician’s column to assign it' : ''
                        }`}
                        type="button"
                        {...drag}
                        {...hover}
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
                        onAssign={from(() => windows.assign(inspection))}
                        onClose={() => setCardId(null)}
                        onComplete={from(() => windows.complete(inspection.id))}
                        onEdit={from(() => (inspection.scheduledLater ? windows.editLater(inspection) : windows.edit(inspection.id)))}
                        onFindTime={from(() => windows.findTime(inspection))}
                        onWorkOrder={from(() => windows.workOrder(inspection.id))}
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
      {windows.windows}
    </section>
  );
}

/**
 * One of Jobber's unscheduled visits that is not a visit waiting here
 * (2026-12-10, and again 2026-12-15): Jobber's green card, as on the
 * calendar, with who is on it, and a popup laid out as Jobber's. Read-only --
 * it is given its day in Jobber.
 */
function JobberUnscheduledCard({ visit }: { visit: JobberUnscheduledVisit }) {
  const [open, setOpen] = useState(false);
  const dragged = useDragged();
  const title = visit.title ?? visit.property;
  const link = 'text-primary underline underline-offset-2';
  const hover = waitingHover(useHoverStore(), `unscheduled:jobber:${visit.jobberVisitId}`, visit.buildingId, 'Unscheduled');
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            'focus-visible:ring-ring/50 flex w-full min-w-0 items-start gap-1.5 rounded-md border-l-[3px] px-1.5 py-1 text-left text-xs leading-tight outline-none focus-visible:ring-[3px]',
            JOBBER_WORK_CARD,
            open && 'ring-ring/60 ring-2',
          )}
          title={`In Jobber, unscheduled${visit.team.length ? ` · ${visit.team.join(', ')}` : ''}`}
          type="button"
          {...hover}
        >
          <PersonDisc
            className={cn(
              'size-4 text-[8px]',
              visit.team[0] ? 'bg-jobber-visit-foreground text-jobber-visit' : 'border-jobber-visit-foreground/70 text-jobber-visit-foreground',
            )}
            name={visit.team[0] ?? null}
          />
          <span className="text-jobber-visit-foreground min-w-0 font-medium wrap-anywhere">{title}</span>
        </button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          align="start"
          className="relative flex max-h-(--radix-popover-content-available-height) w-[300px] max-w-[calc(100vw-2rem)] flex-col p-0"
          collisionPadding={POPUP_EDGE_PX}
          side="left"
          style={{ left: dragged.offset.x, top: dragged.offset.y }}
        >
          <div className="flex min-h-0 flex-1 flex-col text-sm">
            <div className="flex shrink-0 items-center justify-between px-3 pt-2">
              <button
                aria-label="Move"
                className="text-muted-foreground hover:text-heading cursor-grab touch-none rounded p-1 active:cursor-grabbing"
                onPointerDown={dragged.onPointerDown}
                type="button"
              >
                <GripIcon className="size-3.5" />
              </button>
              <button
                aria-label="Close"
                className="text-muted-foreground hover:text-heading rounded p-1"
                onClick={() => setOpen(false)}
                type="button"
              >
                <XIcon className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3">
              <div>
                <p className="text-heading leading-snug font-semibold">{title}</p>
                <p className="text-muted-foreground text-xs">Visit · in Jobber</p>
              </div>
              <section>
                <h3 className="font-semibold">Details</h3>
                <p className="mt-0.5">
                  {visit.clientId ? (
                    <Link className={link} href={jobberClientHref(visit.clientId)}>
                      {visit.property}
                    </Link>
                  ) : (
                    <span>{visit.property}</span>
                  )}
                  {visit.jobNumber ? (
                    <>
                      {' - '}
                      {visit.jobId ? (
                        <Link className={link} href={jobberJobHref(visit.jobId)}>
                          Job #{visit.jobNumber}
                        </Link>
                      ) : (
                        <span>Job #{visit.jobNumber}</span>
                      )}
                    </>
                  ) : null}
                </p>
                {visit.details ? <p className="text-muted-foreground mt-1 line-clamp-3 whitespace-pre-line">{visit.details}</p> : null}
              </section>
              <section>
                <h3 className="font-semibold">Team</h3>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {(visit.team.length ? visit.team : [null]).map((name) => (
                    <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5" key={name ?? 'nobody'}>
                      <PersonDisc name={name} />
                      <span className="truncate">{name ?? 'Unassigned'}</span>
                    </span>
                  ))}
                </div>
              </section>
              {visit.address ? (
                <section>
                  <h3 className="font-semibold">Location</h3>
                  <p className="mt-0.5">{visit.address}</p>
                </section>
              ) : null}
              <section>
                <h3 className="font-semibold">Start</h3>
                <p className="mt-0.5">Unscheduled</p>
                <p className="text-muted-foreground text-xs">It is given its day in Jobber.</p>
              </section>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-1 px-3 pb-3">
              {visit.inspectionId ? (
                <Button asChild className="px-2.5" size="sm" variant="outline">
                  <Link href={`/inspections/${visit.inspectionId}`}>Open the work order’s page</Link>
                </Button>
              ) : null}
              {visit.jobId ? (
                <Button asChild className="px-2.5" size="sm">
                  <Link href={jobberJobHref(visit.jobId)}>Details</Link>
                </Button>
              ) : null}
            </div>
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
