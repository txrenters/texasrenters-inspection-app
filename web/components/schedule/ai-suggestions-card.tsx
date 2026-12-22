'use client';

import type { WorkOrderSuggestion, WorkOrderSuggestionList } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightIcon, CalendarIcon, MapPinIcon, SearchIcon, SparklesIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { formatScheduledDate } from '@/lib/format';
import { useInspection, useJobberUnscheduled } from '@/lib/queries';
import { dayOfMonth, weekdayOf } from '@/lib/schedule-calendar';
import { useHoverAmong, useHoverStore, waitingHover } from '@/lib/schedule-hover';
import { cn } from '@/lib/utils';

import { useHeightToScreenBottom } from './panel-height';
import { PersonDisc } from './person-disc';
import { POPUP_EDGE_PX } from './popup-placement';
import { dayWords, isReady } from './suggestion-words';
import { useWaitingDrag, waitingCardDrag } from './waiting-drag';
import { UnassignedPopover, useVisitWindows } from './waiting-visit-popup';
import { WorkOrderTag } from './work-order-tag';

export { dayWords };

/**
 * The matcher's stored suggestions, read only while the card is open: once when
 * it opens, and again on Refresh. No polling, and no AI is asked -- each reading
 * was made once, when its work order arrived.
 */
export const useWorkOrderSuggestions = (enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'work-order-matching', 'suggestions'] as const,
    queryFn: ({ signal }) => api<WorkOrderSuggestionList>('/api/v1/admin/work-order-matching/suggestions', { signal }),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/** The toolbar's way to it, beside Unassigned and Map. */
export function AiSuggestionsButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <Button
      aria-pressed={open}
      onClick={onToggle}
      size="sm"
      title="Who the matcher would send to the work orders nobody is on"
      variant={open ? 'default' : 'outline'}
    >
      <SparklesIcon />
      AI suggestions
    </Button>
  );
}

/**
 * The card beside the calendar, where Jobber has "Unscheduled" (the office,
 * 2026-12-01: "add a new card ... where we can suggest AI, for the automation
 * in scheduling"): each work order nobody is on, who the matcher would send
 * and why, or why it would send nobody.
 *
 * It suggests and nothing more: nothing here assigns by itself. "Open the
 * work order" opens the visit's popup beside the card -- the one an
 * Unscheduled card opens, laid out as Jobber's -- and the Schedule stays where
 * it is (the office, 2026-12-17, with Jobber's visit popup: "when select open
 * work order ... make it modal the same as like this"); it was a link that
 * left for the work order's page, which is still under the popup's ···. A
 * person assigns from there as before -- or drags the card onto a
 * technician's column or a day (2026-12-16, `waiting-drag`), which asks
 * before it assigns. One not approved yet is dragged too, and stays tagged.
 *
 * A click on a suggestion points to its property on the map beside it (the
 * office, 2026-12-01: "it should show there, like point it to map"). Picking
 * one asks the server nothing: the card only says which was picked.
 */
/**
 * Whether a suggestion is one the search is looking for (the office,
 * 2026-12-02: "add a search box in ... ai suggestion"): every word typed is
 * somewhere in its address, its work order number, who is suggested, or what
 * the problem is. Done in the browser over the suggestions already read --
 * typing asks the server nothing.
 */
