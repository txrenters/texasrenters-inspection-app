'use client';

import { useState } from 'react';

import { KeptVisits } from '@/components/planning/plan-unschedule-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FieldDescription } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { businessToday, shiftDay } from '@/lib/clock';
import { formatShortDay } from '@/lib/planning';
import { usePlanUnpublishPreview } from '@/lib/planning-queries';

/** One visit, unpublished from its own window. */
export interface UnpublishOne {
  stopId: string;
  address: string | null;
  /** On the schedule: its inspection is deleted. Otherwise it only waits in Jobber with no day. */
  booked: boolean;
}

/**
 * Takes back what Publish did (the office, 2026-12-24: "an option to
 * unschedule/unbook or remove the published TBP too, meaning its schedules
 * should be deleted or removed and its booking on jobber").
 *
 * Beside "Unschedule pending visits", which keeps every Jobber job for the visit
 * to go back on. This one leaves nothing in Jobber, and once nothing of the
 * quarter is booked it is a draft again. Read back before anything is done.
 */
export function PlanUnpublishDialog({
  open,
  onOpenChange,
  planId,
  label,
  one = null,
  pending = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  planId: string | undefined;
  /** "Q4 2026". */
  label: string;
  /** The one visit to unpublish; null for every visit from a day on. */
  one?: UnpublishOne | null;
  pending?: boolean;
  onConfirm: (input: { from: string } | { stopIds: string[] }) => void;
}) {
  const today = businessToday();
  // Tomorrow by default, as for unscheduling: today's visits are usually under way.
  const [from, setFrom] = useState('');
  const day = from || shiftDay(today, 1);
  const preview = usePlanUnpublishPreview(planId, day, open && !one);
  const facts = preview.data;
  const total = (facts?.booked ?? 0) + (facts?.waiting ?? 0);

  const close = (next: boolean) => {
    if (!next) setFrom('');
    onOpenChange(next);
  };

  if (one)
    return (
      <Dialog onOpenChange={close} open={open}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Unpublish {one.address ?? 'this visit'}?</DialogTitle>
            <DialogDescription>
              {one.booked
                ? 'Its inspection is deleted here, and its visit is removed from Jobber with its job closed.'
                : 'Its visit is removed from Jobber’s Unscheduled list, and its job is closed.'}{' '}
              It stays on the plan, so &ldquo;Publish the rest&rdquo; would book it again as a new job.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => close(false)} type="button" variant="outline">
              Keep it
            </Button>
            <Button disabled={pending} onClick={() => onConfirm({ stopIds: [one.stopId] })} type="button" variant="destructive">
              {pending ? <Spinner /> : null}
              Unpublish
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Unpublish {label}</DialogTitle>
          <DialogDescription>
            Takes back what Publish did. Each visit nobody has started is deleted from the schedule and removed from
            Jobber, where its job is closed. The visits stay on the plan, to change and publish again. To keep the
            Jobber jobs, use &ldquo;Unschedule pending visits&rdquo; instead.
          </DialogDescription>
        </DialogHeader>

        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-medium">Visits from</legend>
          <DatePicker aria-label="First day to unpublish" min={today} onChange={setFrom} value={day} />
          <FieldDescription>Started, submitted and completed visits stay exactly as they are.</FieldDescription>
        </fieldset>

        {preview.isLoading ? (
          <Skeleton className="h-20 w-full rounded-lg" />
        ) : preview.error ? (
          <Alert variant="destructive">
            <AlertDescription>{preview.error.message}</AlertDescription>
          </Alert>
        ) : facts ? (
          <div className="grid gap-2 text-sm">
            {total === 0 ? (
              <p className="text-muted-foreground">Nothing is booked from {formatShortDay(day)} on.</p>
            ) : (
              <ul className="grid gap-1">
                {facts.booked ? (
                  <li>
                    <span className="font-medium">{facts.booked.toLocaleString()}</span> booked{' '}
                    {facts.booked === 1 ? 'visit leaves' : 'visits leave'} the schedule and Jobber
                    {facts.firstDay && facts.lastDay
                      ? ` (${formatShortDay(facts.firstDay)}${
                          facts.lastDay === facts.firstDay ? '' : ` – ${formatShortDay(facts.lastDay)}`
                        })`
                      : ''}
                  </li>
                ) : null}
                {facts.waiting ? (
                  <li>
                    <span className="font-medium">{facts.waiting.toLocaleString()}</span> with no day{' '}
                    {facts.waiting === 1 ? 'leaves' : 'leave'} Jobber&rsquo;s Unscheduled list
                  </li>
                ) : null}
              </ul>
            )}
            <KeptVisits kept={facts.kept} />
            {facts.jobberSwitchedOff ? (
              <Alert variant="destructive">
                <AlertDescription>
                  This server does not send changes to Jobber, so booked visits cannot be removed from it. Nothing can
                  be unpublished here until that is switched on.
                </AlertDescription>
              </Alert>
            ) : total ? (
              <>
                <p>
                  {facts.backToDraft
                    ? `Nothing of ${label} stays booked, so it becomes a draft again.`
                    : `Some visits stay booked, so ${label} stays published. “Publish the rest” would book these again.`}
                </p>
                <p className="text-muted-foreground text-xs">
                  Jobber is told 25 visits at a time, on each sync, so a whole quarter takes a while to clear there.
                </p>
              </>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button onClick={() => close(false)} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={pending || !facts || total === 0 || facts.jobberSwitchedOff}
            onClick={() => onConfirm({ from: day })}
            type="button"
            variant="destructive"
          >
            {pending ? <Spinner /> : null}
            Unpublish {total ? `${total.toLocaleString()} ` : ''}
            {total === 1 ? 'visit' : 'visits'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
