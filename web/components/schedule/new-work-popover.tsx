'use client';

import {
  AreaScope,
  JOB_INSPECTION_LABEL,
  JOB_INSPECTION_TYPES,
  areaScopeFor,
  booksAnyService,
  inspectionSeedsStandardLayout,
  isBookableInspectionType,
  jobLeadType,
  layoutAreasFor,
  scheduleItemCreateSchema,
  type AdminProperty,
  type CreateJobInput,
  type JobInspectionType,
  type ScheduleItemKind,
} from '@texasrenters/shared';
import { CheckIcon, PlusIcon, XIcon } from 'lucide-react';
import { useMemo, useState, type ComponentProps, type MouseEvent } from 'react';
import { toast } from 'sonner';

import type { NewJobPrefill } from '@/components/jobs/new-job-context';
import { SearchableSelect } from '@/components/searchable-select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { formatScheduledDate } from '@/lib/format';
import { bookingForm, servicesFromForm } from '@/lib/jobber-booking';
import { useScheduleEdits } from '@/lib/jobber-visit-changes';
import { propertyOptionLabel } from '@/lib/property-label';
import { useCreateJob, usePropertyAreas, usePropertyOptions, useUnits } from '@/lib/queries';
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
  /** More Options on the Job form: the New job window, with what was typed here carried over. */
  onNewJob: (date: string, technicianId?: string | null, more?: NewJobPrefill) => void;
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
            onNewJob={(more) => {
              setOpen(false);
              onNewJob(more.date ?? date, more.technicianId ?? null, more);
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
  onNewJob: (more: NewJobPrefill) => void;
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
      <TabsContent className="pt-3" value="job">
        <JobForm date={date} onDone={onDone} onMoreOptions={onNewJob} person={person} />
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

function propertyAddress(property: AdminProperty) {
  const cityState = [property.city, property.state].filter(Boolean).join(', ');
  const locality = [cityState, property.postalCode].filter(Boolean).join(' ');
  return [property.addressLine1, property.addressLine2, locality].filter(Boolean).join(', ');
}

/**
 * Jobber's Job form, in its order (the office, 2026-12-01: "the ui should be
 * the same especially the form"): the address, a title, instructions, line
 * items, who, the day -- then More Options and Save.
 *
 * What it saves is a job of this app, which is not Jobber's: a property, a day,
 * one person, and at least one inspection -- so a line item here is an
 * inspection. A job has no clock time or length yet, so Duration and Anytime
 * are shown as Jobber has them and cannot be changed.
 *
 * Save goes through POST /admin/jobs, as the New job window does, with no
 * Jobber booking: nothing is sent to Jobber from here. A property this small
 * form cannot finish -- more than one unit, or no layout for the inspections
 * picked -- is sent to More Options, which opens that window with everything
 * typed here already in it.
 */
function JobForm({
  date,
  person,
  onDone,
  onMoreOptions,
}: {
  date: string;
  person: Person | null;
  onDone: () => void;
  onMoreOptions: (more: NewJobPrefill) => void;
}) {
  const create = useCreateJob();
  // One key a form: pressing Save twice, or a retry after a dropped reply, makes one job.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [propertyId, setPropertyId] = useState('');
  const [propertySearch, setPropertySearch] = useState('');
  const [selectedProperty, setSelectedProperty] = useState<AdminProperty | null>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState<string | null>(null);
  const [types, setTypes] = useState<ReadonlySet<JobInspectionType>>(new Set());
  const [technician, setTechnician] = useState<Person | null>(person);
  const [day, setDay] = useState(date);

  const properties = usePropertyOptions('', propertySearch);
  const propertyRecords = useMemo(() => properties.data?.pages.flatMap((page) => page.items ?? []) ?? [], [properties.data?.pages]);
  const propertyOptions = useMemo(
    () =>
      propertyRecords.map((item) => ({
        value: item.id,
        label: propertyOptionLabel(item.name, propertyAddress(item)),
        searchText: [item.addressLine1, item.addressLine2, item.city, item.state, item.postalCode].filter(Boolean).join(' '),
      })),
    [propertyRecords],
  );
  const units = useUnits(propertyId);
  const activeUnits = units.data?.items?.filter((unit) => unit.isActive) ?? [];
  const areas = usePropertyAreas(propertyId);

  const ordered = JOB_INSPECTION_TYPES.filter((type) => types.has(type));
  const lead = jobLeadType(ordered);
  // The one unit is the unit; none is the whole property. More than one is chosen in the New job window.
  const unitId = activeUnits.length === 1 ? activeUnits[0]!.id : '';
  const approvedAreas = layoutAreasFor(
    (Array.isArray(areas.data) ? areas.data : []).filter(
      (area) => area.status === 'APPROVED' && (unitId ? !area.unitId || area.unitId === unitId : !area.unitId),
    ),
  );
  const noLayout = Boolean(propertyId) && !areas.isLoading && !areas.isError && approvedAreas.length === 0;
  const layoutWillBeSeeded = ordered.every((type) => areaScopeFor(type) === AreaScope.HVAC_SYSTEM || inspectionSeedsStandardLayout(type));

  /** The first thing still in the way of saving, said above the buttons. */
  const blocker = !propertyId
    ? 'Choose a property.'
    : units.isLoading || areas.isLoading
      ? 'Checking the property…'
      : activeUnits.length > 1
        ? 'This property has more than one unit. Choose the unit in More Options.'
        : !day
          ? 'Choose the day.'
          : ordered.length === 0
            ? 'Add at least one line item.'
            : noLayout && !layoutWillBeSeeded
              ? 'This property has no layout for that inspection yet. Finish it in More Options.'
              : null;
  const [pressed, setPressed] = useState(false);

  const more = (): NewJobPrefill => ({
    date: day,
    technicianId: technician?.id,
    propertyId: propertyId || undefined,
    inspectionTypes: ordered,
    title: title.trim() || undefined,
    notes: notes?.trim() || undefined,
    from: 'from the Schedule',
  });

  const save = () => {
    setPressed(true);
    if (blocker || create.isPending) return;
    // The services an occupied inspection always has, as the New job window starts with them.
    const services = bookingForm(null, types.has('OCCUPIED') ? 'OCCUPIED' : 'NONE');
    const input: CreateJobInput = {
      propertyId,
      unitId: unitId || undefined,
      scheduledAt: new Date(day).toISOString(),
      technicianId: technician?.id,
      title: title.trim() || undefined,
      inspectionTypes: ordered,
      visitServices: isBookableInspectionType(lead) && booksAnyService(services.services) ? servicesFromForm(services) : undefined,
      internalNotes: notes?.trim() || undefined,
      requestKey,
    };
    create.mutate(input, {
      onSuccess: (job) => {
        toast.success(`Job ${job.number} saved`, { description: job.title });
        onDone();
      },
    });
  };

  return (
    <form
      className="space-y-2.5 text-sm"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <SearchableSelect
        ariaLabel="Client or address"
        hasMore={Boolean(properties.hasNextPage)}
        id="new-job-property"
        loadingMore={properties.isFetchingNextPage}
        onChange={(next) => {
          setPropertyId(next);
          setSelectedProperty(propertyRecords.find((item) => item.id === next) ?? null);
          create.reset();
        }}
        onLoadMore={() => void properties.fetchNextPage()}
        onSearch={setPropertySearch}
        options={propertyOptions}
        optionsLabel="Property options"
        placeholder="Search client or address"
        searchPlaceholder="Search name, address, or city…"
        selectedOption={
          selectedProperty
            ? { value: selectedProperty.id, label: propertyOptionLabel(selectedProperty.name, propertyAddress(selectedProperty)) }
            : undefined
        }
        value={propertyId}
      />
      <Input
        aria-label="Title"
        maxLength={255}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Title"
        value={title}
      />
      {notes === null ? (
        <Button className="flex" onClick={() => setNotes('')} size="sm" type="button" variant="outline">
          <PlusIcon className="size-4" />
          Add Instructions
        </Button>
      ) : (
        <Textarea
          aria-label="Instructions"
          className="max-h-32 min-h-16"
          maxLength={2000}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Instructions"
          value={notes}
        />
      )}
      <div className="space-y-1.5">
        <LineItemPicker onChange={setTypes} selected={types} />
        {ordered.length ? (
          <ul aria-label="Line items" className="flex flex-wrap gap-1.5">
            {ordered.map((type) => (
              <li className="bg-muted flex min-w-0 items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5" key={type}>
                <span className="truncate">{JOB_INSPECTION_LABEL[type]}</span>
                <button
                  aria-label={`Remove ${JOB_INSPECTION_LABEL[type]}`}
                  className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                  onClick={() => setTypes(new Set(ordered.filter((other) => other !== type)))}
                  type="button"
                >
                  <XIcon className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="space-y-1.5">
        {/* One person a job: picking another takes the first one's place. */}
        <AssignPicker
          onChange={(team) => setTechnician(team.find((member) => member.id !== technician?.id) ?? team[0] ?? null)}
          selected={technician ? [technician] : []}
        />
        {technician ? (
          <span className="bg-muted flex w-fit max-w-full min-w-0 items-center gap-1.5 rounded-full py-0.5 pr-1 pl-0.5">
            <PersonDisc name={technician.name} />
            <span className="truncate">{technician.name}</span>
            <button
              aria-label={`Remove ${technician.name}`}
              className="text-muted-foreground hover:text-heading rounded-full p-0.5"
              onClick={() => setTechnician(null)}
              type="button"
            >
              <XIcon className="size-3.5" />
            </button>
          </span>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="new-job-date">Start Date</Label>
          <DatePicker id="new-job-date" onChange={setDay} value={day} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="new-job-hours">Duration in hours</Label>
          {/* A job has a day and no length yet: shown where Jobber has it, and not changed here. */}
          <Input disabled id="new-job-hours" title={COMING_NEXT} value="1" readOnly />
        </div>
      </div>
      <label className="text-muted-foreground flex w-fit items-center gap-2" title={COMING_NEXT}>
        <Checkbox checked disabled />
        Anytime
      </label>
      <p className="text-muted-foreground text-xs">
        Show availability <span className="italic">({COMING_NEXT})</span>
      </p>
      {pressed && blocker ? (
        <p className="text-destructive text-xs" role="alert">
          {blocker}
        </p>
      ) : null}
      {create.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {create.error instanceof Error ? create.error.message : 'It could not be saved.'}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => onMoreOptions(more())} type="button" variant="outline">
          More Options
        </Button>
        <Button disabled={create.isPending} type="submit">
          {create.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>
      <p className="bg-muted rounded-md px-2 py-1.5 text-[11px]" role="note">
        Saved as a job in this app. Nothing is sent to Jobber from here: More Options books it there too.
      </p>
    </form>
  );
}

/** Jobber's Add Line Item, for what a job here is made of: its inspections. A tick beside each one on the job. */
function LineItemPicker({
  selected,
  onChange,
}: {
  selected: ReadonlySet<JobInspectionType>;
  onChange: (types: ReadonlySet<JobInspectionType>) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button size="sm" type="button" variant="outline">
          <PlusIcon className="size-4" />
          Add Line Item
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Add Line Item" className="w-60 p-0">
        <ul aria-label="Inspections" className="max-h-56 overflow-y-auto py-1" role="listbox">
          {JOB_INSPECTION_TYPES.map((type) => {
            const ticked = selected.has(type);
            return (
              <li aria-selected={ticked} key={type} role="option">
                <button
                  className="hover:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm"
                  onClick={() => {
                    const next = new Set(selected);
                    if (ticked) next.delete(type);
                    else next.add(type);
                    onChange(next);
                  }}
                  type="button"
                >
                  <span className="min-w-0 flex-1 truncate">{JOB_INSPECTION_LABEL[type]}</span>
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