export function matchesSearch(item: WorkOrderSuggestion, search: string): boolean {
  const words = search.toLowerCase().replace(/#/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [item.property, item.workOrderNumber ? `wo${item.workOrderNumber} ${item.workOrderNumber}` : '', item.technician?.name, item.summary]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

export function AiSuggestionsCard({
  onClose,
  beside = false,
  pickedId = null,
  onPick,
}: {
  /** The suggestion the map is pointing to, by its work order's inspection. */
  pickedId?: string | null;
  /** A suggestion was clicked: point the map to it. Absent where there is no map to point. */
  onPick?: (item: WorkOrderSuggestion) => void;
  onClose: () => void;
  /** The map is open too: on a narrow window the two sit side by side under the calendar, the same height. */
  beside?: boolean;
}) {
  const query = useWorkOrderSuggestions(true);
  const items = query.data?.items ?? [];
  const [search, setSearch] = useState('');
  const found = items.filter((item) => matchesSearch(item, search));
  const picks = found.filter((item) => item.kind === 'SUGGESTED');
  const stuck = found.filter((item) => item.kind !== 'SUGGESTED');
  const panel = useHeightToScreenBottom<HTMLElement>();
  // On the Schedule, for somebody who may assign, a card can be dragged onto the calendar (2026-12-16).
  const canDrag = Boolean(useWaitingDrag());
  // One popup at a time, as Jobber's: opening another puts the first away.
  const [openId, setOpenId] = useState<string | null>(null);
  const windows = useVisitWindows();
  // The map marks the property of the suggestion the pointer is on (2026-12-21); one no longer listed is let go.
  useHoverAmong(useHoverStore(), 'suggestion:', found.map((item) => `suggestion:${item.inspectionId}`));
  const suggestionProps = (item: WorkOrderSuggestion) => ({
    item,
    onPick,
    picked: item.inspectionId === pickedId,
    open: item.inspectionId === openId,
    onOpen: (next: boolean) => setOpenId(next ? item.inspectionId : null),
    windows,
  });

  return (
    <section
      aria-label="AI suggestions"
      className={cn(
        // A container, so a suggestion lays its buttons out by the card's own width, not the window's.
        'bg-card @container flex min-h-40 min-w-0 flex-col overflow-hidden rounded-xl border',
        // In its own column it goes no lower than the bottom of the screen, and stays in view as the calendar scrolls.
        'max-h-[calc(100svh-var(--app-header-height)-2rem)] lg:sticky lg:top-[calc(var(--app-header-height)+1rem)] lg:max-h-[var(--panel-height,calc(100svh-var(--app-header-height)-2rem))]',
        // Under the calendar, with the map beside it, it is as tall as the map.
        beside && 'h-[28rem] lg:h-auto',
      )}
      ref={panel}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <SparklesIcon aria-hidden className="text-primary size-4 shrink-0" />
        <h2 className="text-heading text-sm font-semibold">
          AI suggestions
          {query.data ? <span className="text-muted-foreground font-normal"> · {items.length}{query.data.more ? '+' : ''}</span> : null}
        </h2>
        <button
          className="text-primary ml-auto text-xs font-medium underline underline-offset-2 disabled:opacity-50"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
          type="button"
        >
          {query.isFetching ? 'Reading…' : 'Refresh'}
        </button>
        <button aria-label="Close AI suggestions" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onClose} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <p className="text-muted-foreground border-b px-3 py-2 text-xs">
        Who the matcher would send to each work order nobody is on, and on which day.{' '}
        {canDrag ? 'Drag one onto a technician’s column, or a day, to assign it.' : 'Nothing is assigned from here.'}
      </p>
      {items.length ? (
        <div className="relative border-b px-2 py-1.5">
          <SearchIcon aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2" />
          <Input
            aria-label="Search AI suggestions"
            className="h-8 pl-7 text-sm"
            onChange={(event) => setSearch(event.target.value)}
            // Short enough to read whole in the card's narrowest column, 16rem.
            placeholder="Address, WO or technician"
            type="search"
            value={search}
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {query.isError ? (
          <p className="text-destructive px-1 py-2 text-sm" role="alert">
            {query.error instanceof Error ? query.error.message : 'The suggestions could not be read.'}
          </p>
        ) : query.isPending ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton className="h-20 rounded-lg" key={index} />
            ))}
          </div>
        ) : !items.length ? (
          <p className="text-muted-foreground px-1 py-4 text-sm">No work order is waiting for somebody.</p>
        ) : !found.length ? (
          <p className="text-muted-foreground px-1 py-4 text-sm" role="status">
            No suggestion matches “{search.trim()}”.
            {query.data?.more ? ' Only the first of those waiting are listed here: Work orders has them all.' : ''}
          </p>
        ) : (
          <>
            {picks.length ? (
              <ul aria-label="Suggested" className="flex flex-col gap-2">
                {picks.map((item) => (
                  <Suggestion key={item.inspectionId} {...suggestionProps(item)} />
                ))}
              </ul>
            ) : null}
            {stuck.length ? (
              <>
                <h3 className="text-muted-foreground mt-3 mb-1.5 px-1 text-[11px] font-semibold tracking-wide uppercase">
                  Needs a person · {stuck.length}
                </h3>
                <ul aria-label="Needs a person" className="flex flex-col gap-2">
                  {stuck.map((item) => (
                    <Suggestion key={item.inspectionId} {...suggestionProps(item)} />
                  ))}
                </ul>
              </>
            ) : null}
            {query.data?.more ? (
              <p className="text-muted-foreground px-1 pt-3 text-xs">
                More are waiting.{' '}
                <Link className="text-primary font-medium underline" href="/work-orders">
                  All of them on Work orders
                </Link>
              </p>
            ) : null}
          </>
        )}
      </div>
      {/* The popup closes as one of these opens. */}
      {windows.windows}
    </section>
  );
}

