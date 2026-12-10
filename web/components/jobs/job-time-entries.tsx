'use client';

import {
  minutesBetween,
  timeAfter,
  timeEntryCostCents,
  type JobCostPerson,
  type JobTimeEntry,
  type JobberJobVisit,
} from '@texasrenters/shared';
import { PencilIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';
import { formatCurrency, formatDay } from '@/lib/format';
import { useRemoveJobTimeEntry, useSaveJobTimeEntry } from '@/lib/job-cost-queries';

export const NO_VISIT = 'none';

/** "1h 30m". */
export const durationWords = (minutes: number) =>
  [Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)}h` : null, minutes % 60 ? `${minutes % 60}m` : null].filter(Boolean).join(' ') || '0m';

/** Dollars as typed, "25" or "$25.50", in cents; null when it is not an amount. */
export function centsOf(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

export const dollarsOf = (cents: number) => (cents / 100).toFixed(2);

/**
 * The time entered on this job in this app (the office, 2026-12-10, with
 * Jobber's "Add Time Entry": "the other two here on app in our database"),
 * under Jobber's own in the Labor box: each tagged as this app's, with its
 * cost, and a pencil and a bin for whoever may manage inspections. Nothing
 * here is sent to Jobber, and none of it is on the Timesheet.
 */
export function JobTimeEntries({
  jobberJobId,
  entries,
  people,
  visits,
}: {
  jobberJobId: string;
  entries: JobTimeEntry[];
  people: JobCostPerson[];
  visits: JobberJobVisit[];
}) {
  const canManage = usePermissions().has('inspections:manage');
  const remove = useRemoveJobTimeEntry(jobberJobId);
  const [editing, setEditing] = useState<JobTimeEntry | 'new' | null>(null);
  const visitName = (id: string | null) => (id ? (visits.find((visit) => visit.jobberVisitId === id)?.title ?? 'A visit') : null);

  return (
    <div className="space-y-2">
      {entries.length ? (
        <div className="overflow-x-auto">
          <Table aria-label="Time added in this app">
            <TableHeader>
              <TableRow>
                <TableHead>Team</TableHead>
                <TableHead>Notes</TableHead>
                <TableHead>Date</TableHead>
                <TableHead className="text-right">Duration</TableHead>
                <TableHead className="text-right">Cost</TableHead>
                {canManage ? <TableHead className="w-20" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>
                    <p className="font-medium">{entry.person.name}</p>
                    <Badge className="mt-0.5" variant="outline">
                      Added in this app
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-pre-line">
                    {entry.note ?? ''}
                    {visitName(entry.jobberVisitId) ? <p className="text-muted-foreground text-xs">For {visitName(entry.jobberVisitId)}</p> : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDay(entry.date, 'long')}
                    {entry.startTime ? (
                      <p className="text-muted-foreground">{entry.endTime ? `${entry.startTime} – ${entry.endTime}` : `From ${entry.startTime}`}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{durationWords(entry.minutes)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCurrency(entry.totalCostCents / 100)}
                    <p className="text-muted-foreground text-xs">{formatCurrency(entry.costPerHourCents / 100)}/h</p>
                  </TableCell>
                  {canManage ? (
                    <TableCell className="text-right whitespace-nowrap">
                      <Button aria-label={`Edit ${entry.person.name}'s time`} onClick={() => setEditing(entry)} size="icon" variant="ghost">
                        <PencilIcon />
                      </Button>
                      <Button
                        aria-label={`Delete ${entry.person.name}'s time`}
                        disabled={remove.isPending}
                        onClick={() =>
                          remove.mutate(entry.id, {
                            onSuccess: () => toast.success('Time entry deleted'),
                            onError: (error) => toast.error(error instanceof Error ? error.message : 'It could not be deleted.'),
                          })
                        }
                        size="icon"
                        variant="ghost"
                      >
                        <Trash2Icon />
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {canManage ? (
        <div className="flex justify-end">
          <Button className="h-auto p-0" onClick={() => setEditing('new')} variant="link">
            Add Time Entry
          </Button>
        </div>
      ) : null}
      {editing ? (
        <TimeEntryDialog
          entry={editing === 'new' ? null : editing}
          jobberJobId={jobberJobId}
          onClose={() => setEditing(null)}
          people={people}
          visits={visits}
        />
      ) : null}
    </div>
  );
}

