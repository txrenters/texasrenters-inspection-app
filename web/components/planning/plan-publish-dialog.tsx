'use client';

import type { PlanPublishCheck } from '@texasrenters/shared';
import { RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { businessToday } from '@/lib/clock';
import { formatShortDay } from '@/lib/planning';
import {
  usePlanPublishCheck,
  usePlanStartPreview,
  type PlanInspectionType,
  type PlanStartInput,
  type PlanStartPreview,
} from '@/lib/planning-queries';

/** "1 day", "45 days". */
const counted = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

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
 *
 * And first, whether the plan still matches the package (2026-12-23: the Group
 * maker had 406 properties and this button said 397). A plan keeps the visits
 * it was built with; who joined and left since is said here, with the rebuild
 * that brings it up to date, and only the visits still to be made are counted.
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
  onRebuild,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  planId: string | undefined;
  /** "Q1 2027". */
  label: string;
  /** The visits that become inspections. */
  planned: readonly { id: string; inspectionType: PlanInspectionType }[];
  /** Visits with no day, which go to Jobber without one. */
  unplaced: readonly { id: string }[];
  /** The plan's own answer. */
  useMondays?: boolean;
  pending?: boolean;
  /** Publish, moving the days to this start first; null when they stay where they are. */
  onPublish: (start: PlanStartInput | null) => void;
  /** Move the days and publish nothing. */
  onMove: (start: PlanStartInput) => void;
  /** Go and build the plan again instead. */
  onRebuild: () => void;
}) {
  // Left out until the office chooses, so the server answers with the plan's own.
  const [startsOn, setStartsOn] = useState<string>();
  const [mondays, setMondays] = useState<boolean>();
  const preview = usePlanStartPreview(planId, { startsOn, useMondays: mondays }, open);
  const check = usePlanPublishCheck(planId, open);
  // An answer that could not be renewed is the last time's, not today's.
  const unchecked = !check.data || check.isFetching || Boolean(check.error);
  const left = new Set(check.data?.left.stopIds);
  const booking = planned.filter((visit) => !left.has(visit.id));
  const hvac = booking.filter((visit) => visit.inspectionType === 'HVAC').length;
  const withoutDay = unplaced.filter((visit) => !left.has(visit.id)).length;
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
            This creates {booking.length.toLocaleString()} inspections — {hvac.toLocaleString()} HVAC
            and {(booking.length - hvac).toLocaleString()} occupied —
            on their planned days, assigned to their technicians, and queues each visit to be booked
            in Jobber with the office&rsquo;s Details.
            {withoutDay
              ? ` The ${withoutDay.toLocaleString()} visits with no day go to Jobber with no day on them, for you to schedule there; each comes back here as an inspection once it has one.`
              : ''}{' '}
            There is no bulk undo.
          </DialogDescription>
        </DialogHeader>

        {check.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {check.error.message}
              <Button
                className="mt-2"
                onClick={() => void check.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : check.data ? (
          <PackageChanged
            check={check.data}
            disabled={pending}
            onRebuild={() => {
              close(false);
              onRebuild();
            }}
          />
        ) : null}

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
            disabled={pending || reading || !fits || unchecked || check.data?.bookable === 0}
            onClick={() => onPublish(start)}
            type="button"
          >
            {pending ? <Spinner /> : null}
            Publish {booking.length.toLocaleString()} inspections
            {withoutDay ? ` and ${withoutDay.toLocaleString()} unscheduled` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Who joined and left the package since the plan was built; nothing at all when it still matches. */
function PackageChanged({
  check: { builtAt, joined, left, previousLease },
  disabled,
  onRebuild,
}: {
  check: PlanPublishCheck;
  disabled: boolean;
  onRebuild: () => void;
}) {
  if (!joined && !left.stopIds.length && !previousLease) return null;
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>
        The benefit package has changed since this plan was built on{' '}
        {formatShortDay(businessToday(new Date(builtAt)))}
      </AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {joined ? (
            <li>
              {counted(joined, 'property', 'properties')} joined and {joined === 1 ? 'has' : 'have'} no
              visit in it.
            </li>
          ) : null}
          {left.stopIds.length ? (
            <li>
              {counted(left.properties, 'property', 'properties')} left.{' '}
              {left.properties === 1 ? 'Its' : 'Their'}{' '}
              {left.stopIds.length === 1 ? 'visit' : `${left.stopIds.length.toLocaleString()} visits`} will
              not be booked.
            </li>
          ) : null}
          {previousLease ? (
            <li>
              {counted(previousLease, 'visit')} {previousLease === 1 ? 'is' : 'are'} for a lease that has
              ended: {previousLease === 1 ? 'it' : 'they'} may be refused, or booked with its details.
            </li>
          ) : null}
        </ul>
        <p>
          Rebuild to bring the plan up to date. Visits changed by hand stay as they are. The Coverage tab
          lists the properties.
        </p>
        <Button className="mt-2" disabled={disabled} onClick={onRebuild} size="sm" type="button" variant="outline">
          <RefreshCwIcon />
          Rebuild
        </Button>
      </AlertDescription>
    </Alert>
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
