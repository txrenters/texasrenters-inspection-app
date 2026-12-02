'use client';

import type { ScheduleDayItem } from '@texasrenters/shared';
import { XIcon } from 'lucide-react';
import { useState } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { businessTimeOfDay } from '@/lib/clock';
import { formatScheduledDate } from '@/lib/format';
import { useScheduleItemAction } from '@/lib/schedule-items';

import { PersonDisc } from './person-disc';

/** "1 hour", "1.5 hours", "45 minutes". */
export function durationWords(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(2).replace(/0$/, '')} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * A task's or an event's popup on the calendar (2026-12-01), in the shape of a
 * visit's: what it is, Completed for a task, its details, who, when, Delete.
 * It is the app's own, so there is nothing of Jobber's to open from it.
 */
export function ScheduleItemPopup({ item, onClose }: { item: ScheduleDayItem; onClose: () => void }) {
  const action = useScheduleItemAction();
  const [confirm, setConfirm] = useState(false);
  const task = item.kind === 'TASK';
  return (
    <div className="text-sm">
      <div className="flex items-center justify-end px-3 pt-2">
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onClose} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="space-y-3 px-4 pb-3">
        <div>
          <p className="text-heading leading-snug font-semibold">{item.title}</p>
          <p className="text-muted-foreground text-xs">{task ? 'Task' : 'Event'}</p>
        </div>
        {task ? (
          <label className="flex w-fit cursor-pointer items-center gap-2">
            <Checkbox
              checked={item.completed}
              disabled={action.isPending}
              onCheckedChange={(ticked) => action.mutate({ id: item.id, action: 'complete', completed: ticked === true })}
            />
            Completed
          </label>
        ) : null}
        {item.address ? (
          <section>
            <h3 className="font-semibold">Address</h3>
            <p className="text-muted-foreground mt-0.5">{item.address}</p>
          </section>
        ) : null}
        {item.details ? (
          <section>
            <h3 className="font-semibold">{task ? 'Instructions' : 'Details'}</h3>
            <p className="text-muted-foreground mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line">{item.details}</p>
          </section>
        ) : null}
        {task ? (
          <section>
            <h3 className="font-semibold">Team</h3>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {item.team.length ? (
                item.team.map((member) => (
                  <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5" key={member.technicianId}>
                    <PersonDisc name={member.name} />
                    <span className="truncate">{member.name}</span>
                  </span>
                ))
              ) : (
                <span className="text-muted-foreground">Unassigned</span>
              )}
            </div>
          </section>
        ) : null}
        <section>
          <h3 className="font-semibold">Start</h3>
          <p className="mt-0.5">{formatScheduledDate(item.date)}</p>
          <p>
            {businessTimeOfDay(item.startAt) ?? 'Anytime'} · {durationWords(item.durationMinutes)}
          </p>
        </section>
      </div>
      {item.mode === 'test' ? (
        <p className="bg-muted mx-3 mb-2 rounded-md px-3 py-2 text-xs" role="status">
          Test: saved in this app only.
        </p>
      ) : null}
      {action.isError ? (
        <p className="text-destructive mx-3 mb-2 text-xs" role="alert">
          {action.error instanceof Error ? action.error.message : 'It could not be changed.'}
        </p>
      ) : null}
      <div className="flex justify-end px-3 pb-3">
        <Button disabled={action.isPending} onClick={() => setConfirm(true)} size="sm" variant="outline">
          Delete
        </Button>
      </div>
      <AlertDialog onOpenChange={setConfirm} open={confirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this {task ? 'task' : 'event'}?</AlertDialogTitle>
            <AlertDialogDescription>
              {item.title}, {formatScheduledDate(item.date)}. It is taken off the Schedule.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => action.mutate({ id: item.id, action: 'delete' }, { onSuccess: onClose })}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
