'use client';

import { useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { formatShortDay } from '@/lib/planning';
import {
  usePlanStartPreview,
  type PlanStartInput,
  type PlanStartPreview,
} from '@/lib/planning-queries';

/** "1 day", "45 days". */
const counted = (count: number, one: string) =>
  `${count.toLocaleString()} ${one}${count === 1 ? '' : 's'}`;

/** "Dec 22 – Mar 11", or the one day. */
const span = (first: string, last: string) =>
  first === last ? formatShortDay(first) : `${formatShortDay(first)} – ${formatShortDay(last)}`;

/**
 * Publishing a quarter, from the day the office chooses (2026-12-19: "we should
 * have an option if we want to publish this TBP, we should have a full control
 * to the date like for example we wanted to move the date start").
 *
 * Until then it booked every visit on the day the draft was built with, one that
 * had gone by included, and only a rebuild -- which groups the visits again --
 * gave another. Here each day keeps its visits, their order and its technician,
 * and only its date moves; what that does is read back as each date is tried.
 * A start too late for every day to fit is held, with the latest that does (the
 * office's choice, 2026-12-19), rather than leaving visits without a day.
 */
export function PlanPublishDialog({
  open,
  onOpenChange,
  planId,
  label,
  planned,
  unplaced,
  useMondays: planUseMondays = false,
  pending = false,
  onPublish,
  onMove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  planId: string | undefined;
  /** "Q1 2027". */
  label: string;
  /** The visits that become inspections. */
  planned: { total: number; hvac: number; occupied: number };
  /** Visits with no day, which go to Jobber without one. */
  unplaced: number;
  /** The plan's own answer. */
  useMondays?: boolean;
  pending?: boolean;
  /** Publish, moving the days to this start first; null when they stay where they are. */
  onPublish: (start: PlanStartInput | null) => void;
  /** Move the days and publish nothing. */
  onMove: (start: PlanStartInput) => void;
}) {
  // Left out until the office chooses, so the server answers with the plan's own.
  const [startsOn, setStartsOn] = useState<string>();
  const [mondays, setMondays] = useState<boolean>();
  const preview = usePlanStartPreview(planId, { startsOn, useMondays: mondays }, open);
  const facts = preview.data;
  const useMondays = mondays ?? facts?.useMondays ?? planUseMondays;
  // The days shown are from another date, or from before this window was opened.
  const reading = preview.isPlaceholderData || preview.isFetching;
  const fits = facts?.unfit.days === 0;
  const movable = facts ? facts.days + facts.withoutTechnician.visits : 0;
  const start: PlanStartInput | null =
    facts &&
    movable > 0 &&
    (facts.moved + facts.withoutTechnician.moved > 0 || facts.useMondays !== planUseMondays)
      ? { startsOn: facts.startsOn, useMondays: facts.useMondays }
      : null;

  const close = (next: boolean) => {
    if (!next) {
      setStartsOn(undefined);
      setMondays(undefined);
    }
    onOpenChange(next);
  };

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Publish {label}?</DialogTitle>
          <DialogDescription>
            This creates {planned.total.toLocaleString()} inspections —{' '}
            {planned.hvac.toLocaleString()} HVAC and {planned.occupied.toLocaleString()} occupied —
            on their planned days, assigned to their technicians, and queues each visit to be booked
            in Jobber with the office&rsquo;s Details.
            {unplaced
              ? ` The ${unplaced.toLocaleString()} visits with no day go to Jobber with no day on them, for you to schedule there; each comes back here as an inspection once it has one.`
              : ''}{' '}
            There is no bulk undo.
          </DialogDescription>
        </DialogHeader>

        {preview.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {preview.error.message}
              <Button
                className="mt-2"
                onClick={() => void preview.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : !facts ? (
          <Skeleton className="h-40 w-full rounded-lg" />
        ) : movable === 0 ? null : (
          <>
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-2 text-sm font-medium">First visit day</legend>
              <DatePicker
                aria-label="First visit day"
                disabled={pending}
                max={facts.latest}
                min={facts.earliest}
                // Cleared, it is the plan's own again.
                onChange={(date) => setStartsOn(date || undefined)}
                value={startsOn ?? facts.startsOn}
              />
            </fieldset>

            <label className="hover:bg-accent/60 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2">
              <Checkbox
                checked={useMondays}
                className="mt-0.5"
                disabled={pending}
                onCheckedChange={(checked) => setMondays(checked === true)}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Visit on Mondays too</span>
                <span className="text-muted-foreground block text-xs">
                  {useMondays
                    ? 'Every Monday is a visit day like the rest of the week.'
                    : 'Mondays from the second week are kept free for rescheduled visits.'}
                </span>
              </span>
            </label>

            {fits ? (
              <WhereTheDaysGo facts={facts} reading={reading} />
            ) : (
              <DoesNotFit
                disabled={pending}
                facts={facts}
                onChoose={(date, withMondays) => {
                  setStartsOn(date);
                  if (withMondays) setMondays(true);
                }}
              />
            )}
          </>
        )}

        <DialogFooter>
          <Button onClick={() => close(false)} type="button" variant="outline">
            Not yet
          </Button>
          {fits && start ? (
            <Button
              disabled={pending || reading}
              onClick={() => onMove(start)}
              type="button"
              variant="outline"
            >
              Move the days only
            </Button>
          ) : null}
          <Button
            disabled={pending || reading || !fits}
            onClick={() => onPublish(start)}
            type="button"
          >
            {pending ? <Spinner /> : null}
            Publish {planned.total.toLocaleString()} inspections
            {unplaced ? ` and ${unplaced.toLocaleString()} unscheduled` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the start chosen does to the days, in a few lines. */
function WhereTheDaysGo({ facts, reading }: { facts: PlanStartPreview; reading: boolean }) {
  const { kept } = facts;
  const keptDays = kept.moveOuts + kept.placedByHand + kept.booked;
  const now =
    facts.currentFirst && facts.currentLast ? span(facts.currentFirst, facts.currentLast) : null;
  const then = facts.first && facts.last ? span(facts.first, facts.last) : null;
  return (
    <div
      aria-busy={reading}
      className={reading ? 'grid gap-1.5 text-sm opacity-60' : 'grid gap-1.5 text-sm'}
    >
      {facts.days > 0 ? (
        <p role="status">
          {facts.moved === 0 ? (
            `${counted(facts.days, 'day')}, ${then}, as they are on the calendar now.`
          ) : (
            <>
              <span className="font-medium">
                {facts.moved === facts.days
                  ? `${counted(facts.days, 'day')} ${facts.days === 1 ? 'moves' : 'move'} to ${then}`
                  : `${facts.moved.toLocaleString()} of ${counted(facts.days, 'day')} move; they run ${then}`}
              </span>
              {now ? ` (now ${now})` : ''}. Each keeps the same visits, order and technician.
            </>
          )}
        </p>
      ) : null}
      {facts.withoutTechnician.moved ? (
        <p className="text-muted-foreground">
          {counted(facts.withoutTechnician.moved, 'visit')} with a day but no technician{' '}
          {facts.withoutTechnician.moved === 1 ? 'moves' : 'move'} too, from before the first visit
          day.
        </p>
      ) : null}
      {facts.gone ? (
        <p className="text-muted-foreground">
          {counted(facts.gone, 'visit')} {facts.gone === 1 ? 'is' : 'are'} planned on a day that has
          gone by, so the days move on from it.
        </p>
      ) : null}
      {facts.first && facts.first > facts.startsOn ? (
        <p className="text-muted-foreground">
          Nobody goes out on {formatShortDay(facts.startsOn)}, so the first visits are on{' '}
          {formatShortDay(facts.first)}.
        </p>
      ) : null}
      {facts.moved > 0 && keptDays > 0 ? (
        <p className="text-muted-foreground">
          {counted(keptDays, 'day')} {keptDays === 1 ? 'keeps its' : 'keep their'} date:{' '}
          {[
            kept.moveOuts
              ? `${kept.moveOuts.toLocaleString()} built around a move-out or move-in`
              : null,
            kept.placedByHand ? `${kept.placedByHand.toLocaleString()} placed by hand` : null,
            kept.booked ? `${kept.booked.toLocaleString()} with a visit already booked` : null,
          ]
            .filter(Boolean)
            .join(', ')}
          .
        </p>
      ) : null}
      {facts.alreadyBooked.visits ? (
        <p className="text-warning">
          On {facts.alreadyBooked.days.toLocaleString()} of these days the technician already has
          other visits ({facts.alreadyBooked.visits.toLocaleString()}).
        </p>
      ) : null}
    </div>
  );
}

/** A start too late for the quarter, and the latest ones every day fits from. */
function DoesNotFit({
  facts,
  disabled,
  onChoose,
}: {
  facts: PlanStartPreview;
  disabled: boolean;
  onChoose: (startsOn: string, withMondays: boolean) => void;
}) {
  const latest = facts.useMondays ? facts.latestStartWithMondays : facts.latestStart;
  const withMondays =
    !facts.useMondays && facts.latestStartWithMondays !== latest
      ? facts.latestStartWithMondays
      : null;
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>
          From {formatShortDay(facts.startsOn)}, {counted(facts.unfit.days, 'day')} (
          {counted(facts.unfit.visits, 'visit')}) would have no day left before the quarter ends on{' '}
          {formatShortDay(facts.latest)}.
          {latest || withMondays
            ? ''
            : facts.earliest > facts.latest
              ? ' The quarter has ended, so its days cannot be moved.'
              : ' No start leaves room for every day: rebuild with more technicians, or more visits a day.'}
        </p>
        {latest || withMondays ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {latest ? (
              <Button
                disabled={disabled}
                onClick={() => onChoose(latest, false)}
                size="sm"
                type="button"
                variant="outline"
              >
                Start {formatShortDay(latest)}
              </Button>
            ) : null}
            {withMondays ? (
              <Button
                disabled={disabled}
                onClick={() => onChoose(withMondays, true)}
                size="sm"
                type="button"
                variant="outline"
              >
                Start {formatShortDay(withMondays)}, with Mondays
              </Button>
            ) : null}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
