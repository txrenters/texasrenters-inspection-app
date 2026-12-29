'use client';

import type { JobberDayComparison, JobberDayRow, WorkOrderSuggestion } from '@texasrenters/shared';
import { useQueries } from '@tanstack/react-query';
import { ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, MapIcon, PlusIcon } from 'lucide-react';
import { Fragment, useMemo, useState, type DragEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';

import { useNewJob, type NewJobPrefill } from '@/components/jobs/new-job-context';
import { FilterPill, type FilterOption } from '@/components/planning/filter-pill';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermissions } from '@/lib/auth';
import { routeOrderWords, useRouteOrder } from '@/lib/route-order';
import { businessToday } from '@/lib/clock';
import { fromDateValue, toDateValue } from '@/lib/date-range';
import { formatDay } from '@/lib/format';
import { typeTitle } from '@/lib/inspection-type-tone';
import {
  ScheduleEditsContext,
  useJobberDayReorder,
  useJobberVisitDayDrop,
  useJobberVisitDrop,
  useScheduleEdits,
} from '@/lib/jobber-visit-changes';
import { droppedClock, handOrder, reorderedVisits } from '@/lib/schedule-drag';
import { useMoveScheduleItem } from '@/lib/schedule-items';
import { createDraftStore, ScheduleDraftContext } from '@/lib/schedule-draft';
import { createHoverStore, ScheduleHoverContext } from '@/lib/schedule-hover';
import { jobberDayQuery, useWorkOrderCardDrop } from '@/lib/queries';
import {
  CALENDAR_VIEWS,
  calendarRows,
  counts,
  dayColumns,
  dayOfMonth,
  daysToRead,
  hourWindow,
  isShown,
  monthOf,
  monthTitle,
  NOBODY,
  oneCardPerJob,
  peopleOf,
  onTheMap,
  sortVisits,
  STATUS_GROUPS,
  stepAnchor,
  technicianKey,
  texasMinutes,
  timedLanes,
  typeKeyOf,
  visitName,
  visitStart,
  weekdayOf,
  type CalendarFilters,
  type CalendarView,
} from '@/lib/schedule-calendar';
import { useScheduleMemory } from '@/lib/schedule-memory';
import { cn } from '@/lib/utils';

import { AiSuggestionsButton, AiSuggestionsCard } from './ai-suggestions-card';
import { CalendarVisit, PersonDisc, personOf } from './calendar-visit';
import { ColumnLastSeen, LastSeenToday } from './column-last-seen';
import { OnSiteDay } from './on-site';
import { NewWorkGround, NewWorkHost } from './new-work-popover';
import { OptimizeAnytime } from './optimize-anytime';
import { ListView } from './schedule-list-view';
import { ScheduleMap } from './schedule-map';
import { UnassignedButton, UnassignedPanel } from './unassigned-panel';
import { useWaitingDrag, WaitingDragProvider, waitingGround } from './waiting-drag';

/** Height of one hour on the time grid. */
const HOUR_PX = 48;
/**
 * The narrowest a day of the week is drawn before the week scrolls sideways.
 * It was 9rem, which is 1064px for the week: beside the map the office's
 * screens have 800px for it, so four days showed and the fifth was cut in
 * half (2026-12-07). At 6.5rem the seven fit there.
 */
const WEEK_DAY_MIN = '6.5rem';
/** Anytime visits a week's day shows before "+N more". */
const WEEK_SHOWN = 6;
/** And a technician's column on the Day view. */
const DAY_SHOWN = 12;
/** And a day of the month. */
const MONTH_SHOWN = 3;

/** The person a visit is with, by the technician it is grouped under; null for nobody. */
type NameOf = (row: JobberDayRow) => string | null;

/** A day's visits grouped by who is on them, Unassigned first as on the Day view. */
const personFirst = (nameOf: NameOf) => (row: JobberDayRow) => nameOf(row) ?? '';

export interface ScheduleCalendarState {
  anchor: string;
  view: CalendarView;
  map: boolean;
}

/**
 * The Schedule as Jobber's (the office, 2026-11-04: "we want the features for
 * familiarity"): the month in the title, arrows and Today, Type / Team / Status
 * pills, Month / Week / Day, the work nobody is on, and the map beside it.
 *
 * Every visit comes from the day comparison the Schedule already reads, so a
 * visit that differs from Jobber is marked here too, and one Jobber has that
 * the console does not shows dashed. Nothing on this view changes anything:
 * a visit opens its inspection, where the changes are made.
 *
 * Requests: one per day shown -- 1 for a day, 7 for a week, re-read each
 * minute as the comparison is elsewhere; up to 31 for a month, read once and
 * not polled. None of them calls Jobber or a billed provider.
 */
