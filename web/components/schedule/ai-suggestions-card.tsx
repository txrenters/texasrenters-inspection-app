'use client';

import type { WorkOrderSuggestion, WorkOrderSuggestionList } from '@texasrenters/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightIcon, CalendarIcon, MapPinIcon, SparklesIcon, XIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { formatScheduledDate } from '@/lib/format';
import { cn } from '@/lib/utils';

import { PersonDisc } from './person-disc';
import { WorkOrderTag } from './work-order-tag';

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
 * It suggests and nothing more. Nobody is assigned from here; a suggestion
 * opens its work order, where a person assigns as before.
 *
 * A click on a suggestion points to its property on the map beside it (the
 * office, 2026-12-01: "it should show there, like point it to map"). Picking
 * one asks the server nothing: the card only says which was picked.
 */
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
  const picks = items.filter((item) => item.kind === 'SUGGESTED');
  const stuck = items.filter((item) => item.kind !== 'SUGGESTED');

  return (
    <section
      aria-label="AI suggestions"
      className={cn(
        'bg-card flex min-h-40 min-w-0 flex-col overflow-hidden rounded-xl border',
        // In its own column it is as tall as the screen allows, and stays in view as the calendar scrolls.
        'max-h-[calc(100svh-var(--app-header-height)-2rem)] lg:sticky lg:top-[calc(var(--app-header-height)+1rem)]',
        // Under the calendar, with the map beside it, it is as tall as the map.
        beside && 'h-[28rem] lg:h-auto',
      )}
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
        Who the matcher would send to each work order nobody is on, and on which day. Nothing is assigned from here.
      </p>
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
        ) : (
          <>
            {picks.length ? (
              <ul aria-label="Suggested" className="flex flex-col gap-2">
                {picks.map((item) => (
                  <Suggestion item={item} key={item.inspectionId} onPick={onPick} picked={item.inspectionId === pickedId} />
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
                    <Suggestion item={item} key={item.inspectionId} onPick={onPick} picked={item.inspectionId === pickedId} />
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
    </section>
  );
}

/** Why the suggested day, in the office's words. */
export function dayWords(item: WorkOrderSuggestion): string {
  const beside = item.near ? `beside ${item.near.property}, ${item.near.miles} mi away` : null;
  if (item.emergency)
    return item.overdue
      ? `Created ${formatScheduledDate(item.created)}: an emergency is done the same day`
      : ['An emergency is done the day it is created', beside].filter(Boolean).join(', ');
  const due = `due by ${formatScheduledDate(item.dueBy)}`;
  if (item.overdue) return `Was ${due}: the first day now possible`;
  if (item.dayRule === 'CLUSTER' && item.near)
    return `${item.technician?.name ?? 'The technician'} is ${item.near.miles} mi away that day, at ${item.near.property} · ${due}`;
  return `The first day the rules allow, with nothing of theirs nearby · ${due}`;
}

function Suggestion({
  item,
  picked: onMap = false,
  onPick,
}: {
  item: WorkOrderSuggestion;
  /** The map is pointing to this one. */
  picked?: boolean;
  onPick?: (item: WorkOrderSuggestion) => void;
}) {
  const picked = item.kind === 'SUGGESTED' && item.technician;
  return (
    <li
      aria-current={onMap ? 'true' : undefined}
      className={cn(
        'rounded-lg border-l-[3px] px-3 py-2 text-sm',
        picked ? 'border-primary bg-primary/5' : 'border-warning bg-warning/5',
        // An emergency is red, so it is seen before the rest (the office, 2026-12-01).
        item.emergency && 'border-destructive bg-destructive/10',
        onPick && 'cursor-pointer',
        onMap && 'ring-primary ring-2',
      )}
      // Anywhere on it but its own links and buttons, which do what they say.
      onClick={(event) => {
        if (onPick && !(event.target as HTMLElement).closest('a, button')) onPick(item);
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
      {/* The day to do it, by the office's rules, and why that day. */}
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
        <CalendarIcon aria-hidden className="text-primary size-3.5 shrink-0" />
        <span className="text-heading font-medium">{formatScheduledDate(item.suggestedDate)}</span>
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
      </p>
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
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        {onPick ? (
          <button
            aria-pressed={onMap}
            className="text-primary inline-flex items-center gap-1 text-xs font-medium underline underline-offset-2"
            onClick={() => onPick(item)}
            type="button"
          >
            <MapPinIcon aria-hidden className="size-3.5" />
            Show on the map
          </button>
        ) : null}
        <Link className="text-primary text-xs font-medium underline underline-offset-2" href={`/inspections/${item.inspectionId}`}>
          Open the work order
        </Link>
      </div>
    </li>
  );
}
