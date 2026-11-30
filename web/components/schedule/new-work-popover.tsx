'use client';

import { scheduleItemCreateSchema, type ScheduleItemKind } from '@texasrenters/shared';
import { CheckIcon, PlusIcon, XIcon } from 'lucide-react';
import { useState, type ComponentProps, type MouseEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { formatScheduledDate } from '@/lib/format';
import { useScheduleEdits } from '@/lib/jobber-visit-changes';
import { useCreateScheduleItem, useScheduleAssignees } from '@/lib/schedule-items';
import { cn } from '@/lib/utils';

import { COMING_NEXT } from './edit-visit-dialog';
import { PersonDisc } from './person-disc';

interface Person {
  id: string;
  name: string;
}

/**
 * A person's ground on the Day view (2026-12-01). A click on it -- not on a
 * visit or a button in it -- opens Jobber's small window there: Job, Request,
 * Task and Event, already on that day and for that person.
 *
 * Only while the Schedule's windows change anything (JOBBER_SCHEDULE_EDITS) and
 * for somebody who may make work; otherwise it is the plain cell it was, and a
 * click on the ground does nothing, as before.
 */
export function NewWorkGround({
  date,
  technician,
  enabled,
  onNewJob,
  className,
  children,
  onClick,
  ...props
}: ComponentProps<'div'> & {
  date: string;
  /** Whose column it is. A null id is Unassigned. */
  technician?: { id: string | null; name: string };
  /** May make work (`inspections:manage`). */
  enabled: boolean;
  onNewJob: (date: string, technicianId?: string | null) => void;
}) {
  const mode = useScheduleEdits();
  const [open, setOpen] = useState(false);
  if (mode === 'off' || !enabled)
    return (
      <div className={className} onClick={onClick} {...props}>
        {children}
      </div>
    );

  const onGround = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    // A visit, a button, or anything inside a window that opened from one is not the ground.
    if ((event.target as HTMLElement).closest('button, a, input, textarea, [role="button"], [role="dialog"], [role="alertdialog"]'))
      return;
    setOpen(true);
  };
  const person = technician?.id ? { id: technician.id, name: technician.name } : null;

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverAnchor asChild>
        <div
          aria-label={`${person ? person.name : 'Unassigned'}, ${formatScheduledDate(date)}: click empty space to add work`}
          className={cn(className, 'min-h-16 cursor-cell pb-8')}
          onClick={onGround}
          {...props}
        >
          {children}
        </div>
      </PopoverAnchor>
      <PopoverContent align="start" aria-label="New work" className="w-[19rem] p-3" side="bottom">
        {open ? (
          <NewWorkForm
            date={date}
            onDone={() => setOpen(false)}
            onNewJob={() => {
              setOpen(false);
              onNewJob(date, technician?.id);
            }}
            person={person}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function NewWorkForm({
  date,
  person,
  onDone,
  onNewJob,
}: {
  date: string;
  person: Person | null;
  onDone: () => void;
  onNewJob: () => void;
}) {
  const mode = useScheduleEdits();
  return (
    <Tabs defaultValue="job">
      <div className="flex items-center gap-2">
        <TabsList className="grid flex-1 grid-cols-4">
          <TabsTrigger value="job">Job</TabsTrigger>
          <TabsTrigger value="request">Request</TabsTrigger>
          <TabsTrigger value="task">Task</TabsTrigger>
          <TabsTrigger value="event">Event</TabsTrigger>
        </TabsList>
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onDone} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <TabsContent className="space-y-3 pt-3 text-sm" value="job">
        <p>
          A job is made in the New job window, {person ? `for ${person.name} ` : ''}on {formatScheduledDate(date)}.
        </p>
        <Button className="w-full" onClick={onNewJob} type="button">
          <PlusIcon className="size-4" />
          New job
        </Button>
      </TabsContent>
      <TabsContent className="pt-3 text-sm" value="request">
        <p className="text-muted-foreground italic">Requests: {COMING_NEXT.toLowerCase()}. Make one in Jobber for now.</p>
      </TabsContent>
      <TabsContent className="pt-3" value="task">
        <ItemForm date={date} kind="TASK" onDone={onDone} person={person} />
      </TabsContent>
      <TabsContent className="pt-3" value="event">
        <ItemForm date={date} kind="EVENT" onDone={onDone} person={null} />
      </TabsContent>
      {mode === 'test' ? (
        <p className="bg-muted mt-3 rounded-md px-2 py-1.5 text-[11px]" role="note">
          Test: a task or an event is saved in this app only.
        </p>
      ) : null}
    </Tabs>
  );
}

/** Jobber's Task and Event forms: a title, instructions or details, who (a task), the day, how long, Anytime. */
function ItemForm({
  kind,
  date,
  person,
  onDone,
}: {
  kind: ScheduleItemKind;
  date: string;
  person: Person | null;
  onDone: () => void;
}) {
  const create = useCreateScheduleItem();
  // One key a form: pressing Save twice, or a retry after a dropped reply, makes one item.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState<string | null>(null);
  const [team, setTeam] = useState<Person[]>(person ? [person] : []);
  const [day, setDay] = useState(date);
  const [hours, setHours] = useState('1');
  const [startTime, setStartTime] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const task = kind === 'TASK';
  const words = task ? 'Instructions' : 'Details';

  const save = () => {
    setProblem(null);
    const parsed = scheduleItemCreateSchema.safeParse({
      requestKey,
      kind,
      title,
      details: details ?? '',
      date: day,
      startTime,
      durationHours: Number(hours),
      technicianIds: task ? team.map((member) => member.id) : [],
    });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? 'That is not valid.');
    create.mutate(parsed.data, {
      onSuccess: onDone,
      onError: (error) => setProblem(error instanceof Error ? error.message : 'It could not be saved.'),
    });
  };

  return (
    <form
      className="space-y-2.5 text-sm"
      // The form says what is wrong in its own words, the same ones the server uses.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Input
        aria-label="Title"
        autoFocus
        maxLength={255}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Title"
        value={title}
      />
      {details === null ? (
        <Button onClick={() => setDetails('')} size="sm" type="button" variant="outline">
          <PlusIcon className="size-4" />
          Add {words}
        </Button>
      ) : (
        <Textarea
          aria-label={words}
          className="max-h-32 min-h-16"
          onChange={(event) => setDetails(event.target.value)}
          placeholder={words}
          value={details}
        />
      )}
      {task ? (
        <div className="space-y-1.5">
          <AssignPicker onChange={setTeam} selected={team} />
          <div className="flex flex-wrap gap-1.5">
            {team.map((member) => (
              <span className="bg-muted flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5" key={member.id}>
                <PersonDisc name={member.name} />
                <span className="truncate">{member.name}</span>
                <button
                  aria-label={`Remove ${member.name}`}
                  className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                  onClick={() => setTeam((now) => now.filter((other) => other.id !== member.id))}
                  type="button"
                >
                  <XIcon className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={`new-${kind}-date`}>Start Date</Label>
          <DatePicker id={`new-${kind}-date`} onChange={setDay} value={day} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`new-${kind}-hours`}>Duration in hours</Label>
          <Input
            id={`new-${kind}-hours`}
            inputMode="decimal"
            max={24}
            min={0.25}
            onChange={(event) => setHours(event.target.value)}
            step={0.25}
            type="number"
            value={hours}
          />
        </div>
      </div>
      {startTime !== null ? (
        <div className="space-y-1">
          <Label htmlFor={`new-${kind}-time`}>Start time</Label>
          <Input
            id={`new-${kind}-time`}
            onChange={(event) => setStartTime(event.target.value || '09:00')}
            type="time"
            value={startTime}
          />
        </div>
      ) : null}
      <label className="flex w-fit cursor-pointer items-center gap-2">
        <Checkbox checked={startTime === null} onCheckedChange={(ticked) => setStartTime(ticked === true ? null : '09:00')} />
        Anytime
      </label>
      <p className="text-muted-foreground text-xs">
        Show availability <span className="italic">({COMING_NEXT})</span>
      </p>
      {problem ? (
        <p className="text-destructive text-xs" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button disabled title={COMING_NEXT} type="button" variant="outline">
          More Options
        </Button>
        <Button disabled={create.isPending} type="submit">
          {create.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** Jobber's Assign: the technicians, a tick beside those on the task. Read when it first opens. */
function AssignPicker({ selected, onChange }: { selected: readonly Person[]; onChange: (team: Person[]) => void }) {
  const [open, setOpen] = useState(false);
  const query = useScheduleAssignees(open);
  const on = new Set(selected.map((member) => member.id));
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button size="sm" type="button" variant="outline">
          <PlusIcon className="size-4" />
          Assign
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Assign" className="w-60 p-0">
        <ul aria-label="Technicians" className="max-h-56 overflow-y-auto py-1" role="listbox">
          {query.isPending ? <li className="text-muted-foreground px-3 py-2 text-sm">Reading the team…</li> : null}
          {query.isError ? (
            <li className="text-destructive px-3 py-2 text-sm" role="alert">
              The team could not be read.
            </li>
          ) : null}
          {(query.data ?? []).map((person) => {
            const ticked = on.has(person.technicianId);
            return (
              <li aria-selected={ticked} key={person.technicianId} role="option">
                <button
                  className="hover:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm"
                  onClick={() =>
                    onChange(
                      ticked
                        ? selected.filter((member) => member.id !== person.technicianId)
                        : [...selected, { id: person.technicianId, name: person.name }],
                    )
                  }
                  type="button"
                >
                  <PersonDisc name={person.name} />
                  <span className="min-w-0 flex-1 truncate">{person.name}</span>
                  <CheckIcon className={cn('size-4 shrink-0', ticked ? 'text-primary' : 'invisible')} />
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