export function ScheduleCalendar({
  state,
  onChange,
  modeSwitch,
}: {
  state: ScheduleCalendarState;
  onChange: (next: Partial<ScheduleCalendarState>) => void;
  /** The way to the comparison with Jobber, in the toolbar. */
  modeSwitch: ReactNode;
}) {
  const today = businessToday();
  const { anchor, view, map } = state;
  const { has } = usePermissions();
  const canMap = has('technicians:read') && has('properties:read');
  // What is unticked on Type, Team and Status is as this person left it (2026-12-02), in this browser.
  const [memory, remember] = useScheduleMemory();
  const hidden = memory.hidden;
  const setHidden = (next: CalendarFilters) => remember({ hidden: next });
  // The AI suggestions card beside the calendar (2026-12-01). Closed until asked for: nothing is read while it is.
  const [suggestions, setSuggestions] = useState(false);
  const canSuggest = has('inspections:read');
  // The Unassigned panel, in the same column (2026-12-08): where Jobber has Unscheduled. One of the two at a time.
  const [unassigned, setUnassigned] = useState(false);
  // The properties of the cards that panel shows, for the map beside it to pin red (2026-12-15). None while it is closed.
  const [unscheduledPlaces, setUnscheduledPlaces] = useState<string[]>([]);
  // The suggestion the map is pointing to (2026-12-01): picked on the card, shown on the map beside it.
  const [picked, setPicked] = useState<WorkOrderSuggestion | null>(null);
  // The one person the map shows (2026-12-01): picked by a click on their column's name in the Day view.
  const [only, setOnly] = useState<string | null>(null);
  const openNewJob = useNewJob();
  const canCreate = has('inspections:manage');

  const days = useMemo(() => daysToRead(view, anchor), [view, anchor]);
  /**
   * The person a picked suggestion would send, and the day it would be (the
   * office, 2026-12-03, with a suggestion for Moses picked: "can you also make
   * the map show the visits of moses during that day?"). The map then shows
   * that day and only them, so the stop the suggestion goes beside can be seen
   * with the rest of their day. That day is read with the others when it is
   * not one of them: one more read of this app's own day, while it is picked.
   */
  const suggested =
    suggestions && map && picked?.technician
      ? { date: picked.suggestedDate, key: picked.technician.id, name: picked.technician.name }
      : null;
  const suggestedDate = suggested?.date ?? null;
  const readDays = useMemo(
    () => (suggestedDate && !days.includes(suggestedDate) ? [...days, suggestedDate] : days),
    [days, suggestedDate],
  );
  const results = useQueries({
    queries: readDays.map((date) => ({
      ...jobberDayQuery(date),
      refetchInterval: view === 'month' ? (false as const) : 60_000,
    })),
  });
  const failed = results.find((result) => result.isError);
  const loading = results.some((result) => result.isLoading);
  // At most 31 days: cheap enough to rebuild each render.
  const byDate = new Map(
    results
      .map((result) => result.data)
      .filter((data): data is JobberDayComparison => Boolean(data))
      .map((data) => [data.date, data] as const),
  );

  /**
   * Who a visit is with, by the technician it is grouped under. Read from the
   * days' own technician lists rather than the row's names, which either side
   * may leave empty: a visit under somebody must never show the "nobody" disc.
   */
  // Whether the visit windows change anything: the server's switch, as the days say it (2026-12-01).
  const scheduleEdits = [...byDate.values()].find((data) => data.scheduleEdits)?.scheduleEdits ?? 'off';
  const names = new Map<string, string>();
  for (const data of byDate.values()) {
    for (const person of data.technicians) if (person.technicianId) names.set(person.technicianId, person.name);
    // Everybody, with work on the days shown or not (2026-12-02).
    for (const person of data.team ?? []) if (!names.has(person.technicianId)) names.set(person.technicianId, person.name);
    // Somebody whose only visit that day is Jobber work (2026-11-25).
    for (const work of data.otherWork ?? [])
      if (work.technicianId && work.technician && !names.has(work.technicianId)) names.set(work.technicianId, work.technician);
    // Or a task the office gave them (2026-12-01).
    for (const item of data.items ?? [])
      for (const member of item.team) if (!names.has(member.technicianId)) names.set(member.technicianId, member.name);
  }
  // Who a card says it is with: the person this app has, unless its columns are Jobber's and they are not
  // one of them (2026-12-03: reassigned in Jobber, and the sync has not moved it) -- then the first of Jobber's.
  const nameOf: NameOf = (row) => {
    const people = peopleOf(row);
    const lead = people.includes(row.technicianId) ? row.technicianId : (people[0] ?? row.technicianId);
    if (!lead) return null;
    return names.get(lead) ?? (lead === row.technicianId ? personOf(row) : (row.jobber?.technician ?? personOf(row)));
  };

  const options = filterOptions(byDate, nameOf, names);
  // One card a job: its inspections on the day are one visit (2026-11-20).
  const shownOn = (date: string) =>
    oneCardPerJob(calendarRows(byDate.get(date)).filter((row) => isShown(row, hidden)));
  /**
   * A day picked in the Week or Month view. With the map on, it is the map's
   * day and the calendar stays where it is (the office, 2026-11-05: "if we
   * click november 2 it won't click it and it can't be shown in the map"):
   * opening the Day view was the only thing a day did, which took the week
   * away to show one day on the map. With the map off, it opens the Day view,
   * as Jobber's does.
   */
  const mapOn = map && canMap;
  // Which card the pointer is on, for the map to mark. Its own store, so a hover draws the mark and not the calendar.
  const [hoverStore] = useState(createHoverStore);
  // The work being typed into the small window, for the map (2026-12-15). Only the map reads it.
  const [draftStore] = useState(createDraftStore);
  const suggestionsOn = suggestions && canSuggest && !unassigned;
  const unassignedOn = unassigned && canSuggest;
  const cardOn = suggestionsOn || unassignedOn;
  // Picking a suggestion opens the map if it is not open: there is nowhere to point otherwise.
  const pick = canMap
    ? (item: WorkOrderSuggestion) => {
        setPicked((now) => (now?.inspectionId === item.inspectionId ? null : item));
        if (!map) onChange({ map: true });
      }
    : undefined;
  const closeCard = () => {
    setSuggestions(false);
    setPicked(null);
  };
  const focus =
    suggestionsOn && picked
      ? {
          buildingId: picked.buildingId,
          label: picked.property,
          // The technician's stop it would go beside on the day suggested: where its arrow starts.
          fromBuildingId: picked.near?.buildingId ?? null,
          note: `${formatDay(picked.suggestedDate, 'long')}${picked.technician ? ` · ${picked.technician.name}` : ''}`,
        }
      : null;
  // Nobody is picked once the Team filter hides them, or while the map is off: there is nothing to show only them on.
  const onlyKey = mapOn && only && !hidden.technicians.has(only) ? only : null;
  // A click on a column's name: the map shows only them; a second click lets go. It opens the map if it is off.
  const pickOnly = canMap
    ? (key: string) => {
        setOnly(onlyKey === key ? null : key);
        if (!map) onChange({ map: true });
      }
    : undefined;
  const onlyOnMap = onlyKey
    ? { key: onlyKey, name: onlyKey === NOBODY ? 'Unassigned' : (names.get(onlyKey) ?? 'Technician'), onClear: () => setOnly(null) }
    : null;
  // While a suggestion is picked the map is its person's day; letting go of them lets go of the suggestion.
  const suggestedOnMap =
    suggested && mapOn && suggestionsOn
      ? { key: suggested.key, name: `${suggested.name} on ${formatDay(suggested.date, 'long')}`, onClear: () => setPicked(null) }
      : null;
  const mapDate = suggestedOnMap && suggested ? suggested.date : anchor;
  const openDayView = (date: string) => onChange({ view: 'day', anchor: date });
  const openDay = (date: string) => (mapOn ? onChange({ anchor: date }) : openDayView(date));
  const mapDay = mapOn ? anchor : null;
  /**
   * What a right click on a day offers (2026-11-20): a new job on it -- for
   * the technician whose column it is, on the Day view -- and the day itself.
   */
  // "Optimize route" (2026-12-22): a person's Anytime visits of the day in the shortest order, by straight
  // line, worked out and saved by this app's own server. No map provider is asked.
  const routeOrder = useRouteOrder();
  const canOrderRoutes = has('inspections:assign');
  const dayMenu: DayMenuActions = {
    onOptimizeRoute: canOrderRoutes
      ? (date, technician) =>
          routeOrder.optimize.mutate(
            { technicianId: technician.id, date },
            {
              onSuccess: (result) => {
                const words = routeOrderWords(result, technician.name);
                toast.success(words.title, { description: words.description });
              },
              onError: (error) => toast.error('The route could not be put in order', { description: error.message }),
            },
          )
      : undefined,
    onClearRoute: canOrderRoutes
      ? (date, technician) =>
          routeOrder.clear.mutate(
            { technicianId: technician.id, date },
            {
              onSuccess: ({ cleared }) =>
                toast.success(cleared ? `${technician.name}’s route order was taken off` : `${technician.name} had no route order that day`),
              onError: (error) => toast.error('The route order could not be taken off', { description: error.message }),
            },
          )
      : undefined,
    canCreate,
    onNewJob: (date, technicianId, more) =>
      openNewJob({ ...more, date, technicianId: technicianId ?? undefined, from: 'from the Schedule' }),
    onOpenDayView: view === 'day' ? undefined : openDayView,
    onShowOnMap: canMap ? (date) => onChange({ map: true, anchor: date }) : undefined,
  };
  // The toolbar's New job: the day shown on the Day view, else today when it is on screen.
  const newJobDay = view === 'day' || !days.includes(today) ? anchor : today;

  return (
    <ScheduleEditsContext.Provider value={scheduleEdits}>
      {/* Only while the map is on: with nothing to mark, a card writes nowhere. */}
      <ScheduleHoverContext.Provider value={mapOn ? hoverStore : null}>
      <ScheduleDraftContext.Provider value={draftStore}>
      {/* The small window is held here, above the days, so it stays while another day is shown (2026-12-15). */}
      <NewWorkHost>
      {/* A waiting work order's card dragged from the panel beside the calendar onto it (2026-12-16). */}
      <WaitingDragProvider>
      <h1 className="sr-only">Schedule</h1>
      <div className="flex flex-col gap-3 pb-4">
        {/* Going to another day, or changing a filter, leaves the small window open. */}
        <div className="flex flex-wrap items-center gap-2" data-keeps-new-work="">
          <MonthTitlePicker anchor={anchor} onPick={(date) => onChange({ anchor: date })} />
          <div className="flex items-center gap-1">
            <Button
              aria-label={`Previous ${view}`}
              onClick={() => onChange({ anchor: stepAnchor(view, anchor, -1) })}
              size="icon-sm"
              variant="outline"
            >
              <ArrowLeftIcon />
            </Button>
            <Button
              aria-label={`Next ${view}`}
              onClick={() => onChange({ anchor: stepAnchor(view, anchor, 1) })}
              size="icon-sm"
              variant="outline"
            >
              <ArrowRightIcon />
            </Button>
            <Button disabled={anchor === today} onClick={() => onChange({ anchor: today })} size="sm" variant="outline">
              Today
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
            <FilterPill
              hidden={hidden.types}
              label="Type"
              onChange={(types) => setHidden({ ...hidden, types })}
              options={options.types}
            />
            <FilterPill
              hidden={hidden.technicians}
              label="Team"
              onChange={(technicians) => setHidden({ ...hidden, technicians })}
              options={options.technicians}
            />
            <FilterPill
              hidden={hidden.statuses}
              label="Status"
              onChange={(statuses) => setHidden({ ...hidden, statuses })}
              options={STATUS_GROUPS}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {modeSwitch}
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <SegmentedControl
              aria-label="View"
              onChange={(next) => onChange({ view: next })}
              options={CALENDAR_VIEWS}
              value={view}
            />
            <UnassignedButton
              onToggle={() => {
                // The column holds one of the two: Unassigned takes it from the suggestions.
                if (!unassigned) closeCard();
                setUnassigned(!unassigned);
              }}
              open={unassignedOn}
            />
            {canSuggest ? (
              <AiSuggestionsButton
                onToggle={() => {
                  if (suggestionsOn) return closeCard();
                  setUnassigned(false);
                  setSuggestions(true);
                }}
                open={suggestionsOn}
              />
            ) : null}
            {canMap ? (
              <Button
                aria-pressed={map}
                onClick={() => onChange({ map: !map })}
                size="sm"
                title="The day's visits on the map"
                variant={map ? 'default' : 'outline'}
              >
                <MapIcon />
                Map
              </Button>
            ) : null}
            {canCreate ? (
              <Button onClick={() => openNewJob({ date: newJobDay, from: 'from the Schedule' })} size="sm">
                <PlusIcon />
                New job
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <div
        className={cn(
          (mapOn || cardOn) && 'grid items-start gap-4',
          /*
           * The card -- Unassigned, or the AI suggestions -- sits where Jobber has Unscheduled: between the calendar and
           * the map. With both open it is three columns, as Jobber's, on any
           * window a laptop has -- the map is never put under the card (the
           * office, 2026-12-01: "i dont like the map under, i want the layout the
           * same as the jobber"). The calendar gives up the room and scrolls
           * sideways when it has to, as Jobber's does.
           *
           *   narrow       the calendar, then the card and the map side by side under it
           *   wide         three columns: the calendar, the card, the map
           */
          mapOn && suggestionsOn && 'lg:grid-cols-[minmax(0,1fr)_16rem_minmax(18rem,30%)] 2xl:grid-cols-[minmax(0,1fr)_18rem_minmax(20rem,32%)]',
          // Unassigned is Jobber's Unscheduled: a narrow column of cards, so the calendar keeps more of the row.
          mapOn && unassignedOn && 'lg:grid-cols-[minmax(0,1fr)_12rem_minmax(18rem,30%)] 2xl:grid-cols-[minmax(0,1fr)_13rem_minmax(20rem,32%)]',
          // A third of the row, not 38% (2026-12-07): beside it a week had room for four of its seven days.
          mapOn && !cardOn && 'lg:grid-cols-[minmax(0,1fr)_minmax(18rem,32%)]',
          !mapOn && suggestionsOn && 'lg:grid-cols-[minmax(0,1fr)_20rem]',
          !mapOn && unassignedOn && 'lg:grid-cols-[minmax(0,1fr)_14rem]',
        )}
      >
        <div className="min-w-0">
          {failed ? (
            <ErrorState error={failed.error} retry={() => results.forEach((result) => void result.refetch())} />
          ) : loading && !byDate.size ? (
            <Skeleton className="h-96 rounded-xl" />
          ) : view === 'day' ? (
            // The location timer on its cards, and today the map's "last seen" on its columns (2026-12-29).
            <OnSiteDay date={anchor}>
              <LastSeenToday enabled={anchor === today && has('technicians:locate')}>
                <DayView
                  date={anchor}
                  day={byDate.get(anchor)}
                  dayMenu={dayMenu}
                  hidden={hidden}
                  nameOf={nameOf}
                  onPickOnly={pickOnly}
                  only={onlyKey}
                  rows={shownOn(anchor)}
                  today={today}
                />
              </LastSeenToday>
            </OnSiteDay>
          ) : view === 'list' ? (
            <ListView days={days} nameOf={nameOf} onOpenDayView={openDayView} shownOn={shownOn} today={today} />
          ) : view === 'week' ? (
            <WeekView
              dayMenu={dayMenu}
              days={days}
              mapDay={mapDay}
              nameOf={nameOf}
              onOpenDay={openDay}
              shownOn={shownOn}
              today={today}
            />
          ) : (
            <MonthView
              anchor={anchor}
              dayMenu={dayMenu}
              mapDay={mapDay}
              nameOf={nameOf}
              onOpenDay={openDay}
              onOpenDayView={openDayView}
              shownOn={shownOn}
              today={today}
            />
          )}
        </div>
        {mapOn && cardOn ? (
          // One cell that holds both side by side under the calendar, until the window has a column for each, when it steps aside.
          <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2 lg:contents">
            {unassignedOn ? (
              <UnassignedPanel
                beside
                hiddenTechnicians={hidden.technicians}
                onClose={() => setUnassigned(false)}
                onPlaces={setUnscheduledPlaces}
              />
            ) : (
              <AiSuggestionsCard beside onClose={closeCard} onPick={pick} pickedId={picked?.inspectionId ?? null} />
            )}
            <ScheduleMap
              date={mapDate}
              focus={focus}
              hiddenTechnicians={hidden.technicians}
              names={names}
              only={suggestedOnMap ?? onlyOnMap}
              rows={shownOn(mapDate).filter(onTheMap)}
              unscheduled={unassignedOn ? unscheduledPlaces : undefined}
            />
          </div>
        ) : unassignedOn ? (
          <UnassignedPanel hiddenTechnicians={hidden.technicians} onClose={() => setUnassigned(false)} />
        ) : cardOn ? (
          <AiSuggestionsCard onClose={closeCard} onPick={pick} pickedId={picked?.inspectionId ?? null} />
        ) : mapOn ? (
          // A task with an address is a stop; one with none, or an event, is not one the map says is missing a place.
          <ScheduleMap
            date={anchor}
            hiddenTechnicians={hidden.technicians}
            names={names}
            only={onlyOnMap}
            rows={shownOn(anchor).filter(onTheMap)}
          />
        ) : null}
      </div>
      </WaitingDragProvider>
      </NewWorkHost>
      </ScheduleDraftContext.Provider>
      </ScheduleHoverContext.Provider>
    </ScheduleEditsContext.Provider>
  );
}

/** The Type pill's choices are what is on the days loaded; the Team pill's, every technician, as the Day view's columns. */
function filterOptions(byDate: ReadonlyMap<string, JobberDayComparison>, nameOf: NameOf, names: ReadonlyMap<string, string>) {
  const types = new Map<string, FilterOption>();
  const people = new Map<string, FilterOption>([[NOBODY, { value: NOBODY, label: 'Unassigned' }]]);
  for (const day of byDate.values())
    for (const row of calendarRows(day)) {
      const type = typeKeyOf(row);
      if (!types.has(type))
        types.set(type, {
          value: type,
          label: row.item ? 'Tasks and events' : row.inspectionType ? typeTitle(type) : 'Type not known yet',
        });
      // Everyone on it, so the second person on a shared visit can be picked too.
      for (const id of peopleOf(row)) {
        const key = technicianKey(id);
        const label = id === row.technicianId ? nameOf(row) : id ? (names.get(id) ?? null) : null;
        if (!people.has(key)) people.set(key, { value: key, label: label ?? 'Unassigned' });
      }
    }
  for (const day of byDate.values())
    for (const person of day.team ?? [])
      if (!people.has(person.technicianId)) people.set(person.technicianId, { value: person.technicianId, label: person.name });
  const byLabel = (a: FilterOption, b: FilterOption) => a.label.localeCompare(b.label);
  const [nobody, ...rest] = [...people.values()];
  return { types: [...types.values()].sort(byLabel), technicians: [nobody, ...rest.sort(byLabel)] };
}

/** Jobber's title: the month, opening a calendar to jump to any day. */
function MonthTitlePicker({ anchor, onPick }: { anchor: string; onPick: (date: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          aria-label={`${monthTitle(anchor)}, choose a day`}
          className="font-display text-heading hover:bg-accent focus-visible:ring-ring/50 -ml-1 flex items-center gap-1.5 rounded-md px-1 text-2xl leading-tight font-bold tracking-tight outline-none focus-visible:ring-[3px]"
          type="button"
        >
          {monthTitle(anchor)}
          <ChevronDownIcon aria-hidden className="text-muted-foreground size-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          autoFocus
          defaultMonth={fromDateValue(anchor)}
          mode="single"
          onSelect={(date) => {
            if (!date) return;
            onPick(toDateValue(date));
            setOpen(false);
          }}
          selected={fromDateValue(anchor)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** "3 visits" on a column's head, as Jobber's chip says it. */
function VisitCount({ count }: { count: number }) {
  return (
    <span className="text-muted-foreground bg-card inline-flex rounded-full border px-1.5 text-[11px] leading-5 font-medium whitespace-nowrap">
      {count} {count === 1 ? 'visit' : 'visits'}
    </span>
  );
}

/** What the day menu can do, decided once by the calendar for every day it draws. */
interface DayMenuActions {
  /** May make jobs (`inspections:manage`). */
  canCreate: boolean;
  onNewJob: (date: string, technicianId?: string | null, more?: NewJobPrefill) => void;
  /** Absent on the Day view, which is the day already. */
  onOpenDayView?: (date: string) => void;
  /** Absent for an account that may not see the map. */
  onShowOnMap?: (date: string) => void;
  /**
   * "Optimize route" and taking its order off, for a technician's column on the Day view (2026-12-22).
   * Absent for an account that may not give work to a person.
   */
  onOptimizeRoute?: (date: string, technician: { id: string; name: string }) => void;
  onClearRoute?: (date: string, technician: { id: string; name: string }) => void;
}

/**
 * A right click on a day (2026-11-20): a new job on it, or for the technician
 * whose column it is, and the day itself. The keyboard's menu key opens it on
 * anything focused in the day, and a long press on a tablet. The New job button
 * in the toolbar does the same for anybody who never right-clicks.
 */
function DayMenu({
  actions,
  date,
  technician,
  children,
}: {
  actions: DayMenuActions;
  date: string;
  /** The Day view's column: whose day it is. Null id for Unassigned. */
  technician?: { id: string | null; name: string };
  children: ReactElement;
}) {
  const { canCreate, onNewJob, onOpenDayView, onShowOnMap, onOptimizeRoute, onClearRoute } = actions;
  // Whose day it is, when it is somebody's: only a person's day has a route.
  const person = technician?.id ? { id: technician.id, name: technician.name } : null;
  const route = person && onOptimizeRoute && onClearRoute ? { optimize: onOptimizeRoute, clear: onClearRoute, person } : null;
  if (!canCreate && !onOpenDayView && !onShowOnMap && !route) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel>{formatDay(date, 'long')}</ContextMenuLabel>
        {canCreate ? (
          <ContextMenuItem onSelect={() => onNewJob(date, technician?.id)}>
            <PlusIcon />
            {technician?.id ? `New job for ${technician.name}` : 'New job on this day'}
          </ContextMenuItem>
        ) : null}
        {route ? (
          <>
            {canCreate ? <ContextMenuSeparator /> : null}
            <ContextMenuItem onSelect={() => route.optimize(date, route.person)}>Optimize route for {route.person.name}</ContextMenuItem>
            <ContextMenuItem onSelect={() => route.clear(date, route.person)}>Clear the route order</ContextMenuItem>
          </>
        ) : null}
        {(canCreate || route) && (onOpenDayView || onShowOnMap) ? <ContextMenuSeparator /> : null}
        {onOpenDayView ? <ContextMenuItem onSelect={() => onOpenDayView(date)}>Open the day</ContextMenuItem> : null}
        {onShowOnMap ? (
          <ContextMenuItem onSelect={() => onShowOnMap(date)}>Show the day on the map</ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** What makes a card draggable on the Day and Week views; undefined for one that cannot be moved. */
type DragOf = (row: JobberDayRow) => { onStart: () => void; onEnd: () => void; moving: boolean } | undefined;

/**
 * The cards that can be dragged, on the Day view (2026-12-03) and the Week
 * view (2026-12-08) alike. Only a visit Jobber has, not done or deleted, for
 * somebody who may change work, while the Schedule's windows change anything:
 * a drop is the same change the visit's Edit window makes. A task, an event
 * and a visit only here stay where they are.
 */
const canDragVisit = (row: JobberDayRow, edits: ReturnType<typeof useScheduleEdits>, canCreate: boolean) =>
  edits !== 'off' &&
  canCreate &&
  Boolean(row.jobberVisitId) &&
  !row.item &&
  !row.change?.deleted &&
  !visitDone(row) &&
  row.status !== 'CANCELLED';

/**
 * A work order only this app has -- assigned here, with no visit in Jobber yet
 * -- can be picked up too (the office, 2026-12-18, of three such cards: "why i
 * cant drag the task?", "is there a way we can make them drag ?"). Onto another
 * technician it is reassigned; onto another day it is moved. Not once it is
 * started, done or cancelled. It has no place in an Anytime list and no clock
 * time to be given: those are a Jobber visit's.
 *
 * Any visit only this app has, not a work order alone (the office, 2026-12-21,
 * of a job made here: "when in app or not in jobber i cant drag it!"). One
 * nobody is on is given to the technician it is dropped on.
 */
const canDragHere = (row: JobberDayRow, canCreate: boolean) =>
  canCreate && Boolean(row.inspectionId) && !row.jobberVisitId && !row.item && row.status === 'SCHEDULED';

/**
 * A task made in this app can be picked up too (the office, 2026-12-23: "why i cant drag task cards
 * here?"): onto another person's column, another time of day, another day, or up and down its own
 * Anytime list. Not one of Jobber's own, which is Jobber's to move, nor one that is completed; and not an
 * event, which is everybody's.
 */
const canDragItem = (row: JobberDayRow, canCreate: boolean) =>
  canCreate && row.item?.kind === 'TASK' && !row.item.completed && row.item.source !== 'jobber';

/** The id this app can keep a card's place by: its own task's, or its visit's. None for a card that is only Jobber's. */
const placeIdOf = (row: JobberDayRow) => (row.item ? (row.item.source === 'jobber' ? null : row.item.id) : row.inspectionId);

/** What a drop of a visit only here says: a work order's change is owed to its Jobber job, anything else is this app's alone. */
const hereMoved = (row: JobberDayRow) =>
  row.workOrder ? 'The technician is told, and the change goes to Jobber.' : 'The technician is told. Saved in this app.';

/** Done in Jobber, or done here. */
const visitDone = (row: JobberDayRow) => Boolean(row.jobber?.completed) || row.status === 'COMPLETED';

/**
 * A done visit on the Day view can be picked up too (the office, 2026-12-08:
 * "can we able to drag it even though it is done?"), to be put in order on its
 * own Anytime list: the order is this app's and is never sent to Jobber. It
 * stays on its day and with its person -- a drop anywhere else changes nothing,
 * so a finished visit is never rescheduled or reassigned by a slip of the hand.
 */
const canReorderDone = (row: JobberDayRow, edits: ReturnType<typeof useScheduleEdits>, canCreate: boolean) =>
  edits !== 'off' && canCreate && Boolean(row.jobberVisitId) && !row.item && !row.change?.deleted && row.status !== 'CANCELLED' && visitDone(row) && !visitStart(row);

/**
 * Where in a person's Anytime list a dragged card would land: how many of the
 * list's other cards have their middle above the pointer.
 */
function anytimeSpot(ground: HTMLElement, pointerY: number, movedKey: string): number {
  let above = 0;
  for (const card of ground.querySelectorAll<HTMLElement>('[data-anytime-card]')) {
    if (card.dataset.anytimeCard === movedKey) continue;
    const box = card.getBoundingClientRect();
    if (pointerY > box.top + box.height / 2) above += 1;
  }
  return above;
}

/** The line a dragged card would land on. */
const InsertMark = () => <span aria-hidden className="bg-primary pointer-events-none -my-0.5 h-0.5 rounded-full" data-insert-mark />;

/** A stack of Anytime visits, the first few showing and the rest a click away. */
function VisitStack({
  date,
  dragOf,
  insert = null,
  nameOf,
  rows,
  shown,
  showPerson,
}: {
  date: string;
  dragOf?: DragOf;
  /** A card of this list being dragged within it: the one moving, and how many of the others it would land under. */
  insert?: { movedKey: string; at: number } | null;
  nameOf: NameOf;
  rows: readonly JobberDayRow[];
  shown: number;
  showPerson: boolean;
}) {
  const [open, setOpen] = useState(false);
  const visible = open ? rows : rows.slice(0, shown);
  // Each card's place among the others, the moving one left out: the line goes above the card at `insert.at`.
  let others = 0;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {visible.map((row) => {
        const marked = insert && row.key !== insert.movedKey && others === insert.at;
        if (row.key !== insert?.movedKey) others += 1;
        return (
          <Fragment key={row.key}>
            {marked ? <InsertMark /> : null}
            <div className="min-w-0" data-anytime-card={row.key}>
              <CalendarVisit date={date} drag={dragOf?.(row)} person={nameOf(row)} row={row} showPerson={showPerson} />
            </div>
          </Fragment>
        );
      })}
      {insert && insert.at >= others ? <InsertMark /> : null}
      {rows.length > shown ? (
        <button
          className="text-primary self-start px-1 text-[11px] font-semibold hover:underline"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? 'Show fewer' : `+${rows.length - shown} more`}
        </button>
      ) : null}
    </div>
  );
}

interface GridColumn {
  key: string;
  date: string;
  rows: JobberDayRow[];
}

/**
 * The hours under the Anytime row, for the visits that have a clock time.
 * Left out when none do, rather than drawn as an empty afternoon. A red line
 * marks now on today, as Jobber's does.
 */
function TimeGrid({
  columns,
  dragOf,
  drop,
  mapDay = null,
  menu,
  nameOf,
  onPickDay,
  template,
  today,
}: {
  columns: GridColumn[];
  /** The Day and Week views': their cards can be dragged, and dropped on a column's hours. */
  dragOf?: (row: JobberDayRow, column: GridColumn) => ReturnType<DragOf>;
  drop?: {
    /** The column and hour a dragged card is over now, for the mark under it. */
    over: { key: string; start: string } | null;
    onOver: (column: GridColumn, start: string) => void;
    onDrop: (column: GridColumn, start: string) => void;
  };
  /** The Week view's: a click on a day's hours picks it for the map. */
  mapDay?: string | null;
  /** Gives each column its day menu, as the view above it does. */
  menu: (column: GridColumn, cell: ReactElement) => ReactElement;
  nameOf: NameOf;
  onPickDay?: (date: string) => void;
  template: string;
  today: string;
}) {
  const timed = columns.flatMap((column) =>
    column.rows.flatMap((row) => {
      const start = visitStart(row);
      return start ? [texasMinutes(start)] : [];
    }),
  );
  const span = hourWindow(timed);
  if (!span) return null;
  const hours = Array.from({ length: span.to - span.from }, (_, index) => span.from + index);
  const height = hours.length * HOUR_PX;
  const now = texasMinutes(new Date());
  const offset = (minutes: number) => ((minutes - span.from * 60) / 60) * HOUR_PX;
  /** The clock time under the pointer in a column's hours. */
  const clockAt = (event: DragEvent<HTMLElement>) =>
    droppedClock(span.from * 60 + ((event.clientY - event.currentTarget.getBoundingClientRect().top) / HOUR_PX) * 60);

  return (
    <div className="grid border-t" style={{ gridTemplateColumns: template }}>
      <div className="relative" style={{ height }}>
        {hours.map((hour) => (
          <span
            className="text-muted-foreground absolute right-2 -translate-y-1/2 font-mono text-[10.5px] whitespace-nowrap"
            key={hour}
            style={{ top: (hour - span.from) * HOUR_PX }}
          >
            {hour === 0 || hour === 24 ? '12 AM' : hour === 12 ? '12 PM' : hour < 12 ? `${hour} AM` : `${hour - 12} PM`}
          </span>
        ))}
      </div>
      {columns.map((column) => {
        const placed = column.rows
          .map((row) => ({ row, start: visitStart(row) }))
          .filter((entry): entry is { row: JobberDayRow; start: string } => Boolean(entry.start))
          .sort((a, b) => a.start.localeCompare(b.start));
        const lanes = timedLanes(placed.map((entry) => texasMinutes(entry.start)));
        return menu(
          column,
          <div
            className={cn(
              'relative border-l',
              onPickDay && mapDay !== null && 'cursor-pointer',
              onPickDay && mapDay === column.date && 'bg-primary/10',
            )}
            data-drop-hours={drop ? column.key : undefined}
            key={column.key}
            onClick={onPickDay ? pickOnGround(mapDay, column.date, onPickDay) : undefined}
            onDragOver={
              drop
                ? (event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    drop.onOver(column, clockAt(event));
                  }
                : undefined
            }
            onDrop={
              drop
                ? (event) => {
                    event.preventDefault();
                    drop.onDrop(column, clockAt(event));
                  }
                : undefined
            }
            style={{ height }}
          >
            {drop?.over?.key === column.key ? (
              // Where the card would start if let go now.
              <span
                aria-hidden
                className="bg-primary/15 border-primary pointer-events-none absolute inset-x-1 z-10 rounded-md border border-dashed px-1 font-mono text-[10.5px]"
                style={{
                  top: offset(Number(drop.over.start.slice(0, 2)) * 60 + Number(drop.over.start.slice(3))),
                  height: HOUR_PX,
                }}
              >
                {drop.over.start}
              </span>
            ) : null}
            {hours.map((hour) => (
              <span
                aria-hidden
                className="border-border/70 absolute inset-x-0 border-t"
                key={hour}
                style={{ top: (hour - span.from) * HOUR_PX }}
              />
            ))}
            {column.date === today && now >= span.from * 60 && now <= span.to * 60 ? (
              <span
                aria-label="Now"
                className="bg-destructive absolute inset-x-0 z-10 h-0.5"
                role="img"
                style={{ top: offset(now) }}
              />
            ) : null}
            {placed.map(({ row, start }, index) => {
              // Those at the same time stand side by side, each a share of the column: none covers another.
              const { lane, lanes: of } = lanes[index]!;
              return (
                <CalendarVisit
                  className="absolute shadow-xs"
                  date={column.date}
                  drag={dragOf?.(row, column)}
                  key={row.key}
                  person={nameOf(row)}
                  row={row}
                  style={{
                    top: offset(texasMinutes(start)) + 2,
                    // 4px clear of the column's edges, 2px between two side by side.
                    left: `calc(4px + (100% - 8px) * ${lane} / ${of})`,
                    width: `calc((100% - 8px) / ${of} - ${of > 1 ? 2 : 0}px)`,
                  }}
                />
              );
            })}
          </div>,
        );
      })}
    </div>
  );
}

/** Jobber's Day view: a column per technician, "Unassigned" first. */
function DayView({
  date,
  day,
  dayMenu,
  hidden,
  nameOf,
  onPickOnly,
  only = null,
  rows,
  today,
}: {
  date: string;
  day: JobberDayComparison | undefined;
  dayMenu: DayMenuActions;
  hidden: CalendarFilters;
  nameOf: NameOf;
  /** A click on a column's name: the map shows only that person. Absent where there is no map to show them on. */
  onPickOnly?: (key: string) => void;
  /** The column the map is showing alone. */
  only?: string | null;
  rows: JobberDayRow[];
  today: string;
}) {
  const columns = dayColumns(day).filter((column) => !hidden.technicians.has(technicianKey(column.technicianId)));
  const template = `3.5rem repeat(${columns.length}, minmax(12rem, 1fr))`;
  /**
   * A card dragged to another column or hour, as Jobber's are (the office,
   * 2026-12-03): the drop is the same change the visit's Edit window makes.
   * Which cards can be, canDragVisit says.
   */
  const edits = useScheduleEdits();
  const moveVisit = useJobberVisitDrop();
  /**
   * And up or down its own Anytime list (2026-12-04: "when dragging the cards
   * in calendar for route optimiziation, the map should also change"). That
   * list is the order the day is driven in, and the map's arrows are drawn from
   * it, so the new order is the new route. One write a drop, of the visits
   * whose place changed; the map asks nobody anything to redraw.
   */
  const reorder = useJobberDayReorder();
  const [dragging, setDragging] = useState<{ row: JobberDayRow; from: { technicianId: string | null; name: string } } | null>(null);
  /** `at`: on its own Anytime list, how many of the list's other cards the dragged one is under. */
  const [over, setOver] = useState<{ key: string; start: string | null; at?: number } | null>(null);
  const moveHere = useWorkOrderCardDrop();
  const moveItem = useMoveScheduleItem();
  const { setByHand } = useRouteOrder();
  const canDrag = (row: JobberDayRow) =>
    canDragVisit(row, edits, dayMenu.canCreate) ||
    canReorderDone(row, edits, dayMenu.canCreate) ||
    canDragHere(row, dayMenu.canCreate) ||
    canDragItem(row, dayMenu.canCreate);
  /**
   * A waiting work order's card dragged here from the AI suggestions or the
   * Unscheduled panel (2026-12-16): let go on a technician's column it is
   * theirs on this day, once the question it asks is answered. The Unassigned
   * column takes none -- it is already nobody's.
   */
  const waiting = useWaitingDrag();
  const placeOn = (column: { key: string; technicianId: string | null; name: string }) =>
    column.technicianId ? waitingGround(waiting, column.key, { technicianId: column.technicianId, name: column.name }, date) : null;
  const dragFrom =
    (from: { technicianId: string | null; name: string }): DragOf =>
    (row) =>
      canDrag(row)
        ? {
            moving:
              dragging?.row.key === row.key ||
              (moveVisit.isPending && moveVisit.variables?.jobberVisitId === row.jobberVisitId) ||
              (moveHere.isPending && moveHere.variables?.inspectionId === row.inspectionId) ||
              (moveItem.isPending && moveItem.variables?.id === row.item?.id) ||
              (reorder.isPending && reorder.variables?.visits.some((visit) => visit.jobberVisitId === row.jobberVisitId)),
            onStart: () => setDragging({ row, from }),
            onEnd: () => {
              setDragging(null);
              setOver(null);
            },
          }
        : undefined;
  /** Whether the card being dragged is one of this column's Anytime list: dropped there, it is put in order. */
  const reordering = (technicianId: string | null) =>
    Boolean(dragging && dragging.from.technicianId === technicianId && !visitStart(dragging.row));
  const dropOn = (to: { technicianId: string | null; name: string }, start: string | null, at?: number) => {
    const moved = dragging;
    setDragging(null);
    setOver(null);
    // A card only this app has -- a visit made here, or a task -- let go on its own Anytime list: a new place in
    // it (the office, 2026-12-23, of such a column: "why i cant drag? it keeps on coming back"). The order is
    // this app's, kept where "Optimize route" keeps its own, and the map's arrows follow it.
    const ownCard = Boolean(moved && (moved.row.item || (!moved.row.jobberVisitId && moved.row.inspectionId)));
    if (moved && ownCard && moved.from.technicianId === to.technicianId && start === null && !visitStart(moved.row)) {
      const list = grid.find((column) => column.technicianId === to.technicianId)?.rows.filter((row) => !visitStart(row));
      if (at === undefined || !list) return;
      if (!to.technicianId) {
        toast.info('Unassigned has no order', { description: 'Put it on a technician first: the order is the order they drive it in.' });
        return;
      }
      const ids = handOrder(list.map((row) => ({ key: row.key, id: placeIdOf(row) })), moved.row.key, at);
      if (!ids) return;
      setByHand.mutate(
        { technicianId: to.technicianId, date, ids },
        {
          onSuccess: () => toast.success('Order changed', { description: 'Saved in this app.' }),
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The order could not be changed.'),
        },
      );
      return;
    }
    // A task: another person's column gives it to them, and an hour gives it a time. Saved in this app.
    if (moved?.row.item) {
      const person = moved.from.technicianId !== to.technicianId;
      moveItem.mutate(
        { id: moved.row.item.id, startTime: start, ...(person ? { from: moved.from.technicianId, to: to.technicianId } : {}) },
        {
          onSuccess: ({ moved: changed }) => {
            if (changed) toast.success(person ? (to.technicianId ? `Moved to ${to.name}` : 'Moved to Unassigned') : 'Time changed', { description: 'Saved in this app.' });
          },
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The task could not be moved.'),
        },
      );
      return;
    }
    // A work order only here: another technician's column reassigns it. Its own column changes nothing.
    if (moved && !moved.row.jobberVisitId && moved.row.inspectionId) {
      if (moved.from.technicianId === to.technicianId) return;
      if (!to.technicianId) {
        toast.info('Drop it on a technician', { description: 'A work order is taken off its technician from its own page.' });
        return;
      }
      moveHere.mutate(
        { inspectionId: moved.row.inspectionId, technicianId: to.technicianId, unassigned: !moved.from.technicianId },
        {
          onSuccess: () => toast.success(`Moved to ${to.name}`, { description: hereMoved(moved.row) }),
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The work order could not be moved.'),
        },
      );
      return;
    }
    if (!moved?.row.jobberVisitId) return;
    // On its own Anytime list: a new place in it, or -- let go where it already was -- nothing read and nothing sent.
    if (moved.from.technicianId === to.technicianId && start === null && !visitStart(moved.row)) {
      const list = grid.find((column) => column.technicianId === to.technicianId)?.rows.filter((row) => !visitStart(row));
      if (at === undefined || !list) return;
      const visits = reorderedVisits(
        list.map((row) => ({
          key: row.key,
          // A task, an event and a deleted visit hold no place; a visit that is done keeps the one it has among the rest.
          jobberVisitId: row.item || row.change?.deleted ? null : row.jobberVisitId,
          order: row.jobber?.order ?? null,
        })),
        moved.row.key,
        at,
      );
      if (!visits.length) return;
      reorder.mutate(
        { date, visits },
        {
          // Jobber's API cannot be given a visit's place (2026-12-05), so the order is this app's, test or live.
          onSuccess: () => toast.success('Order changed', { description: "Saved in this app. Jobber's own calendar keeps its order." }),
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The order could not be changed.'),
        },
      );
      return;
    }
    // A done visit is only ever put in order: let go on another person or an hour, it stays where it was and nothing is sent.
    if (visitDone(moved.row)) {
      toast.info('A completed visit stays on its day and person', { description: 'Its place in the Anytime list can still be changed.' });
      return;
    }
    moveVisit.mutate(
      { jobberVisitId: moved.row.jobberVisitId, from: moved.from, to, start },
      {
        onSuccess: (changed) => {
          if (!changed.team && !changed.schedule) return;
          const where = changed.team ? (to.technicianId ? `Moved to ${to.name}` : 'Moved to Unassigned') : 'Time changed';
          toast.success(where, { description: edits === 'test' ? 'Test: saved in this app only.' : 'Sending to Jobber.' });
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'The visit could not be moved.'),
      },
    );
  };
  const grid = columns.map((column) => ({
    key: technicianKey(column.technicianId),
    date,
    rows: sortVisits(
      rows.filter((row) => peopleOf(row).includes(column.technicianId)),
      visitName,
    ),
    name: column.name,
    technicianId: column.technicianId,
  }));
  // A technician's column offers a new job for them; Unassigned, one for nobody yet.
  const menu = (column: GridColumn, cell: ReactElement) => {
    const person = grid.find((entry) => entry.key === column.key);
    return (
      <DayMenu
        actions={dayMenu}
        date={date}
        key={column.key}
        technician={person ? { id: person.technicianId, name: person.name } : undefined}
      >
        {cell}
      </DayMenu>
    );
  };

  return (
    <div className="bg-card overflow-x-auto rounded-xl border">
      <div style={{ minWidth: `calc(3.5rem + ${columns.length} * 12rem)` }}>
        <p className="text-heading border-b px-4 py-2.5 text-left text-sm font-semibold sm:text-center">
          {dayOfMonth(date)} {weekdayOf(date)}
          {date === today ? <span className="text-muted-foreground font-normal"> · Today</span> : null}
        </p>
        <div className="grid border-b" style={{ gridTemplateColumns: template }}>
          <span />
          {grid.map((column) =>
            menu(
              column,
              onPickOnly ? (
                // The whole head of their column -- the name, the picture, the count -- is the way to see only
                // them on the map, not the name alone (the office, 2026-12-02); pressed while it does.
                <button
                  aria-pressed={only === column.key}
                  className={cn(
                    'focus-visible:ring-ring/50 hover:bg-accent flex min-w-0 cursor-pointer flex-col items-center gap-1 border-l px-2 py-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-inset',
                    only === column.key && 'bg-primary/10 ring-primary hover:bg-primary/15 ring-2 ring-inset',
                  )}
                  onClick={() => onPickOnly(column.key)}
                  title={only === column.key ? 'Show everyone on the map' : `Show only ${column.name} on the map`}
                  type="button"
                >
                  <span className="flex max-w-full min-w-0 items-center gap-2">
                    <PersonDisc name={column.technicianId ? column.name : null} />
                    <span className={cn('truncate text-sm font-semibold', column.technicianId ? 'text-heading' : 'text-warning')}>
                      {column.name}
                    </span>
                  </span>
                  <VisitCount count={column.rows.filter(counts).length} />
                  <ColumnLastSeen technicianId={column.technicianId} />
                </button>
              ) : (
                <div className="flex min-w-0 flex-col items-center gap-1 border-l px-2 py-2.5">
                  <span className="flex max-w-full min-w-0 items-center gap-2">
                    <PersonDisc name={column.technicianId ? column.name : null} />
                    <span className={cn('truncate text-sm font-semibold', column.technicianId ? 'text-heading' : 'text-warning')}>
                      {column.name}
                    </span>
                  </span>
                  <VisitCount count={column.rows.filter(counts).length} />
                  <ColumnLastSeen technicianId={column.technicianId} />
                </div>
              ),
            ),
          )}
        </div>
        <div className="grid" style={{ gridTemplateColumns: template }}>
          {/* Jobber's "Optimize anytime appointments", under the row's name where Jobber has it (2026-12-28):
              for whoever may give work to a person, as "Optimize route" in a column's menu is. */}
          <div className="flex flex-col items-end gap-1.5 px-2 py-2">
            <span className="text-muted-foreground text-right text-[11px]">Anytime</span>
            {dayMenu.onOptimizeRoute ? (
              <OptimizeAnytime
                date={date}
                day={day}
                people={dayColumns(day).flatMap((column) => (column.technicianId ? [{ id: column.technicianId, name: column.name }] : []))}
              />
            ) : null}
          </div>
          {grid.map((column) =>
            menu(
              column,
              // A click on its empty ground opens Jobber's small window there: Job, Request, Task, Event (2026-12-01).
              <NewWorkGround
                className={cn(
                  'min-w-0 border-l p-1.5',
                  // Lit as the place a card from elsewhere would go; on its own list the line says where.
                  dragging &&
                    over?.key === column.key &&
                    over.start === null &&
                    over.at === undefined &&
                    'bg-primary/10 ring-primary ring-2 ring-inset',
                  placeOn(column)?.lit && 'bg-primary/10 ring-primary ring-2 ring-inset',
                )}
                data-drop-anytime={dragging ? column.key : undefined}
                data-drop-waiting={placeOn(column) ? column.key : undefined}
                date={date}
                enabled={dayMenu.canCreate}
                onDragOver={
                  dragging
                    ? (event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        const at = reordering(column.technicianId)
                          ? anytimeSpot(event.currentTarget, event.clientY, dragging.row.key)
                          : undefined;
                        if (over?.key !== column.key || over.start !== null || over.at !== at)
                          setOver({ key: column.key, start: null, at });
                      }
                    : placeOn(column)?.onDragOver
                }
                onDrop={
                  dragging
                    ? (event) => {
                        event.preventDefault();
                        dropOn(
                          { technicianId: column.technicianId, name: column.name },
                          null,
                          reordering(column.technicianId)
                            ? anytimeSpot(event.currentTarget, event.clientY, dragging.row.key)
                            : undefined,
                        );
                      }
                    : placeOn(column)?.onDrop
                }
                onNewJob={dayMenu.onNewJob}
                technician={{ id: column.technicianId, name: column.name }}
              >
                <VisitStack
                  date={date}
                  dragOf={dragFrom({ technicianId: column.technicianId, name: column.name })}
                  insert={
                    dragging && over?.key === column.key && over.start === null && over.at !== undefined
                      ? { movedKey: dragging.row.key, at: over.at }
                      : null
                  }
                  nameOf={nameOf}
                  rows={column.rows.filter((row) => !visitStart(row))}
                  // Jobber draws who on every card, in their own column too (2026-12-02).
                  showPerson
                  shown={DAY_SHOWN}
                />
              </NewWorkGround>,
            ),
          )}
        </div>
        <TimeGrid
          columns={grid}
          // A card on the hours is dragged from the column it is drawn in.
          dragOf={(row, column) => {
            const person = grid.find((entry) => entry.key === column.key);
            return person ? dragFrom({ technicianId: person.technicianId, name: person.name })(row) : undefined;
          }}
          drop={
            dragging
              ? {
                  over: over && over.start !== null ? { key: over.key, start: over.start } : null,
                  onOver: (column, start) => {
                    if (over?.key !== column.key || over.start !== start) setOver({ key: column.key, start });
                  },
                  onDrop: (column, start) => {
                    const person = grid.find((entry) => entry.key === column.key);
                    if (person) dropOn({ technicianId: person.technicianId, name: person.name }, start);
                  },
                }
              : waiting?.dragging
                ? {
                    // A waiting work order has no clock time: on a person's hours it is theirs that day, as on their Anytime row.
                    over: null,
                    onOver: (column) => {
                      if (waiting.over !== column.key) waiting.hover(column.key);
                    },
                    onDrop: (column) => {
                      const person = grid.find((entry) => entry.key === column.key);
                      if (person?.technicianId) waiting.drop({ technicianId: person.technicianId, name: person.name }, date);
                    },
                  }
                : undefined
          }
          menu={menu}
          nameOf={nameOf}
          template={template}
          today={today}
        />
      </div>
    </div>
  );
}

/**
 * A click on a day's own ground -- not on a visit or a button in it -- picks the
 * day for the map. Only while the map is on; otherwise the ground does nothing,
 * as Jobber's does.
 */
function pickOnGround(mapDay: string | null, date: string, onPick: (date: string) => void) {
  if (mapDay === null) return undefined;
  return (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button, a, [role="button"], [role="dialog"]')) return;
    onPick(date);
  };
}

/**
 * A card dragged to another day, as Jobber's week and month let a visit be
 * moved (the office, 2026-12-08, on finding the Week view's cards would not
 * move: "drag to date or technician to reasign or reschedule"). The cards the
 * Day view lets go, and the change the visit's Edit window makes for a new
 * day. Where a day has an Anytime row and hours -- the Week view -- let go on
 * the row it has no clock time (`start` null) and on the hours it starts
 * then. Where it has neither -- the Month view -- `start` is undefined and
 * its clock time stays. Who is on it is not changed here -- a column is a
 * day, not a person -- and neither is the order of a day, which is one
 * person's.
 */
function useDayDrag(canCreate: boolean) {
  const edits = useScheduleEdits();
  const moveDay = useJobberVisitDayDrop();
  const moveHere = useWorkOrderCardDrop();
  const moveItem = useMoveScheduleItem();
  const [dragging, setDragging] = useState<{ row: JobberDayRow; from: string } | null>(null);
  const [over, setOver] = useState<{ date: string; start: string | null } | null>(null);
  const dragFrom =
    (from: string): DragOf =>
    (row) =>
      canDragVisit(row, edits, canCreate) || canDragHere(row, canCreate) || canDragItem(row, canCreate)
        ? {
            moving:
              dragging?.row.key === row.key ||
              (moveItem.isPending && moveItem.variables?.id === row.item?.id) ||
              (moveHere.isPending && moveHere.variables?.inspectionId === row.inspectionId) ||
              (moveDay.isPending && moveDay.variables?.jobberVisitId === row.jobberVisitId),
            onStart: () => setDragging({ row, from }),
            onEnd: () => {
              setDragging(null);
              setOver(null);
            },
          }
        : undefined;
  /** Whether a card would stay as it is, let go there: its own day, and no clock time to lose (or none asked of it). */
  const unmoved = (moved: { row: JobberDayRow; from: string }, date: string, start: string | null | undefined) =>
    moved.from === date && (start === undefined || (start === null && !visitStart(moved.row)));
  const stays = (date: string, start: string | null | undefined) => Boolean(dragging && unmoved(dragging, date, start));
  const dropOn = (date: string, start: string | null | undefined) => {
    const moved = dragging;
    setDragging(null);
    setOver(null);
    // A task: another day moves it, with whoever it is for; an hour, where the view has hours, gives it a time.
    if (moved?.row.item) {
      if (unmoved(moved, date, start)) return;
      moveItem.mutate(
        { id: moved.row.item.id, date, ...(start !== undefined ? { startTime: start } : {}) },
        {
          onSuccess: ({ moved: changed }) => {
            if (changed) toast.success(moved.from === date ? 'Time changed' : `Moved to ${formatDay(date)}`, { description: 'Saved in this app.' });
          },
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The task could not be moved.'),
        },
      );
      return;
    }
    // A work order only here: another day moves it, with whoever is on it. It has no clock time to take.
    if (moved && !moved.row.jobberVisitId && moved.row.inspectionId) {
      if (moved.from === date) return;
      moveHere.mutate(
        { inspectionId: moved.row.inspectionId, date },
        {
          onSuccess: () => toast.success(`Moved to ${formatDay(date)}`, { description: hereMoved(moved.row) }),
          onError: (error) => toast.error(error instanceof Error ? error.message : 'The work order could not be moved.'),
        },
      );
      return;
    }
    if (!moved?.row.jobberVisitId) return;
    // Let go where it already was: nothing read and nothing sent.
    if (unmoved(moved, date, start)) return;
    moveDay.mutate(
      { jobberVisitId: moved.row.jobberVisitId, from: moved.from, day: date, start },
      {
        onSuccess: (changed) => {
          if (!changed.schedule) return;
          toast.success(changed.day ? `Moved to ${formatDay(date)}` : 'Time changed', {
            description: edits === 'test' ? 'Test: saved in this app only.' : 'Sending to Jobber.',
          });
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'The visit could not be moved.'),
      },
    );
  };
  /**
   * A waiting work order's card dragged here from the panel beside the
   * calendar (2026-12-16). A day is nobody's, so it goes to whoever the
   * matcher suggested for it, on the day it is let go on.
   */
  const waiting = useWaitingDrag();
  const placeOn = (date: string) => waitingGround(waiting, date, null, date);
  return { dragging, over, setOver, dragFrom, dropOn, stays, waiting, placeOn };
}

/** Jobber's Week view: Sunday to Saturday, a column a day. */
function WeekView({
  dayMenu,
  days,
  mapDay,
  nameOf,
  onOpenDay,
  shownOn,
  today,
}: {
  dayMenu: DayMenuActions;
  days: string[];
  /** The day on the map beside the calendar; null while the map is off. */
  mapDay: string | null;
  nameOf: NameOf;
  onOpenDay: (date: string) => void;
  shownOn: (date: string) => JobberDayRow[];
  today: string;
}) {
  const onMap = (date: string) => mapDay === date;
  const template = `3.5rem repeat(${days.length}, minmax(${WEEK_DAY_MIN}, 1fr))`;
  // Its cards can be dragged to another day (2026-12-08): on a day's Anytime row, or on its hours.
  const { dragging, over, setOver, dragFrom, dropOn, stays, waiting, placeOn } = useDayDrag(dayMenu.canCreate);
  const grid = days.map((date) => ({
    key: date,
    date,
    rows: sortVisits(shownOn(date), visitName, personFirst(nameOf)),
  }));
  const menu = (column: GridColumn, cell: ReactElement) => (
    <DayMenu actions={dayMenu} date={column.date} key={column.key}>
      {cell}
    </DayMenu>
  );

  return (
    <div className="bg-card overflow-x-auto rounded-xl border">
      <div style={{ minWidth: `calc(3.5rem + ${days.length} * ${WEEK_DAY_MIN})` }}>
        <div className="grid border-b" style={{ gridTemplateColumns: template }}>
          <span />
          {grid.map((column) => menu(column,
            <div
              className={cn(
                'flex flex-col items-center gap-1 border-l px-2 py-2.5',
                mapDay !== null && 'cursor-pointer',
                onMap(column.date) && 'bg-primary/10',
              )}
              key={column.key}
              onClick={pickOnGround(mapDay, column.date, onOpenDay)}
            >
              {/* The day's head opens its Day view, as Jobber's does -- or, with
                  the map on, shows the day on the map. */}
              <button
                aria-label={
                  mapDay === null
                    ? `Open ${weekdayOf(column.date)} ${dayOfMonth(column.date)} as a day`
                    : `Show ${weekdayOf(column.date)} ${dayOfMonth(column.date)} on the map`
                }
                aria-pressed={mapDay === null ? undefined : onMap(column.date)}
                className={cn(
                  'focus-visible:ring-ring/50 rounded-md px-2 py-0.5 text-sm font-semibold outline-none focus-visible:ring-[3px]',
                  column.date === today ? 'bg-primary text-primary-foreground' : 'text-heading hover:bg-accent',
                  onMap(column.date) && 'ring-primary ring-2 ring-offset-1 ring-offset-card',
                )}
                onClick={() => onOpenDay(column.date)}
                type="button"
              >
                {dayOfMonth(column.date)} {weekdayOf(column.date)}
              </button>
              <VisitCount count={column.rows.filter(counts).length} />
            </div>,
          ))}
        </div>
        <div className="grid" style={{ gridTemplateColumns: template }}>
          <span className="text-muted-foreground px-2 py-2 text-right text-[11px]">Anytime</span>
          {grid.map((column) => menu(column,
            <div
              className={cn(
                'min-w-0 border-l p-1.5',
                mapDay !== null && 'cursor-pointer',
                onMap(column.date) && 'bg-primary/10',
                // Lit as the day a card would go to; not its own day, where letting it go changes nothing.
                dragging &&
                  over?.date === column.date &&
                  over.start === null &&
                  !stays(column.date, null) &&
                  'bg-primary/10 ring-primary ring-2 ring-inset',
                placeOn(column.date)?.lit && 'bg-primary/10 ring-primary ring-2 ring-inset',
              )}
              data-drop-day={dragging ? column.date : undefined}
              data-drop-waiting={placeOn(column.date) ? column.date : undefined}
              key={column.key}
              onClick={pickOnGround(mapDay, column.date, onOpenDay)}
              onDragOver={
                dragging
                  ? (event) => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (over?.date !== column.date || over.start !== null) setOver({ date: column.date, start: null });
                    }
                  : placeOn(column.date)?.onDragOver
              }
              onDrop={
                dragging
                  ? (event) => {
                      event.preventDefault();
                      dropOn(column.date, null);
                    }
                  : placeOn(column.date)?.onDrop
              }
            >
              <VisitStack
                date={column.date}
                dragOf={dragFrom(column.date)}
                nameOf={nameOf}
                rows={column.rows.filter((row) => !visitStart(row))}
                showPerson
                shown={WEEK_SHOWN}
              />
            </div>,
          ))}
        </div>
        <TimeGrid
          columns={grid}
          // A card on the hours is dragged from the day it is drawn on.
          dragOf={(row, column) => dragFrom(column.date)(row)}
          drop={
            dragging
              ? {
                  over: over && over.start !== null ? { key: over.date, start: over.start } : null,
                  onOver: (column, start) => {
                    if (over?.date !== column.date || over.start !== start) setOver({ date: column.date, start });
                  },
                  onDrop: (column, start) => dropOn(column.date, start),
                }
              : waiting?.dragging
                ? {
                    // A waiting work order has no clock time: on a day's hours it goes on that day, as on its Anytime row.
                    over: null,
                    onOver: (column) => {
                      if (waiting.over !== column.date) waiting.hover(column.date);
                    },
                    onDrop: (column) => waiting.drop(null, column.date),
                  }
                : undefined
          }
          mapDay={mapDay}
          menu={menu}
          nameOf={nameOf}
          onPickDay={onOpenDay}
          template={template}
          today={today}
        />
      </div>
    </div>
  );
}

/** Jobber's Month view: whole weeks, the month's own days filled in. */
function MonthView({
  anchor,
  dayMenu,
  mapDay,
  nameOf,
  onOpenDay,
  onOpenDayView,
  shownOn,
  today,
}: {
  anchor: string;
  dayMenu: DayMenuActions;
  /** The day on the map beside the calendar; null while the map is off. */
  mapDay: string | null;
  nameOf: NameOf;
  onOpenDay: (date: string) => void;
  /** "+3 more": always the Day view, where the rest of the day's visits are, map on or off. */
  onOpenDayView: (date: string) => void;
  shownOn: (date: string) => JobberDayRow[];
  today: string;
}) {
  const { days, grid } = monthOf(anchor);
  const inMonth = new Set(days);
  // Its cards can be dragged to another of the month's days (2026-12-08). A day has no hours here, so the clock time stays.
  const { dragging, over, setOver, dragFrom, dropOn, stays, placeOn } = useDayDrag(dayMenu.canCreate);

  return (
    <div className="bg-card overflow-x-auto rounded-xl border">
      <div className="min-w-[44rem]">
        <div className="grid grid-cols-7 border-b">
          {grid.slice(0, 7).map((date) => (
            <span className="text-muted-foreground px-2 py-2 text-center text-xs font-semibold" key={date}>
              {weekdayOf(date)}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {grid.map((date, index) => {
            const own = inMonth.has(date);
            const rows = own ? sortVisits(shownOn(date), visitName, personFirst(nameOf)) : [];
            const working = rows.filter(counts).length;
            const cell = (
              <div
                className={cn(
                  'flex min-h-32 min-w-0 flex-col gap-1 p-1.5',
                  index % 7 !== 0 && 'border-l',
                  index >= 7 && 'border-t',
                  !own && 'bg-muted/40',
                  own && mapDay !== null && 'cursor-pointer',
                  own && mapDay === date && 'bg-primary/10',
                  // Lit as the day a card would go to; not its own day, where letting it go changes nothing.
                  own &&
                    dragging &&
                    over?.date === date &&
                    !stays(date, undefined) &&
                    'bg-primary/10 ring-primary ring-2 ring-inset',
                  own && placeOn(date)?.lit && 'bg-primary/10 ring-primary ring-2 ring-inset',
                )}
                // The month's own days take a drop; the grey days of the weeks around it show no visits, and take none.
                data-drop-day={own && dragging ? date : undefined}
                data-drop-waiting={own && placeOn(date) ? date : undefined}
                key={date}
                onClick={own ? pickOnGround(mapDay, date, onOpenDay) : undefined}
                onDragOver={
                  own && dragging
                    ? (event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        if (over?.date !== date) setOver({ date, start: null });
                      }
                    : own
                      ? placeOn(date)?.onDragOver
                      : undefined
                }
                onDrop={
                  own && dragging
                    ? (event) => {
                        event.preventDefault();
                        dropOn(date, undefined);
                      }
                    : own
                      ? placeOn(date)?.onDrop
                      : undefined
                }
              >
                <div className="flex items-center justify-between gap-1">
                  <button
                    aria-label={
                      mapDay === null
                        ? `Open ${weekdayOf(date)} ${dayOfMonth(date)} as a day`
                        : `Show ${weekdayOf(date)} ${dayOfMonth(date)} on the map`
                    }
                    aria-pressed={mapDay === null || !own ? undefined : mapDay === date}
                    className={cn(
                      'focus-visible:ring-ring/50 inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold outline-none focus-visible:ring-[3px]',
                      date === today ? 'bg-primary text-primary-foreground' : own ? 'text-heading hover:bg-accent' : 'text-muted-foreground',
                      own && mapDay === date && 'ring-primary ring-2 ring-offset-1 ring-offset-card',
                    )}
                    disabled={!own}
                    onClick={() => onOpenDay(date)}
                    type="button"
                  >
                    {dayOfMonth(date)}
                  </button>
                  {working ? (
                    <span className="text-muted-foreground text-[11px]">
                      {working} {working === 1 ? 'visit' : 'visits'}
                    </span>
                  ) : null}
                </div>
                {rows.slice(0, MONTH_SHOWN).map((row) => (
                  <CalendarVisit date={date} drag={dragFrom(date)(row)} key={row.key} person={nameOf(row)} row={row} />
                ))}
                {rows.length > MONTH_SHOWN ? (
                  <button
                    className="text-primary self-start px-1 text-[11px] font-semibold hover:underline"
                    onClick={() => onOpenDayView(date)}
                    type="button"
                  >
                    +{rows.length - MONTH_SHOWN} more
                  </button>
                ) : null}
              </div>
            );
            // The month's own days take the day menu; the days of the weeks around it do not.
            return own ? (
              <DayMenu actions={dayMenu} date={date} key={date}>
                {cell}
              </DayMenu>
            ) : (
              <Fragment key={date}>{cell}</Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
}
