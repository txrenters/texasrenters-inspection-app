'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  JOB_VISITS_MOST,
  jobVisitDays,
  type JobVisitRepeatUnit,
  type JobVisitsCreated,
  type JobberJobDetails,
  type JobberPerson,
} from '@texasrenters/shared';
import { PlusIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { PersonDisc } from '@/components/schedule/person-disc';
import { TeamPicker } from '@/components/schedule/team-picker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { usePermissions } from '@/lib/auth';
import { businessToday } from '@/lib/clock';

const JOBBER = '/api/v1/admin/integrations/jobber';
const UNIT_WORDS: Record<JobVisitRepeatUnit, string> = { DAY: 'days', WEEK: 'weeks', MONTH: 'months' };

/**
 * Jobber's "+" beside Scheduled visits, on a job's page here (the office,
 * 2026-12-10, with Jobber's "Add Single Visit / Add Multiple Visits" and its
 * "Add a visit" window: "the visit can still sync with jobber ... so the visit
 * mirror with jobber"). Save sends the visits to Jobber at once; the page
 * then reads the job from Jobber again.
 *
 * For whoever may manage inspections, as the Schedule's New job.
 */
export function AddJobVisits({ job }: { job: JobberJobDetails }) {
  const canManage = usePermissions().has('inspections:manage');
  const [open, setOpen] = useState<'single' | 'multiple' | null>(null);
  if (!canManage) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="Add visits" size="icon" variant="outline">
            <PlusIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setOpen('single')}>Add Single Visit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setOpen('multiple')}>Add Multiple Visits</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open ? <AddVisitDialog job={job} multiple={open === 'multiple'} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** The title Jobber puts in the window: the job's latest visit's, else the job's own. */
const titleFor = (job: JobberJobDetails) => job.visits?.find((visit) => visit.title)?.title ?? job.title ?? '';

