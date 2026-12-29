'use client';

import {
  SCHEDULE_JOB_INSPECTION_KINDS,
  inspectionJobTitle,
  isClientProperty,
  scheduleItemCreateSchema,
  typedHouseNumber,
  visitAccessFields,
  worthSuggesting,
  workOrderJobberInstructions,
  workOrderJobberTitle,
  type AdminProperty,
  type AdminWorkOrder,
  type JobberLineItemOption,
  type PropertyPrivateDetails,
  type ScheduleItemKind,
  type ScheduleJobInspectionKind,
} from '@texasrenters/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckIcon, DownloadIcon, GripHorizontalIcon, PlusIcon, XIcon } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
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
import { jobberJobHref } from '@/lib/jobber-jobs';
import { usePendingWorkOrder } from '@/lib/pending-work-order';
import { useScheduleEdits } from '@/lib/jobber-visit-changes';
import { propertyOptionLabel } from '@/lib/property-label';
import { api } from '@/lib/api';
import { useAddressSuggestions, useCreateFromJobberAddress, useJobberAddresses } from '@/lib/clients';
import { keys, usePropertyOptions, useUnits, useWorkOrderOptions } from '@/lib/queries';
import { useDraftPlace } from '@/lib/schedule-draft';
import { useCreateScheduleItem, useScheduleAssignees, useSupplyStores } from '@/lib/schedule-items';
import {
  inspectionTypesOfLines,
  priceLabel,
  useCreateAppJob,
  useCreateJobberJob,
  useCreateJobberRequest,
  useJobberLineItems,
  useJobTitleParts,
} from '@/lib/schedule-jobber-jobs';
import { useDebouncedValue } from '@/lib/use-debounced-value';

import { AddClientDialog, NewClientFlow, pickedAddressLine, type PickedAddress } from './new-client';
import { cn } from '@/lib/utils';

import { COMING_NEXT } from './edit-visit-dialog';
import { minutesOfForm, ShowAvailability } from './show-availability';
import { POPUP_EDGE_PX, keptOnScreen, popupSide } from './popup-placement';
import { PersonDisc } from './person-disc';

interface Person {
  id: string;
  name: string;
}

/** What a click on a ground asks the Schedule's one window for. */
interface NewWorkRequest {
  date: string;
  person: Person | null;
  /** Where on the screen the click was: the window opens beside that point. */
  at: Offset;
  onNewJob: (date: string, technicianId?: string | null, more?: NewJobPrefill) => void;
}

/** Opens the Schedule's small window. Null where no Schedule holds one: a ground is then a plain cell. */
const NewWorkHostContext = createContext<((request: NewWorkRequest) => void) | null>(null);

/**
 * Where a click outside the small window leaves it open: the map, the
 * Schedule's own toolbar, and any list or window opened from them. The window
 * is for comparing an address against a day's routes, so moving the map or
 * going to another day must not throw away what was typed.
 */
const KEEPS_NEW_WORK = '[data-keeps-new-work], [data-slot="popover-content"], [role="menu"], [role="listbox"], [role="dialog"]';

/**
 * The Schedule's one small window (the office, 2026-12-15, with Jobber's
 * beside it: "when i change the date the icon stays"). It was a part of the
 * column that was clicked, so it went when the column did -- which is each
 * time another day is shown. Held here, above the days, it stays open while
 * the office goes from day to day and looks at the map, with everything typed
 * in it and the form's own day unchanged, as Jobber's does.
 *
 * It opens at the click, is never taller than the screen has room for
 * (2026-12-07), and closes on Save, its Close, Escape, or a click elsewhere on
 * the calendar.
 */
export function NewWorkHost({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<NewWorkRequest | null>(null);
  const [open, setOpen] = useState(false);
  // How far the window has been dragged from where it opened.
  const [moved, setMoved] = useState<Offset>(NOT_MOVED);
  // Which side of the click the window is on: settled as it opens, and kept while it closes.
  const [side, setSide] = useState<'right' | 'bottom'>('bottom');
  // Each opening is a new form: what was typed in the last one is not carried into it.
  const [opening, setOpening] = useState(0);
  const openAt = useCallback((next: NewWorkRequest) => {
    setRequest(next);
    setMoved(NOT_MOVED);
    setSide(popupSide());
    setOpening((count) => count + 1);
    setOpen(true);
  }, []);

  return (
    <NewWorkHostContext.Provider value={openAt}>
      {children}
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverAnchor asChild>
          {/* The place that was clicked, on the screen: the days under it come and go. */}
          <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: request?.at.x ?? 0, top: request?.at.y ?? 0 }} />
        </PopoverAnchor>
        <PopoverContent
          align="start"
          aria-label="New work"
          className="relative flex max-h-(--radix-popover-content-available-height) w-[19rem] flex-col p-3"
          collisionPadding={POPUP_EDGE_PX}
          onInteractOutside={(event) => {
            if ((event.target as HTMLElement | null)?.closest?.(KEEPS_NEW_WORK)) event.preventDefault();
          }}
          side={side}
          sideOffset={8}
          style={{ left: moved.x, top: moved.y }}
        >
          <MoveHandle moved={moved} onMove={setMoved} />
          {open && request ? (
            <NewWorkForm
              date={request.date}
              key={opening}
              onDone={() => setOpen(false)}
              onNewJob={(more) => {
                setOpen(false);
                request.onNewJob(more.date ?? request.date, more.technicianId ?? null, more);
              }}
              person={request.person}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </NewWorkHostContext.Provider>
  );
}

/**
 * A person's ground on the Day view (2026-12-01). A click on it -- not on a
 * visit or a button in it -- opens Jobber's small window there: Job, Request,
 * Task and Event, already on that day and for that person.
 *
 * Only while the Schedule's windows change anything (JOBBER_SCHEDULE_EDITS) and
 * for somebody who may make work; otherwise it is the plain cell it was, and a
 * click on the ground does nothing, as before.
 *
 * The window itself is the Schedule's (`NewWorkHost`), not this cell's: the
 * ground only says where it was clicked, for which day and whom.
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
  const openAt = useContext(NewWorkHostContext);
  if (mode === 'off' || !enabled || !openAt)
    return (
      <div className={className} onClick={onClick} {...props}>
        {children}
      </div>
    );

  const person = technician?.id ? { id: technician.id, name: technician.name } : null;
  const onGround = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    // A visit, a button, or anything inside a window that opened from one is not the ground.
    if ((event.target as HTMLElement).closest('button, a, input, textarea, [role="button"], [role="dialog"], [role="alertdialog"]'))
      return;
    openAt({ date, person, at: { x: event.clientX, y: event.clientY }, onNewJob });
  };

  return (
    <div
      aria-label={`${person ? person.name : 'Unassigned'}, ${formatScheduledDate(date)}: click empty space to add work`}
      className={cn(className, 'relative min-h-16 cursor-cell pb-8')}
      onClick={onGround}
      {...props}
    >
      {children}
    </div>
  );
}

interface Offset {
  x: number;
  y: number;
}

const NOT_MOVED: Offset = { x: 0, y: 0 };

/**
 * The strip at the top of the small window (the office, 2026-12-02: "can you
 * make this one moveable?"). Drag it and the window follows, so what it covers
 * on the calendar can be read while the form is filled. It stays on the
 * screen: never past the left, right or top edge, and its top never below the
 * bottom one, so the strip can always be reached again.
 */
function MoveHandle({ moved, onMove }: { moved: Offset; onMove: (next: Offset) => void }) {
  const drag = useRef<{ pointer: Offset; from: Offset; rect: DOMRect } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const window_ = event.currentTarget.closest<HTMLElement>('[data-slot="popover-content"]');
    if (!window_) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { pointer: { x: event.clientX, y: event.clientY }, from: moved, rect: window_.getBoundingClientRect() };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const kept = keptOnScreen(start.rect, { x: event.clientX - start.pointer.x, y: event.clientY - start.pointer.y });
    onMove({ x: start.from.x + kept.x, y: start.from.y + kept.y });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div
      className="text-muted-foreground hover:text-heading -mt-2 mb-1 flex h-4 shrink-0 cursor-grab touch-none items-center justify-center select-none active:cursor-grabbing"
      data-testid="move-new-work"
      onPointerCancel={onPointerUp}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      title="Drag to move"
    >
      <GripHorizontalIcon aria-hidden className="size-4" />
    </div>
  );
}