type VisitWindows = ReturnType<typeof useVisitWindows>;

/**
 * A suggestion's visit popup: the Unscheduled panel's own, for the same work
 * order. A suggestion carries less than the popup shows, so the visit is read
 * once as the popup opens -- this app's own copy, and nothing of Jobber's or
 * the AI's is asked.
 */
function SuggestionPopover({ item, onClose, windows }: { item: WorkOrderSuggestion; onClose: () => void; windows: VisitWindows }) {
  const visit = useInspection(item.inspectionId);
  // Whoever Jobber has on its unscheduled visit: the read the toolbar's Unscheduled button already makes.
  const inJobber = useJobberUnscheduled().data?.visits;
  const inspection = visit.data;
  if (!inspection)
    return (
      <PopoverContent
        align="start"
        className="w-[300px] max-w-[calc(100vw-2rem)] p-3 text-sm"
        collisionPadding={POPUP_EDGE_PX}
        side="left"
      >
        {visit.isError ? (
          <p role="alert">
            {visit.error instanceof Error ? visit.error.message : 'The work order could not be read.'}{' '}
            <Link className="text-primary font-medium underline" href={`/inspections/${item.inspectionId}`}>
              Open the work order’s page
            </Link>
          </p>
        ) : (
          <Skeleton aria-label="Reading the work order" className="h-40 w-full" />
        )}
      </PopoverContent>
    );
  const team =
    inJobber?.find(
      (each) => each.inspectionId === inspection.id || (inspection.jobberJobId && each.jobId === inspection.jobberJobId),
    )?.team ?? [];
  // Put the popup away, then open the window it asked for.
  const from = (open: () => void) => () => {
    onClose();
    open();
  };
  return (
    <UnassignedPopover
      inspection={inspection}
      onAssign={from(() => windows.assign(inspection))}
      onClose={onClose}
      onComplete={from(() => windows.complete(inspection.id))}
      onEdit={from(() => windows.edit(inspection.id))}
      onFindTime={from(() => windows.findTime(inspection))}
      onWorkOrder={from(() => windows.workOrder(inspection.id))}
      suggestion={isReady(item) ? item : null}
      team={team}
    />
  );
}