/** Jobber's "New time entry", in this app: the start and end make the hours, or the hours make the end. */
function TimeEntryDialog({
  jobberJobId,
  entry,
  people,
  visits,
  onClose,
}: {
  jobberJobId: string;
  entry: JobTimeEntry | null;
  people: JobCostPerson[];
  visits: JobberJobVisit[];
  onClose: () => void;
}) {
  const save = useSaveJobTimeEntry(jobberJobId);
  const [personId, setPersonId] = useState(entry?.person.id ?? '');
  const [rate, setRate] = useState(entry ? dollarsOf(entry.costPerHourCents) : '0.00');
  const [visitId, setVisitId] = useState(entry?.jobberVisitId ?? NO_VISIT);
  const [date, setDate] = useState(entry?.date ?? businessToday());
  const [start, setStart] = useState(entry ? (entry.startTime ?? '') : '09:00');
  const [end, setEnd] = useState(entry ? (entry.endTime ?? '') : '17:00');
  const [hours, setHours] = useState(String(Math.floor((entry?.minutes ?? 480) / 60)));
  const [minutes, setMinutes] = useState(String((entry?.minutes ?? 480) % 60));
  const [note, setNote] = useState(entry?.note ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  const total = Number(hours || 0) * 60 + Number(minutes || 0);
  const rateCents = centsOf(rate);
  const cost = rateCents === null || !Number.isFinite(total) ? null : timeEntryCostCents(total, rateCents);

  // The times make the hours, as in Jobber.
  const takeTimes = (nextStart: string, nextEnd: string) => {
    const between = minutesBetween(nextStart, nextEnd);
    if (between === null) return;
    setHours(String(Math.floor(between / 60)));
    setMinutes(String(between % 60));
  };
  // And the hours move the end, while there is a start.
  const takeDuration = (nextHours: string, nextMinutes: string) => {
    const length = Number(nextHours || 0) * 60 + Number(nextMinutes || 0);
    if (!start || !Number.isInteger(length) || length < 1) return;
    setEnd(timeAfter(start, length) ?? '');
  };

  const submit = () => {
    setProblem(null);
    if (!personId) return setProblem('Choose the employee.');
    if (rateCents === null) return setProblem('Give the cost per hour as an amount, like 25.00.');
    if (!Number.isInteger(total) || total < 1 || total > 24 * 60) return setProblem('The time is at least a minute and at most a day.');
    if (end && !start) return setProblem('Give the start time too, or neither.');
    if (start && end && minutesBetween(start, end) === null) return setProblem('The end time is after the start time.');
    save.mutate(
      {
        id: entry?.id,
        input: {
          personId,
          date,
          startTime: start || null,
          endTime: start && end ? end : null,
          minutes: total,
          costPerHourCents: rateCents,
          jobberVisitId: visitId === NO_VISIT ? null : visitId,
          note: note.trim() || null,
        },
      },
      {
        onSuccess: () => {
          toast.success(entry ? 'Time entry saved' : 'Time entry added', { description: 'In this app only. Nothing was sent to Jobber.' });
          onClose();
        },
        onError: (error) => setProblem(error instanceof Error ? error.message : 'It could not be saved.'),
      },
    );
  };

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{entry ? 'Edit time entry' : 'New time entry'}</DialogTitle>
          <DialogDescription>Kept in this app with the job. It is not sent to Jobber, and not on the Timesheet.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="time-employee">Employee</FieldLabel>
            <Select onValueChange={setPersonId} value={personId}>
              <SelectTrigger id="time-employee">
                <SelectValue placeholder="Employee" />
              </SelectTrigger>
              <SelectContent>
                {people.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="time-rate">Employee cost per hour ($)</FieldLabel>
            <Input id="time-rate" inputMode="decimal" onChange={(event) => setRate(event.target.value)} value={rate} />
            <p className="text-muted-foreground text-xs">Total cost: {cost === null ? '—' : formatCurrency(cost / 100)}</p>
          </Field>
          <Field>
            <FieldLabel htmlFor="time-visit">Visit</FieldLabel>
            <Select onValueChange={setVisitId} value={visitId}>
              <SelectTrigger id="time-visit">
                <SelectValue placeholder="Select visit" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_VISIT}>No visit</SelectItem>
                {visits.map((visit) => (
                  <SelectItem key={visit.jobberVisitId} value={visit.jobberVisitId}>
                    {visit.date ? `${formatDay(visit.date)} · ` : ''}
                    {visit.title ?? 'Visit'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="time-date">Start date</FieldLabel>
            <Input id="time-date" onChange={(event) => setDate(event.target.value)} type="date" value={date} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="time-start">Start time</FieldLabel>
              <Input
                id="time-start"
                onChange={(event) => {
                  setStart(event.target.value);
                  takeTimes(event.target.value, end);
                }}
                type="time"
                value={start}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="time-end">End time</FieldLabel>
              <Input
                id="time-end"
                onChange={(event) => {
                  setEnd(event.target.value);
                  takeTimes(start, event.target.value);
                }}
                type="time"
                value={end}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="time-hours">Hours</FieldLabel>
              <Input
                id="time-hours"
                inputMode="numeric"
                max={24}
                min={0}
                onChange={(event) => {
                  setHours(event.target.value);
                  takeDuration(event.target.value, minutes);
                }}
                type="number"
                value={hours}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="time-minutes">Minutes</FieldLabel>
              <Input
                id="time-minutes"
                inputMode="numeric"
                max={59}
                min={0}
                onChange={(event) => {
                  setMinutes(event.target.value);
                  takeDuration(hours, event.target.value);
                }}
                type="number"
                value={minutes}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="time-notes">Notes</FieldLabel>
            <Textarea id="time-notes" onChange={(event) => setNote(event.target.value)} value={note} />
          </Field>
          {problem ? (
            <p className="text-destructive text-sm" role="alert">
              {problem}
            </p>
          ) : null}
        </FieldGroup>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