export function AddVisitDialog({ job, multiple, onClose }: { job: JobberJobDetails; multiple: boolean; onClose: () => void }) {
  const client = useQueryClient();
  // One press of Save, however often it is pressed: made once, as the window opens.
  const [requestKey] = useState(() => crypto.randomUUID());
  const today = businessToday();
  const [title, setTitle] = useState(titleFor(job));
  const [instructions, setInstructions] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [anytime, setAnytime] = useState(true);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [team, setTeam] = useState<JobberPerson[]>([]);
  const [every, setEvery] = useState('1');
  const [unit, setUnit] = useState<JobVisitRepeatUnit>('WEEK');
  const [until, setUntil] = useState(today);
  const [problem, setProblem] = useState<string | null>(null);

  const repeat = multiple ? { every: Number(every), unit, until } : null;
  const validRepeat = !repeat || (Number.isInteger(repeat.every) && repeat.every >= 1 && repeat.every <= 12 && until >= startDate);
  const days = validRepeat ? jobVisitDays(startDate, repeat) : [];

  const save = useMutation({
    mutationFn: () =>
      api<JobVisitsCreated>(`${JOBBER}/jobs/visits?id=${encodeURIComponent(job.jobberJobId)}`, {
        method: 'POST',
        body: JSON.stringify({
          requestKey,
          title: title.trim(),
          instructions,
          startDate,
          endDate,
          anytime,
          startTime: anytime ? null : startTime,
          endTime: anytime ? null : endTime,
          teamJobberUserIds: team.map((person) => person.jobberUserId),
          repeat,
        }),
      }),
    onSuccess: (result) => {
      toast.success(result.jobberVisitIds.length === 1 ? 'Visit added in Jobber' : `${result.jobberVisitIds.length} visits added in Jobber`);
      void client.invalidateQueries({ queryKey: ['admin', 'jobber', 'job', job.jobberJobId] });
      onClose();
    },
    onError: (error) => setProblem(error instanceof Error ? error.message : 'Jobber could not be reached.'),
  });

  const submit = () => {
    setProblem(null);
    if (!title.trim()) return setProblem('Give the visit a title.');
    if (endDate < startDate) return setProblem('The end date is on or after the start date.');
    if (!anytime && endDate === startDate && endTime <= startTime) return setProblem('The end time is after the start time.');
    if (!validRepeat) return setProblem('Repeat every 1 to 12, until a day on or after the start.');
    if (days.length > JOB_VISITS_MOST) return setProblem(`At most ${JOB_VISITS_MOST} visits at once.`);
    save.mutate();
  };

  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{multiple ? 'Add multiple visits' : 'Add a visit'}</DialogTitle>
          <DialogDescription>Saved in Jobber at once, on job #{job.number ?? '—'}. Nobody is notified by Jobber.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_14rem]">
          <div className="grid gap-4">
            <Field>
              <FieldLabel htmlFor="visit-title">Title</FieldLabel>
              <Input id="visit-title" maxLength={255} onChange={(event) => setTitle(event.target.value)} value={title} />
            </Field>
            <Field>
              <FieldLabel htmlFor="visit-instructions">Instructions</FieldLabel>
              <Textarea id="visit-instructions" onChange={(event) => setInstructions(event.target.value)} value={instructions} />
            </Field>
            <section className="grid gap-2">
              <h3 className="font-semibold">Schedule</h3>
              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="visit-start-date">Start date</FieldLabel>
                  <Input
                    id="visit-start-date"
                    onChange={(event) => {
                      setStartDate(event.target.value);
                      // A one-day visit stays one day when its day moves: moved
                      // earlier, its end used to stay on the old day and the
                      // visit quietly spanned two (2026-12-15).
                      if (endDate < event.target.value || endDate === startDate) setEndDate(event.target.value);
                    }}
                    type="date"
                    value={startDate}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="visit-end-date">End date</FieldLabel>
                  <Input id="visit-end-date" min={startDate} onChange={(event) => setEndDate(event.target.value)} type="date" value={endDate} />
                </Field>
                {anytime ? null : (
                  <>
                    <Field>
                      <FieldLabel htmlFor="visit-start-time">Start time</FieldLabel>
                      <Input id="visit-start-time" onChange={(event) => setStartTime(event.target.value)} type="time" value={startTime} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="visit-end-time">End time</FieldLabel>
                      <Input id="visit-end-time" onChange={(event) => setEndTime(event.target.value)} type="time" value={endTime} />
                    </Field>
                  </>
                )}
              </div>
              <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={anytime} onCheckedChange={(ticked) => setAnytime(ticked === true)} />
                Anytime
              </label>
            </section>
            {multiple ? (
              <section aria-label="Repeats" className="grid gap-2">
                <h3 className="font-semibold">Repeats</h3>
                <div className="grid grid-cols-[5rem_8rem_minmax(0,1fr)] items-end gap-3">
                  <Field>
                    <FieldLabel htmlFor="visit-every">Every</FieldLabel>
                    <Input id="visit-every" inputMode="numeric" max={12} min={1} onChange={(event) => setEvery(event.target.value)} type="number" value={every} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="visit-unit">Unit</FieldLabel>
                    <Select onValueChange={(value) => setUnit(value as JobVisitRepeatUnit)} value={unit}>
                      <SelectTrigger id="visit-unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(UNIT_WORDS) as JobVisitRepeatUnit[]).map((key) => (
                          <SelectItem key={key} value={key}>
                            {UNIT_WORDS[key]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="visit-until">Until</FieldLabel>
                    <Input id="visit-until" min={startDate} onChange={(event) => setUntil(event.target.value)} type="date" value={until} />
                  </Field>
                </div>
                <p className={days.length > JOB_VISITS_MOST ? 'text-destructive text-sm' : 'text-muted-foreground text-sm'} role="status">
                  {days.length > JOB_VISITS_MOST
                    ? `That is more than ${JOB_VISITS_MOST} visits. Choose a nearer last day.`
                    : `This makes ${days.length} visit${days.length === 1 ? '' : 's'}.`}
                </p>
              </section>
            ) : null}
            <section className="grid gap-2">
              <h3 className="font-semibold">Team</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <TeamPicker onChange={(_ids, people) => setTeam(people)} selected={team.map((person) => person.jobberUserId)}>
                  <button
                    aria-label="Assign team members"
                    className="text-primary hover:bg-muted inline-flex size-7 items-center justify-center rounded-md border"
                    type="button"
                  >
                    <PlusIcon className="size-4" />
                  </button>
                </TeamPicker>
                {team.length ? (
                  team.map((person) => (
                    <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5 text-sm" key={person.jobberUserId}>
                      <PersonDisc name={person.name} />
                      <span className="truncate">{person.name}</span>
                      <button
                        aria-label={`Remove ${person.name}`}
                        className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                        onClick={() => setTeam((now) => now.filter((other) => other.jobberUserId !== person.jobberUserId))}
                        type="button"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </span>
                  ))
                ) : (
                  <span className="text-muted-foreground text-sm">Nobody yet</span>
                )}
              </div>
            </section>
            <section className="grid gap-1">
              <h3 className="font-semibold">Checklists</h3>
              <p className="text-muted-foreground text-sm">The job&apos;s own. Jobber does not take a checklist on a new visit from here: add another in Jobber.</p>
            </section>
          </div>
          <aside aria-label="Job details" className="bg-muted/50 grid content-start gap-1 rounded-md p-3 text-sm">
            <h3 className="font-semibold">Job details</h3>
            <p>
              <span className="text-muted-foreground">Job # </span>
              {job.number ?? '—'}
            </p>
            {job.client ? (
              <p>
                <span className="text-muted-foreground">Client </span>
                {job.client}
              </p>
            ) : null}
            {job.addressLines.length ? <p className="text-muted-foreground whitespace-pre-line">{job.addressLines.join('\n')}</p> : null}
          </aside>
        </div>
        {problem ? (
          <p className="text-destructive text-sm" role="alert">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={submit}>
            {save.isPending ? 'Saving in Jobber…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