/**
 * A form's part of the small window: what scrolls. Out to the window's own
 * edges and padded back in, so the ring around a field in focus is not cut off.
 */
const FORM_AREA = '-mx-3 min-h-0 overflow-y-auto overscroll-contain px-3 pt-3 pb-1';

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
    // The tabs and Close stay put; the form under them scrolls when the screen is short (2026-12-07).
    <Tabs className="min-h-0 flex-1" defaultValue="job">
      <div className="flex shrink-0 items-center gap-2">
        {/* Four across in 248px: the shell's 20px between tabs, or the classic 8px of padding, cut "Request" short. */}
        <TabsList className="jobber:gap-2 grid flex-1 grid-cols-4">
          <TabsTrigger className="px-1" value="job">
            Job
          </TabsTrigger>
          <TabsTrigger className="px-1" value="request">
            Request
          </TabsTrigger>
          <TabsTrigger className="px-1" value="task">
            Task
          </TabsTrigger>
          <TabsTrigger className="px-1" value="event">
            Event
          </TabsTrigger>
        </TabsList>
        <button aria-label="Close" className="text-muted-foreground hover:text-heading rounded p-1" onClick={onDone} type="button">
          <XIcon className="size-4" />
        </button>
      </div>
      <TabsContent className={FORM_AREA} value="job">
        <JobForm date={date} onDone={onDone} onMoreOptions={onNewJob} person={person} />
      </TabsContent>
      <TabsContent className={FORM_AREA} value="request">
        <RequestForm date={date} onDone={onDone} person={person} />
      </TabsContent>
      <TabsContent className={FORM_AREA} value="task">
        <ItemForm date={date} kind="TASK" onDone={onDone} person={person} />
      </TabsContent>
      <TabsContent className={FORM_AREA} value="event">
        <ItemForm date={date} kind="EVENT" onDone={onDone} person={null} />
      </TabsContent>
      {mode === 'test' ? (
        <p className="bg-muted mt-1 shrink-0 rounded-md px-2 py-1.5 text-[11px]" role="note">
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
 * Save makes the job in Jobber (2026-12-02: "create a job here ... and it
 * should reflect in jobber also, that the main point"), as the office makes
 * one there: only the client is required, and a line item is one of Jobber's
 * own Products & Services, at Jobber's price. Nothing is made in this app by
 * Save itself; the visit comes back through the sync, an inspection here when
 * its title names one.
 *
 * It sends only while the server says it can -- the Schedule's switch `live`,
 * with booking on, and during the first live test only for the person named.
 * Otherwise Save says why, and More Options still opens the New job window
 * with everything typed here. Anytime is the day with no clock time; unticked,
 * the visit has a start time and the Duration says when it ends (WhenFields).
 *
 * "Send to Jobber" (the office, 2026-12-16, testing the console with the
 * phone: "i dont want to synch jobber with this test ... i wanna just this
 * modal"). Ticked, as it opens, Save is the above. Unticked, Save keeps the
 * job in this app as a maintenance job -- a work order's kind, which needs no
 * more than the title -- and asks nothing of Jobber, so none of Jobber's
 * switches or people stand in its way. Line items are Jobber's price list and
 * are not offered then.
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
  const catalog = useJobberLineItems();
  const sendToJobber = useCreateJobberJob();
  const keepHere = useCreateAppJob();
  const [wantsJobber, setToJobber] = useState(true);
  // One key a form: pressing Save twice, or a retry after a dropped reply, makes one job in Jobber.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [propertyId, setPropertyId] = useState('');
  const [selectedProperty, setSelectedProperty] = useState<AdminProperty | null>(null);
  // A client made in this app is not in Jobber, so a job at its address cannot be sent there: it is kept here.
  const ownClient = selectedProperty ? isClientProperty(selectedProperty) : false;
  const toJobber = wantsJobber && !ownClient;
  const create = toJobber ? sendToJobber : keepHere;
  const [title, setTitle] = useState('');
  // The kind of inspection the office says it is (2026-12-16); none leaves it as the title says.
  const [kind, setKind] = useState<ScheduleJobInspectionKind | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [lines, setLines] = useState<JobberLineItemOption[]>([]);
  const [technician, setTechnician] = useState<Person | null>(person);
  const [day, setDay] = useState(date);
  // Anytime until a start time is given; the length is read only with one (2026-12-02).
  const [startTime, setStartTime] = useState<string | null>(null);
  const [hours, setHours] = useState('1');
  // The work order the form was filled from (2026-12-02), and the unit it is for.
  const [imported, setImported] = useState<{ number: number | null; unitId: string | null } | null>(null);
  const client = useQueryClient();
  const [importProblem, setImportProblem] = useState<string | null>(null);
  /** Said when the work order came in without the building's gate, lockbox and key lines. */
  const [accessProblem, setAccessProblem] = useState<string | null>(null);

  /**
   * Import WO: the property, the job's name as the office names one in Jobber,
   * and the instructions as they write them. One read of the work order here;
   * nothing is saved or sent until Save.
   */
  const importWorkOrder = async (row: WorkOrderOption) => {
    setImportProblem(null);
    setAccessProblem(null);
    try {
      const order = await client.fetchQuery({
        queryKey: keys.inspectionWorkOrder(row.id),
        queryFn: ({ signal }) => api<AdminWorkOrder>(`/api/v1/admin/inspections/${row.id}/work-order`, { signal }),
        staleTime: 60_000,
      });
      const building = row.propertywareBuilding ?? null;
      if (building) {
        setPropertyId(building.id);
        setSelectedProperty(building as AdminProperty);
      }
      setTitle(
        workOrderJobberTitle({
          address: building?.addressLine1 ?? order.address,
          zone: order.zone,
          category: order.category ?? order.type,
          number: order.number ?? row.workOrderNumber ?? null,
        }),
      );
      // The gate code, lockbox code and key information Propertyware has for the
      // building (2026-12-03). Asked for on their own, fresh and kept nowhere but
      // the instructions box, by the request that already guards them: only
      // someone who manages properties is answered. Without them the work order
      // still comes in, and the form says they are missing.
      let access: { label: string; value: string }[] = [];
      if (building) {
        try {
          const details = await api<PropertyPrivateDetails>(`/api/v1/admin/properties/${building.id}/private-details`);
          access = visitAccessFields(details.access);
        } catch (error) {
          setAccessProblem(
            `The gate code, lockbox code and key information were not added: ${
              error instanceof Error ? error.message : 'they could not be read'
            }`,
          );
        }
      }
      setNotes(workOrderJobberInstructions({ ...order, access }) || null);
      setImported({ number: order.number ?? row.workOrderNumber ?? null, unitId: row.propertywareUnit?.id ?? null });
      // A work order is not an inspection.
      setKind(null);
      create.reset();
    } catch (error) {
      setImportProblem(error instanceof Error ? error.message : 'The work order could not be read.');
    }
  };

  // "Create job" on the Work orders page (2026-12-03): the form opens filled from that work order, once.
  const pending = usePendingWorkOrder();
  const taken = useRef<string | null>(null);
  useEffect(() => {
    if (!pending.order || taken.current === pending.order.id) return;
    taken.current = pending.order.id;
    void importWorkOrder(pending.order);
  });

  // Where it would be, for the map beside the calendar (2026-12-15).
  useDraftPlace({
    buildingId: propertyId || null,
    label: selectedProperty?.addressLine1 ?? selectedProperty?.name ?? null,
    date: day,
    startTime,
    person: technician?.name ?? null,
  });

  const units = useUnits(propertyId);
  const activeUnits = units.data?.items?.filter((unit) => unit.isActive) ?? [];
  // The work order's own unit; else the one unit is the unit, and none is the whole property.
  // More than one, with no work order to say which, is chosen in the New job window.
  const unitId = imported?.unitId ?? (activeUnits.length === 1 ? activeUnits[0]!.id : null);

  /*
   * An inspection's title is written, not typed (the office, 2026-12-29: "can
   * we auto fill the title? so that user cant type"): the street, the zone, the
   * kind, as they name one in Jobber. One read an address, and only once a kind
   * is chosen. A work order's title is the one Import WO wrote. Only other
   * work, with no kind chosen, is named by hand; what was typed for it is kept
   * and comes back when the kind is taken off again.
   */
  const inspectionKind = toJobber ? kind : null;
  const titleParts = useJobTitleParts(propertyId, inspectionKind !== null);
  const written =
    inspectionKind === null
      ? null
      : propertyId && titleParts.data
        ? inspectionJobTitle({ ...titleParts.data, kind: inspectionKind })
        : '';
  const shownTitle = written ?? title;
  const titleLocked = written !== null || imported !== null;

  /** The first thing still in the way of saving, said above the buttons. Only the client is required. */
  const blocker = !propertyId
    ? 'Choose the client or address.'
    : units.isLoading
      ? 'Checking the property…'
      : activeUnits.length > 1 && !unitId
        ? 'This property has more than one unit. Choose the unit in More Options.'
        : inspectionKind && titleParts.isLoading
          ? 'Writing the title…'
        : inspectionKind && !titleParts.data
          ? `The title could not be written: ${titleParts.error instanceof Error ? titleParts.error.message : 'the zone could not be read'}`
        : !day
          ? 'Choose the day.'
          : lengthProblem(startTime, hours)
            ? lengthProblem(startTime, hours)
            : !toJobber
            ? null
            : catalog.isLoading
            ? 'Checking Jobber…'
            : !catalog.data?.canSend
              ? (catalog.data?.reason ?? 'Jobber could not be reached. Use More Options.')
              : null;
  const [pressed, setPressed] = useState(false);

  const more = (): NewJobPrefill => ({
    date: day,
    technicianId: technician?.id,
    propertyId: propertyId || undefined,
    inspectionTypes: inspectionTypesOfLines(lines.map((line) => line.name)),
    title: shownTitle.trim() || undefined,
    notes: notes?.trim() || undefined,
    from: 'from the Schedule',
  });

  const save = () => {
    setPressed(true);
    if (blocker || create.isPending) return;
    const typed = {
      requestKey,
      propertywareBuildingId: propertyId,
      propertywareUnitId: unitId,
      title: shownTitle.trim(),
      instructions: notes?.trim() ?? '',
      date: day,
      startTime,
      durationHours: startTime === null ? 1 : Number(hours),
      technicianId: technician?.id ?? null,
    };
    if (!toJobber) {
      keepHere.mutate(typed, {
        onSuccess: (made) => {
          toast.success('The job is on the Schedule', {
            description: technician
              ? `Kept in this app; nothing was sent to Jobber. ${technician.name} has it on the phone.`
              : 'Kept in this app; nothing was sent to Jobber. It reaches no phone until somebody is assigned.',
            action: { label: 'Open the job', onClick: () => window.location.assign(`/inspections/${made.inspectionId}`) },
          });
          onDone();
        },
      });
      return;
    }
    sendToJobber.mutate(
      {
        ...typed,
        inspectionType: kind,
        // The id alone: the server reads the name and the price from Jobber.
        lineItems: lines.map((line) => ({ productOrServiceId: line.id, quantity: 1 })),
      },
      {
        onSuccess: (job) => {
          // What it became here, said plainly: an inspection is on the Inspections page, other work is not.
          const inspection = job.inspection ?? null;
          toast.success(job.jobNumber ? `Job #${job.jobNumber} is in Jobber` : 'The job is in Jobber', {
            description: inspection
              ? 'It is on the Schedule, and an inspection here: find it on the Inspections page.'
              : kind
                ? 'It is on the Schedule, but has not come in as an inspection here yet. The Jobber page says what it is waiting for.'
                : 'It is on the Schedule as other work, not an inspection.',
            action: inspection
              ? { label: 'Open the inspection', onClick: () => window.location.assign(`/inspections/${inspection.id}`) }
              : { label: 'Open the job', onClick: () => window.location.assign(jobberJobHref(job.jobberJobId)) },
          });
          onDone();
          // The work order the Schedule was holding has its job: it is let go.
          if (pending.order) pending.clear();
        },
      },
    );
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
      <div className="flex flex-wrap items-center gap-2">
        <WorkOrderPicker onPick={(row) => void importWorkOrder(row)} />
        {imported ? (
          <span className="text-muted-foreground text-xs" role="status">
            From work order {imported.number === null ? '' : `#${imported.number}`}
          </span>
        ) : null}
      </div>
      {importProblem ? (
        <p className="text-destructive text-xs" role="alert">
          {importProblem}
        </p>
      ) : null}
      {accessProblem ? (
        <p className="text-muted-foreground text-xs" data-testid="access-not-added">
          {accessProblem}
        </p>
      ) : null}
      <ClientPicker
        canCreate
        id="new-job-property"
        onChange={(next, record) => {
          setPropertyId(next);
          setSelectedProperty(record);
          // Another property is not the work order's any more.
          setImported(null);
          create.reset();
        }}
        selected={selectedProperty}
        value={propertyId}
      />
      <Input
        aria-label="Title"
        className={cn(titleLocked && 'bg-muted cursor-default')}
        maxLength={255}
        onChange={(event) => {
          if (!titleLocked) setTitle(event.target.value);
        }}
        placeholder={written === null ? 'Title' : propertyId ? 'Writing the title…' : 'Title: written from the address'}
        readOnly={titleLocked}
        title={titleLocked ? shownTitle : undefined}
        value={shownTitle}
      />
      {/* What it is (2026-12-16): an inspection is one here the moment it is saved; none leaves it as the title says. */}
      <div aria-label="Kind" className={cn('flex flex-wrap items-center gap-1', !toJobber && 'hidden')} role="group">
        {[{ value: null, label: 'As the title says' }, ...SCHEDULE_JOB_INSPECTION_KINDS].map((option) => (
          <button
            aria-pressed={kind === option.value}
            className={cn(
              'rounded-full border px-2 py-0.5 text-xs',
              kind === option.value ? 'border-primary bg-primary/10 text-heading font-medium' : 'text-muted-foreground hover:text-heading',
            )}
            key={option.value ?? 'none'}
            onClick={() => {
              setKind(option.value);
              create.reset();
            }}
            type="button"
          >
            {option.label}
          </button>
        ))}
      </div>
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
      <div className={cn('space-y-1.5', !toJobber && 'hidden')}>
        <LineItemPicker loading={catalog.isLoading} onChange={setLines} options={catalog.data?.items ?? []} selected={lines} />
        {lines.length ? (
          <ul aria-label="Line items" className="space-y-1">
            {lines.map((line) => (
              <li className="bg-muted flex min-w-0 items-center gap-2 rounded-md py-1 pr-1 pl-2.5" key={line.id}>
                <span className="min-w-0 flex-1 truncate">{line.name}</span>
                <span className="text-muted-foreground shrink-0 tabular-nums">{priceLabel(line.unitPrice)}</span>
                <button
                  aria-label={`Remove ${line.name}`}
                  className="text-muted-foreground hover:text-heading rounded-full p-0.5"
                  onClick={() => setLines(lines.filter((other) => other.id !== line.id))}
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
      <WhenFields
        day={day}
        hours={hours}
        idPrefix="new-job"
        onDay={setDay}
        onHours={setHours}
        onStartTime={setStartTime}
        startTime={startTime}
      />
      <ShowAvailability
        day={day}
        minutes={minutesOfForm(startTime, hours)}
        onPick={(start, who) => {
          setStartTime(start);
          setTechnician(who);
        }}
        people={technician ? [technician] : []}
      />
      <label className="flex w-fit cursor-pointer items-center gap-2">
        <Checkbox
          checked={toJobber}
          disabled={ownClient}
          onCheckedChange={(ticked) => {
            setToJobber(ticked === true);
            // The other Save's refusal is not this one's.
            sendToJobber.reset();
            keepHere.reset();
          }}
        />
        Send to Jobber
      </label>
      {pressed && blocker ? (
        <p className="text-destructive text-xs" role="alert">
          {blocker}
        </p>
      ) : null}
      {create.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {create.error instanceof Error
            ? create.error.message
            : toJobber
              ? 'It could not be sent to Jobber.'
              : 'It could not be saved.'}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => onMoreOptions(more())} type="button" variant="outline">
          More Options
        </Button>
        <Button disabled={create.isPending} type="submit">
          {create.isPending ? (toJobber ? 'Sending…' : 'Saving…') : 'Save'}
        </Button>
      </div>
      <p className="bg-muted rounded-md px-2 py-1.5 text-[11px]" role="note">
        {ownClient
          ? 'This client was made in this app and is not in Jobber, so Save keeps this job in this app only, as a maintenance job. Only the client is required.'
          : !toJobber
          ? 'Save keeps this job in this app only, as a maintenance job. Nothing is sent to Jobber. Only the client is required.'
          : catalog.data && !catalog.data.canSend
            ? `${catalog.data.reason ?? 'Nothing is sent to Jobber from here now.'}`
            : kind
              ? 'Save makes this job in Jobber under the title written above -- the address, its zone, the kind -- and it is an inspection here at once. Only the client is required.'
              : 'Save makes this job in Jobber, and it comes onto the Schedule from there. Choose a kind above to make it an inspection here. Only the client is required.'}
      </p>
    </form>
  );
}

/** A choice in the search that is an address saved in Jobber, not a place here yet. */
const FROM_JOBBER = 'jobber:';
/** A choice in the search that is an address nobody has yet: "Assign this address to a client". */
const TO_ASSIGN = 'assign:';
/** Fewer places here than this matching what was typed, and addresses from outside are listed under them. */
const FEW_PLACES = 3;

/** Jobber's "Search client or address": this app's properties, by name, address or city, read a page at a time. */
function ClientPicker({
  id,
  value,
  selected,
  onChange,
  ariaLabel = 'Client or address',
  placeholder = 'Search client or address',
  clearLabel,
  canCreate = false,
}: {
  id: string;
  value: string;
  selected: AdminProperty | null;
  onChange: (propertyId: string, property: AdminProperty | null) => void;
  ariaLabel?: string;
  placeholder?: string;
  /** Where the address is not required: the choice that takes it off again. */
  clearLabel?: string;
  /** Jobber's "Create client or address" under the list (2026-12-17): a client and address kept in this app. */
  canCreate?: boolean;
}) {
  const [search, setSearch] = useState('');
  // The window to make an address in: what was typed in the search when it was asked for, or the address picked there.
  const [creating, setCreating] = useState<{ typed: string; place: PickedAddress | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const properties = usePropertyOptions('', search);
  const found = properties.data?.pages[0]?.items?.length ?? 0;
  /**
   * Jobber's "Assign this address to a client" (the office, 2026-12-18, with
   * Jobber's search listing addresses under "1111 Gray St"): addresses that
   * are nobody's yet, listed under the places already here. Asked only for
   * what reads as an address -- a house number, then part of a street -- and
   * only once this app's own places have been looked through and few match,
   * so a search by a name or for a home already here asks nothing outside.
   * The search has already waited for typing to pause; the server remembers
   * its answers and has a ceiling a day, and both services it asks are free.
   */
  const lookedThrough = Boolean(properties.data) && !properties.isFetching && found < FEW_PLACES;
  const asked = canCreate && lookedThrough && typedHouseNumber(search) && worthSuggesting(search) ? search : '';
  const suggested = useAddressSuggestions(asked);
  // Addresses saved in Jobber that are not a place here yet (2026-12-17): this app's copy, not Jobber.
  const jobber = useJobberAddresses(search, canCreate);
  const fromJobber = useCreateFromJobberAddress();
  // One key a choice: the same Jobber address chosen twice makes one place.
  const [jobberKeys] = useState(() => new Map<string, string>());
  const records = useMemo(() => properties.data?.pages.flatMap((page) => page.items ?? []) ?? [], [properties.data?.pages]);
  const options = useMemo(
    () =>
      records.map((item) => ({
        value: item.id,
        label: propertyOptionLabel(item.name, propertyAddress(item)),
        searchText: [item.addressLine1, item.addressLine2, item.city, item.state, item.postalCode].filter(Boolean).join(' '),
        badge: isClientProperty(item) ? (item.appClientId ? 'Client' : 'Address') : undefined,
      })),
    [records],
  );
  const jobberOptions = useMemo(
    () =>
      (Array.isArray(jobber.data) ? jobber.data : []).map((item) => ({
        value: `${FROM_JOBBER}${item.jobberPropertyId}`,
        label: item.clientName && item.clientName !== item.address ? `${item.clientName} · ${item.address}` : item.address,
        badge: 'Jobber',
      })),
    [jobber.data],
  );
  const places = useMemo(() => {
    if (!asked) return [];
    // Not one already listed above as a place here.
    const here = new Set(records.map((item) => (item.addressLine1 ?? '').trim().toLowerCase()));
    return (suggested.data?.suggestions ?? []).filter((place) => !here.has(place.street1.trim().toLowerCase()));
  }, [asked, records, suggested.data?.suggestions]);
  const placeOptions = useMemo(
    () => places.map((place, index) => ({ value: `${TO_ASSIGN}${index}`, label: pickedAddressLine(place), detail: 'Assign this address to a client' })),
    [places],
  );
  const choose = (next: string) => {
    if (next.startsWith(TO_ASSIGN)) {
      const place = places[Number(next.slice(TO_ASSIGN.length))];
      if (place) setCreating({ typed: '', place: { street1: place.street1, city: place.city, state: place.state, postalCode: place.postalCode } });
      return;
    }
    if (!next.startsWith(FROM_JOBBER)) {
      onChange(next, records.find((item) => item.id === next) ?? null);
      return;
    }
    const jobberPropertyId = next.slice(FROM_JOBBER.length);
    if (!jobberKeys.has(jobberPropertyId)) jobberKeys.set(jobberPropertyId, crypto.randomUUID());
    fromJobber.mutate(
      { requestKey: jobberKeys.get(jobberPropertyId)!, jobberPropertyId },
      {
        onSuccess: (made) => {
          onChange(made.property.id, made.property);
          if (!made.onMap) toast.warning('The address could not be found for the map yet', { description: 'It is saved, and looked up again every hour.' });
        },
        onError: (error) => toast.error('That Jobber address could not be added', { description: error.message }),
      },
    );
  };
  // An address made here with no client yet: "+ Add client" under it.
  const clientless = canCreate && selected && isClientProperty(selected) && !selected.appClientId ? selected : null;
  return (
    <>
      <SearchableSelect
      ariaLabel={ariaLabel}
      clearLabel={clearLabel}
      footerAction={canCreate ? { label: 'Create client or address', onSelect: (typed) => setCreating({ typed, place: null }) } : undefined}
      hasMore={Boolean(properties.hasNextPage)}
      id={id}
      loadingMore={properties.isFetchingNextPage}
      onChange={choose}
      onLoadMore={() => void properties.fetchNextPage()}
      onSearch={setSearch}
      options={jobberOptions.length || placeOptions.length ? [...options, ...jobberOptions, ...placeOptions] : options}
      optionsLabel="Property options"
      placeholder={placeholder}
      searchPlaceholder="Search name, address, or city…"
      selectedOption={selected ? { value: selected.id, label: propertyOptionLabel(selected.name, propertyAddress(selected)) } : undefined}
      value={value}
    />
      {fromJobber.isPending ? (
        <p className="text-muted-foreground text-xs" role="status">
          Adding the Jobber address…
        </p>
      ) : null}
      {clientless ? (
        <Button className="h-7 px-2 text-xs" onClick={() => setAdding(true)} size="sm" type="button" variant="outline">
          <PlusIcon className="size-3.5" />
          Add client
        </Button>
      ) : null}
      {canCreate ? (
        <NewClientFlow
          onClose={() => setCreating(null)}
          onCreated={(property) => onChange(property.id, property)}
          open={creating !== null}
          place={creating?.place}
          typed={creating?.typed ?? ''}
        />
      ) : null}
      {clientless ? (
        <AddClientDialog onAdded={(property) => onChange(property.id, property)} onClose={() => setAdding(false)} open={adding} property={clientless} />
      ) : null}
    </>
  );
}

const REQUESTS_NOT_SENT = 'Sending a request to Jobber from here is switched off on this server. Make it in Jobber.';

/**
 * Jobber's Request form (the office, 2026-12-02, of the tab that only said
 * "coming next": "build this"), in the Job form's order without what a request
 * has none of: the client, a title, instructions, who, the day -- no line
 * items, and no Import WO.
 *
 * Save makes the request in Jobber with its assessment on the day, Anytime,
 * for the person chosen; Jobber notifies nobody. Only the client is required.
 * It sends under the same switches as a job, and during the first live test
 * only for the person named; otherwise Save says why.
 *
 * Nothing is made in this app, and this Schedule does not draw assessments:
 * the request is on Jobber's calendar and in its Requests, and the form says
 * so. Requests: one a press of Save, and one read of a property's units when
 * it is picked. Whether Save can send is the answer the Job form already read.
 */
function RequestForm({ date, person, onDone }: { date: string; person: Person | null; onDone: () => void }) {
  const sending = useJobberLineItems();
  const create = useCreateJobberRequest();
  // One key a form: pressing Save twice, or a retry after a dropped reply, makes one request in Jobber.
  const [requestKey] = useState(() => crypto.randomUUID());
  const [property, setProperty] = useState<AdminProperty | null>(null);
  const [chosenUnit, setChosenUnit] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState<string | null>(null);
  const [technician, setTechnician] = useState<Person | null>(person);
  const [day, setDay] = useState(date);
  const [startTime, setStartTime] = useState<string | null>(null);
  const [hours, setHours] = useState('1');
  const [pressed, setPressed] = useState(false);

  const propertyId = property?.id ?? '';
  // Where it would be, for the map beside the calendar (2026-12-15).
  useDraftPlace({
    buildingId: propertyId || null,
    label: property?.addressLine1 ?? property?.name ?? null,
    date: day,
    startTime,
    person: technician?.name ?? null,
  });
  const units = useUnits(propertyId);
  const activeUnits = units.data?.items?.filter((unit) => unit.isActive) ?? [];
  // The one unit is the unit, and none is the whole property; of several, the one chosen here.
  const unitId = activeUnits.length === 1 ? activeUnits[0]!.id : chosenUnit || null;

  /** The first thing still in the way of saving, said above the buttons. Only the client is required. */
  const blocker = !propertyId
    ? 'Choose the client or address.'
    : units.isLoading
      ? 'Checking the property…'
      : activeUnits.length > 1 && !unitId
        ? 'This property has more than one unit. Choose the unit.'
        : !day
          ? 'Choose the day.'
          : lengthProblem(startTime, hours)
            ? lengthProblem(startTime, hours)
            : sending.isLoading
            ? 'Checking Jobber…'
            : !sending.data?.canSend
              ? REQUESTS_NOT_SENT
              : null;

  const save = () => {
    setPressed(true);
    if (blocker || create.isPending) return;
    create.mutate(
      {
        requestKey,
        propertywareBuildingId: propertyId,
        propertywareUnitId: unitId,
        title: title.trim(),
        instructions: notes?.trim() ?? '',
        date: day,
        startTime,
        durationHours: startTime === null ? 1 : Number(hours),
        technicianId: technician?.id ?? null,
      },
      {
        onSuccess: () => {
          toast.success('The request is in Jobber', {
            description: "Its assessment is on Jobber's calendar. This Schedule does not show assessments yet.",
          });
          onDone();
        },
      },
    );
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
      <ClientPicker
        id="new-request-property"
        onChange={(_, record) => {
          setProperty(record);
          setChosenUnit('');
          create.reset();
        }}
        selected={property}
        value={propertyId}
      />
      {activeUnits.length > 1 ? (
        <SearchableSelect
          ariaLabel="Unit"
          id="new-request-unit"
          onChange={setChosenUnit}
          options={activeUnits.map((unit) => ({ value: unit.id, label: unit.name }))}
          optionsLabel="Unit options"
          placeholder="Choose the unit"
          searchPlaceholder="Search units…"
          value={chosenUnit}
        />
      ) : null}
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
        {/* One person an assessment: picking another takes the first one's place. */}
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
      <WhenFields
        day={day}
        hours={hours}
        idPrefix="new-request"
        onDay={setDay}
        onHours={setHours}
        onStartTime={setStartTime}
        startTime={startTime}
      />
      <ShowAvailability
        day={day}
        minutes={minutesOfForm(startTime, hours)}
        onPick={(start, who) => {
          setStartTime(start);
          setTechnician(who);
        }}
        people={technician ? [technician] : []}
      />
      {pressed && blocker ? (
        <p className="text-destructive text-xs" role="alert">
          {blocker}
        </p>
      ) : null}
      {create.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {create.error instanceof Error ? create.error.message : 'It could not be sent to Jobber.'}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button disabled title={COMING_NEXT} type="button" variant="outline">
          More Options
        </Button>
        <Button disabled={create.isPending} type="submit">
          {create.isPending ? 'Sending…' : 'Save'}
        </Button>
      </div>
      <p className="bg-muted rounded-md px-2 py-1.5 text-[11px]" role="note">
        {sending.data && !sending.data.canSend
          ? REQUESTS_NOT_SENT
          : "Save makes this request in Jobber, with its assessment on this day. Only the client is required. It shows on Jobber's calendar; this Schedule does not show assessments yet."}
      </p>
    </form>
  );
}

/** What is wrong with the length typed, or null. Not read for Anytime: Jobber keeps no length for one. */
function lengthProblem(startTime: string | null, hours: string): string | null {
  if (startTime === null) return null;
  const length = Number(hours);
  return hours.trim() && length > 0 && length <= 24 && Number.isInteger(length * 4)
    ? null
    : 'Give the length in hours, to the quarter hour: from 0.25 to 24.';
}

/**
 * Jobber's Start Date, Duration in hours and Anytime, for a job's visit and a
 * request's assessment (the office, 2026-12-02: "the duration in hours, why it
 * is not changeable?").
 *
 * Anytime, as it opens: the work is on the day with no clock time, and it sits
 * in the Anytime strip at the top of the day. Jobber keeps no length for an
 * Anytime visit, so the Duration is not asked for then -- taking a number and
 * dropping it would say something that is not so.
 *
 * Unticked: a Start time appears, the Duration is typed, and the two say when
 * it ends -- 9:00 for 2 hours is 9 to 11 on the technician's day, where it is
 * drawn at that time and that height.
 */
function WhenFields({
  idPrefix,
  day,
  onDay,
  startTime,
  onStartTime,
  hours,
  onHours,
}: {
  idPrefix: string;
  day: string;
  onDay: (day: string) => void;
  startTime: string | null;
  onStartTime: (time: string | null) => void;
  hours: string;
  onHours: (hours: string) => void;
}) {
  const anytime = startTime === null;
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-date`}>Start Date</Label>
          <DatePicker format="short" id={`${idPrefix}-date`} onChange={onDay} value={day} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-hours`}>Duration in hours</Label>
          <Input
            disabled={anytime}
            id={`${idPrefix}-hours`}
            inputMode="decimal"
            max={24}
            min={0.25}
            onChange={(event) => onHours(event.target.value)}
            step={0.25}
            title={anytime ? 'Untick Anytime to give it a start time and a length.' : undefined}
            type="number"
            value={hours}
          />
        </div>
      </div>
      {startTime !== null ? (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-time`}>Start time</Label>
          <Input
            id={`${idPrefix}-time`}
            onChange={(event) => onStartTime(event.target.value || '09:00')}
            type="time"
            value={startTime}
          />
        </div>
      ) : null}
      <label className="flex w-fit cursor-pointer items-center gap-2">
        <Checkbox checked={anytime} onCheckedChange={(ticked) => onStartTime(ticked === true ? null : '09:00')} />
        Anytime
      </label>
    </>
  );
}

type WorkOrderOption = NonNullable<ReturnType<typeof useWorkOrderOptions>['data']>['pages'][number]['items'][number];

/**
 * Import WO (the office, 2026-12-02: "can we add import WO button, and the
 * data came from the work order page"). The same list the Work orders page
 * reads -- by number or address, newest first -- read only while this is open.
 * One already booked in Jobber says so, so the office does not book it twice
 * by accident.
 *
 * Every work order can be reached by scrolling (2026-12-03: "make it load
 * more as you scroll"): twenty are read, and the next twenty when the list is
 * scrolled to its end, or the button there is pressed. One request a page,
 * never a page that was not asked for.
 */
function WorkOrderPicker({ onPick }: { onPick: (row: WorkOrderOption) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const search = useDebouncedValue(text);
  const orders = useWorkOrderOptions(search.trim(), open);
  const rows = useMemo(() => orders.data?.pages.flatMap((page) => page.items ?? []) ?? [], [orders.data?.pages]);
  const total = orders.data?.pages[0]?.total ?? rows.length;
  const more = () => {
    if (orders.hasNextPage && !orders.isFetchingNextPage) void orders.fetchNextPage();
  };
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button size="sm" type="button" variant="outline">
          <DownloadIcon className="size-4" />
          Import WO
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Import a work order" className="w-80 p-0">
        <div className="border-b p-1.5">
          <Input
            aria-label="Search work orders"
            onChange={(event) => setText(event.target.value)}
            placeholder="Work order number or address"
            type="search"
            value={text}
          />
        </div>
        {rows.length ? (
          <ul
            aria-label="Work orders"
            className="max-h-64 overflow-y-auto py-1"
            onScroll={(event) => {
              const list = event.currentTarget;
              // Within a row or two of the end.
              if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) more();
            }}
            role="listbox"
          >
            {rows.map((row) => (
              <li aria-selected={false} key={row.id} role="option">
                <button
                  className="hover:bg-muted flex w-full flex-col items-start px-3 py-1.5 text-left text-sm"
                  onClick={() => {
                    setOpen(false);
                    onPick(row);
                  }}
                  type="button"
                >
                  <span className="font-medium tabular-nums">{row.workOrderNumber ? `#${row.workOrderNumber}` : 'Work order'}</span>
                  <span className="text-muted-foreground w-full truncate">
                    {row.propertywareBuilding?.addressLine1 ?? row.propertywareBuilding?.name ?? 'No property'}
                  </span>
                  {row.jobberSchedule?.scheduled ? (
                    <span className="text-warning text-xs">
                      Already in Jobber{row.jobberSchedule.date ? ` on ${formatScheduledDate(row.jobberSchedule.date)}` : ''}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
            {orders.hasNextPage ? (
              <li className="px-3 py-1.5" role="presentation">
                <button
                  className="text-muted-foreground hover:text-heading w-full text-left text-xs"
                  disabled={orders.isFetchingNextPage}
                  onClick={more}
                  type="button"
                >
                  {orders.isFetchingNextPage ? 'Reading more…' : `Showing ${rows.length} of ${total}. Show more`}
                </button>
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="text-muted-foreground px-3 py-3 text-xs" role="status">
            {orders.isLoading || orders.isFetching
              ? 'Reading the work orders…'
              : orders.isError
                ? 'The work orders could not be read.'
                : 'No work order by that number or address.'}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Jobber's Add Line Item: its own Products & Services, by name, with its price. A tick beside each one on the job. */
function LineItemPicker({
  options,
  loading,
  selected,
  onChange,
}: {
  options: JobberLineItemOption[];
  loading: boolean;
  selected: JobberLineItemOption[];
  onChange: (lines: JobberLineItemOption[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const shown = words ? options.filter((option) => option.name.toLowerCase().includes(words)) : options;
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button size="sm" type="button" variant="outline">
          <PlusIcon className="size-4" />
          Add Line Item
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Add Line Item" className="w-72 p-0">
        <div className="border-b p-1.5">
          <Input aria-label="Search line items" onChange={(event) => setSearch(event.target.value)} placeholder="Name" value={search} />
        </div>
        {shown.length ? (
          <ul aria-label="Jobber's products and services" className="max-h-56 overflow-y-auto py-1" role="listbox">
            {shown.map((option) => {
              const ticked = selected.some((line) => line.id === option.id);
              return (
                <li aria-selected={ticked} key={option.id} role="option">
                  <button
                    className="hover:bg-muted flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm"
                    onClick={() => onChange(ticked ? selected.filter((line) => line.id !== option.id) : [...selected, option])}
                    type="button"
                  >
                    <CheckIcon className={cn('size-4 shrink-0', ticked ? 'text-primary' : 'invisible')} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.name}</span>
                      {option.description ? (
                        <span className="text-muted-foreground block truncate text-xs">{option.description}</span>
                      ) : null}
                    </span>
                    <span className="text-muted-foreground shrink-0 tabular-nums">{priceLabel(option.unitPrice)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground px-3 py-3 text-xs" role="status">
            {loading
              ? "Reading Jobber's products and services…"
              : options.length
                ? 'Nothing by that name.'
                : "Jobber's products and services could not be read. The job can still be saved without a line item."}
          </p>
        )}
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
  // Where a task is, when it is somewhere (the office, 2026-12-03: "add address here"). Not asked of an event.
  const [place, setPlace] = useState<AdminProperty | null>(null);
  // Or a supply store of the office's list (2026-12-29: a "Pick up Materials" task at a Home Depot, its address
  // typed with two digits swapped and found by no map). Picked, never typed; a task is at one or the other.
  const [storeId, setStoreId] = useState('');
  const stores = useSupplyStores(kind === 'TASK');
  const storeOptions = useMemo(
    () =>
      (stores.data ?? []).map((store) => ({
        value: store.id,
        label: `${store.name} · ${store.addressLine1}, ${store.city}`,
        searchText: `${store.name} ${store.addressLine1} ${store.city} ${store.postalCode}`,
      })),
    [stores.data],
  );
  // The office, 2026-12-08: "add an option to track time too on this task, just a checkbox". Off until ticked.
  const [trackTime, setTrackTime] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const task = kind === 'TASK';
  const words = task ? 'Instructions' : 'Details';
  // A task with an address is somewhere on the map too (2026-12-15); an event has none. A store picked is
  // marked the same way, where the store is (2026-12-29: "when the store or property is loaded in the box,
  // can it be highlited in map also?").
  const store = task && storeId ? (stores.data ?? []).find((each) => each.id === storeId) ?? null : null;
  useDraftPlace({
    buildingId: task ? (place?.id ?? (store ? `store:${store.id}` : null)) : null,
    label: place ? (place.addressLine1 ?? place.name ?? null) : store ? `${store.name}, ${store.addressLine1}` : null,
    place: store ? { latitude: store.latitude, longitude: store.longitude } : null,
    date: day,
    startTime,
    person: team.length === 1 ? team[0]!.name : null,
  });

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
      propertywareBuildingId: task ? (place?.id ?? null) : null,
      supplyStoreId: task && storeId ? storeId : null,
      technicianIds: task ? team.map((member) => member.id) : [],
      trackTime: task && trackTime,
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
      {task ? (
        <ClientPicker
          ariaLabel="Address"
          canCreate
          clearLabel={place ? 'No address' : undefined}
          id="new-task-property"
          onChange={(_, record) => {
            setPlace(record);
            // At an address or at a store, not both.
            if (record) setStoreId('');
          }}
          placeholder="Search address (optional)"
          selected={place}
          value={place?.id ?? ''}
        />
      ) : null}
      {/* A pick-up at a supply store: chosen from the list, so its address is never typed. Only where there is a list. */}
      {task && storeOptions.length ? (
        <SearchableSelect
          ariaLabel="Store"
          clearLabel={storeId ? 'No store' : undefined}
          id="new-task-store"
          onChange={(value) => {
            setStoreId(value);
            if (value) setPlace(null);
          }}
          options={storeOptions}
          optionsLabel="Store options"
          placeholder="Or a supply store (optional)"
          searchPlaceholder="Search store, street, city, or ZIP…"
          value={storeId}
        />
      ) : null}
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
          <DatePicker format="short" id={`new-${kind}-date`} onChange={setDay} value={day} />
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
      {task ? (
        <>
          <label className="flex w-fit cursor-pointer items-center gap-2">
            <Checkbox checked={trackTime} onCheckedChange={(ticked) => setTrackTime(ticked === true)} />
            Track time
          </label>
          <p className="text-muted-foreground text-xs" data-testid="task-proof">
            {trackTime ? 'It is started on the phone, and its time runs until it is completed, as a job’s does. ' : ''}
            It is completed with a tick, here or on the phone. No photo is needed; one can still be added on the phone.
          </p>
        </>
      ) : null}
      <ShowAvailability
        day={day}
        minutes={minutesOfForm(startTime, hours)}
        onPick={(start, who) => {
          setStartTime(start);
          // An event is everybody's and names nobody; a task goes to whoever was free.
          if (task && !team.some((member) => member.id === who.id)) setTeam([...team, who]);
        }}
        people={team}
      />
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
