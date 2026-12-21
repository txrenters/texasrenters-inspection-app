'use client';

import { taskTrackedMinutes, type ScheduleDayItem, type TaskPhoto } from '@texasrenters/shared';
import { XIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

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
import { cachedPhoto, loadPhoto } from '@/components/area-evidence/photo-cache';
import { Checkbox } from '@/components/ui/checkbox';
import { businessTimeOfDay, businessToday } from '@/lib/clock';
import { formatDuration, formatScheduledDate } from '@/lib/format';
import { scheduleItemPhotoPath, useJobberTaskComplete, useScheduleItemAction } from '@/lib/schedule-items';

import { PersonDisc } from './person-disc';

/** "1 hour", "1.5 hours", "45 minutes". */
export function durationWords(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(2).replace(/0$/, '')} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** A time of day in Texas, with its day when that is not the day the task is on. */
function clockTime(value: string, taskDay: string): string {
  const time = businessTimeOfDay(value) ?? '';
  const day = businessToday(new Date(value));
  return day === taskDay ? time : `${formatScheduledDate(day)}, ${time}`;
}

/**
 * What a task's clock says, when its time is tracked (2026-12-08): not started,
 * started and still running, or both ends and how long it ran.
 *
 * The clock is the phone's Start and Completed, as a job's Start job and End
 * job are. The office ticking Completed on one nobody started keeps no time,
 * and says so rather than showing a length nobody measured.
 */
export function trackedTimeWords(item: Pick<ScheduleDayItem, 'date' | 'startedAt' | 'completedAt' | 'completed'>): string {
  if (!item.startedAt) return item.completed ? 'Completed without being started on a phone: no time was kept.' : 'Not started';
  const started = clockTime(item.startedAt, item.date);
  const minutes = taskTrackedMinutes(item);
  if (minutes === null || !item.completedAt) return `Started ${started}`;
  return `${started} to ${clockTime(item.completedAt, item.date)} · ${minutes < 1 ? 'under a minute' : formatDuration(minutes * 60)}`;
}

/**
 * One of a task's photographs: this app's own stored copy, read through the
 * API once the popup is open and kept by the photo cache, so opening the same
 * task again asks for nothing. It opens whole in its own tab.
 */
function TaskPhotoTile({ itemId, taskDay, photo, number }: { itemId: string; taskDay: string; photo: TaskPhoto; number: number }) {
  const path = scheduleItemPhotoPath(itemId, photo.id);
  const [url, setUrl] = useState<string | null>(() => cachedPhoto(path));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    loadPhoto(path).then(
      (loaded) => {
        if (!gone) setUrl(loaded);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [path]);
  const words = `Photo ${number}${photo.takenBy ? `, by ${photo.takenBy}` : ''}, ${clockTime(photo.takenAt, taskDay)}`;
  if (!url)
    return (
      <span
        aria-label={failed ? `${words}: it could not be shown` : `${words}: loading`}
        className="bg-muted text-muted-foreground grid size-20 place-content-center rounded-md border text-xs"
        role="img"
      >
        {failed ? 'Unavailable' : ''}
      </span>
    );
  return (
    <a className="block" href={url} rel="noreferrer" target="_blank" title={words}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img alt={words} className="size-20 rounded-md border object-cover" decoding="async" src={url} />
    </a>
  );
}

/**
 * A task's or an event's popup on the calendar (2026-12-01), in the shape of a
 * visit's: what it is, Completed for a task, its details, who, when, Delete.
 * It is the app's own, so there is nothing of Jobber's to open from it.
 *
 * One of Jobber's own tasks (2026-12-08, "Key information") is shown in the
 * same popup. Its Completed is ticked here as in Jobber's popup (2026-12-21)
 * and sent to Jobber on the click; nothing else of it is changed here, and it
 * has no Delete. Its client and everyone Jobber has on it are as Jobber says.
 *
 * A task needs a photograph before it is completed (2026-12-08), taken on the
 * phone of whoever it is for: until one is there Completed cannot be ticked
 * here either, and the popup says why. The photographs are shown, and the
 * task's time when the office asked for it to be tracked.
 */
export function ScheduleItemPopup({ item, onClose }: { item: ScheduleDayItem; onClose: () => void }) {
  const action = useScheduleItemAction();
  const jobberTick = useJobberTaskComplete();
  const failed = action.isError ? action.error : jobberTick.isError ? jobberTick.error : null;
  const [confirm, setConfirm] = useState(false);
  const task = item.kind === 'TASK';
  const jobber = item.source === 'jobber';
  const team = jobber ? (item.jobberTeam ?? []).map((name) => ({ key: name, name })) : item.team.map((member) => ({ key: member.technicianId, name: member.name }));
  const photos = item.photos ?? [];
  // The same rule the server refuses by. One already completed can still be unticked.
  const needsPhoto = item.photoRequired === true && photos.length === 0 && !item.completed;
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
          <p className="text-muted-foreground text-xs">{jobber ? 'Task in Jobber' : task ? 'Task' : 'Event'}</p>
        </div>
        {jobber ? (
          <label className="flex w-fit cursor-pointer items-center gap-2">
            <Checkbox
              checked={item.completed}
              disabled={jobberTick.isPending}
              onCheckedChange={(ticked) => jobberTick.mutate({ id: item.id, completed: ticked === true })}
            />
            Completed
          </label>
        ) : task ? (
          <div>
            <label className={`flex w-fit items-center gap-2 ${needsPhoto ? 'text-muted-foreground' : 'cursor-pointer'}`}>
              <Checkbox
                checked={item.completed}
                disabled={action.isPending || needsPhoto}
                onCheckedChange={(ticked) => action.mutate({ id: item.id, action: 'complete', completed: ticked === true })}
              />
              Completed
            </label>
            {needsPhoto ? (
              <p className="text-muted-foreground mt-1 text-xs" data-testid="needs-photo">
                It needs a photo first. Whoever it is for adds one on their phone.
              </p>
            ) : null}
          </div>
        ) : null}
        {task && !jobber && item.trackTime ? (
          <section>
            <h3 className="font-semibold">Time</h3>
            <p className="mt-0.5">{trackedTimeWords(item)}</p>
          </section>
        ) : null}
        {task && !jobber && (item.photoRequired || photos.length > 0) ? (
          <section>
            <h3 className="font-semibold">Photos</h3>
            {photos.length ? (
              <ul className="mt-1 flex max-w-72 flex-wrap gap-1.5">
                {photos.map((photo, index) => (
                  <li key={photo.id}>
                    <TaskPhotoTile itemId={item.id} number={index + 1} photo={photo} taskDay={item.date} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground mt-0.5">None yet.</p>
            )}
          </section>
        ) : null}
        {item.address ? (
          <section>
            <h3 className="font-semibold">Address</h3>
            <p className="text-muted-foreground mt-0.5">{item.address}</p>
          </section>
        ) : null}
        {item.details ? (
          <section>
            <h3 className="font-semibold">{task && !jobber ? 'Instructions' : 'Details'}</h3>
            {jobber && item.client ? <p className="mt-0.5 font-medium">{item.client}</p> : null}
            <p className="text-muted-foreground mt-0.5 max-h-40 overflow-y-auto whitespace-pre-line">{item.details}</p>
          </section>
        ) : null}
        {task ? (
          <section>
            <h3 className="font-semibold">Team</h3>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {team.length ? (
                team.map((member) => (
                  <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-0.5" key={member.key}>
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
            {jobber && !item.startAt ? 'Anytime' : `${businessTimeOfDay(item.startAt) ?? 'Anytime'} · ${durationWords(item.durationMinutes)}`}
          </p>
        </section>
      </div>
      {item.mode === 'test' ? (
        <p className="bg-muted mx-3 mb-2 rounded-md px-3 py-2 text-xs" role="status">
          Test: saved in this app only.
        </p>
      ) : null}
      {failed ? (
        <p className="text-destructive mx-3 mb-2 text-xs" role="alert">
          {failed instanceof Error ? failed.message : 'It could not be changed.'}
        </p>
      ) : null}
      {jobber ? (
        <p className="bg-muted mx-3 mb-3 rounded-md px-3 py-2 text-xs" role="note">
          From Jobber. Completed is sent to Jobber; to change anything else, change it in Jobber.
        </p>
      ) : (
        <div className="flex justify-end px-3 pb-3">
          <Button disabled={action.isPending} onClick={() => setConfirm(true)} size="sm" variant="outline">
            Delete
          </Button>
        </div>
      )}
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