function Suggestion({
  item,
  picked: onMap = false,
  onPick,
  open,
  onOpen,
  windows,
}: {
  item: WorkOrderSuggestion;
  /** The map is pointing to this one. */
  picked?: boolean;
  onPick?: (item: WorkOrderSuggestion) => void;
  /** Its visit popup is open. */
  open: boolean;
  onOpen: (open: boolean) => void;
  windows: VisitWindows;
}) {
  const picked = item.kind === 'SUGGESTED' && item.technician;
  /*
   * Dragged onto the calendar it is assigned (2026-12-16) -- one the matcher picked nobody for too: the
   * person dragging it is the person it needs. Approved or not ("doesnt matter if approve or not").
   */
  const waiting = useWaitingDrag();
  const drag = waitingCardDrag(
    waiting,
    {
      inspectionId: item.inspectionId,
      title: `${item.property}${item.workOrderNumber ? ` · WO#${item.workOrderNumber}` : ''}`,
      suggested: picked ? { technician: item.technician!, date: item.suggestedDate } : null,
      unapproved: !item.approved,
    },
    // The popup is put away as its card is picked up.
    () => onOpen(false),
  );
  // The pointer on it marks its property on the map, which stays where it is (2026-12-21); a click still points the map to it.
  const hover = waitingHover(
    useHoverStore(),
    `suggestion:${item.inspectionId}`,
    item.buildingId,
    picked ? `Suggested ${weekdayOf(item.suggestedDate)} ${dayOfMonth(item.suggestedDate)}` : 'Needs a person',
  );
  return (
    <li
      aria-current={onMap ? 'true' : undefined}
      className={cn(
        'rounded-lg border-l-[3px] px-3 py-2 text-sm',
        picked ? 'border-primary bg-primary/5' : 'border-warning bg-warning/5',
        // An emergency is red, so it is seen before the rest (the office, 2026-12-01).
        item.emergency && 'border-destructive bg-destructive/10',
        onPick && 'cursor-pointer',
        drag.draggable && 'cursor-grab active:cursor-grabbing',
        waiting?.dragging?.inspectionId === item.inspectionId && 'opacity-50',
        onMap && 'ring-primary ring-2',
      )}
      title={waiting ? 'Drag onto a technician’s column to assign it' : undefined}
      {...drag}
      {...hover}
      // Anywhere on it but its own links and buttons, which do what they say -- and not in its popup,
      // which is drawn elsewhere on the page and whose clicks still reach here.
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (onPick && event.currentTarget.contains(target) && !target.closest('a, button')) onPick(item);
      }}
    >
      <div className="flex items-start gap-2">
        <p className="text-heading min-w-0 flex-1 leading-snug font-medium">
          {item.property}
          {item.workOrderNumber ? <span className="text-muted-foreground font-normal"> · WO#{item.workOrderNumber}</span> : null}
        </p>
        <WorkOrderTag compact workOrder={{ approved: item.approved, estimate: item.estimate, emergency: item.emergency }} />
      </div>
      <p className="text-muted-foreground text-xs">
        {item.scope ? `${item.scope === 'MAJOR' ? 'Major' : 'Minor'} job` : 'Job'}
        {item.confidence !== null ? ` · ${item.confidence}% sure` : ''}
      </p>
      {/*
        The two days, each said for what it is (the office, 2026-12-02: "there should be label like created:
        suggested:"): when the work order was created, and the day to do it by the office's rules.
      */}
      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5 text-xs">
        <dt className="text-muted-foreground">Created:</dt>
        <dd>{formatScheduledDate(item.created)}</dd>
        <dt className="text-muted-foreground flex items-center gap-1">
          <CalendarIcon aria-hidden className="text-primary size-3.5 shrink-0" />
          Suggested:
        </dt>
        <dd className="text-heading font-medium">{formatScheduledDate(item.suggestedDate)}</dd>
        {/* On a line of their own, across both columns: beside the date they wrapped under it, ragged, in a narrow card. */}
        {item.emergency || item.overdue ? (
          <dd className="col-span-2 flex flex-wrap items-center gap-1">
            {item.emergency ? (
              <span className="border-destructive/50 bg-destructive/10 text-destructive rounded-full border px-1.5 text-[10px] leading-4 font-semibold">
                Emergency · same day
              </span>
            ) : null}
            {item.overdue ? (
              <span className="border-destructive/50 bg-destructive/10 text-destructive rounded-full border px-1.5 text-[10px] leading-4 font-semibold">
                Late
              </span>
            ) : null}
          </dd>
        ) : null}
      </dl>
      <p className="text-muted-foreground text-xs">{dayWords(item)}</p>
      {item.summary ? <p className="mt-1 line-clamp-2 text-xs">{item.summary}</p> : null}
      <div className="mt-1.5 flex items-center gap-1.5">
        {picked ? (
          <>
            <ArrowRightIcon aria-hidden className="text-primary size-3.5 shrink-0" />
            <PersonDisc className="size-5 text-[9px]" name={item.technician!.name} />
            <span className="text-heading truncate font-medium">{item.technician!.name}</span>
          </>
        ) : (
          <span className="text-warning font-medium">
            {item.kind === 'LOW_CONFIDENCE' ? 'Not sure what the job is' : 'Nobody fits'}
          </span>
        )}
      </div>
      <p className="text-muted-foreground mt-0.5 text-xs">{item.reason}</p>
      {/* Buttons, not underlined words (the office, 2026-12-02): the two things to do with a suggestion. */}
      {/* One under the other, each the card's width, until the card is wide enough for both on a line. */}
      <div className="mt-2 grid gap-1.5 @[19rem]:flex @[19rem]:flex-wrap @[19rem]:items-center">
        {onPick ? (
          <Button
            aria-pressed={onMap}
            className="h-7 px-2 text-xs"
            onClick={() => onPick(item)}
            size="sm"
            type="button"
            variant={onMap ? 'default' : 'outline'}
          >
            <MapPinIcon aria-hidden className="size-3.5" />
            Show on the map
          </Button>
        ) : null}
        <Popover onOpenChange={onOpen} open={open}>
          <PopoverTrigger asChild>
            <Button className="h-7 px-2 text-xs" size="sm" type="button" variant={open ? 'default' : 'outline'}>
              Open the work order
            </Button>
          </PopoverTrigger>
          {open ? <SuggestionPopover item={item} onClose={() => onOpen(false)} windows={windows} /> : null}
        </Popover>
      </div>
    </li>
  );
}
