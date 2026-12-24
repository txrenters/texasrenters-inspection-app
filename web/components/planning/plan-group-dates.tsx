'use client';

import {
  type GroupDate,
  type GroupDay,
  type Quarter,
  groupDatesInOrder,
  holidayName,
  rescheduleMondaysOfQuarter,
} from '@texasrenters/shared';
import { ChevronLeftIcon, ChevronRightIcon, PinIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldDescription } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatShortDay, visitDaysFrom } from '@/lib/planning';
import { useGroupTemplate, usePlanNotBooked, type GroupTemplateGroup, type PlanDay, type PlanStop } from '@/lib/planning-queries';
import { cn } from '@/lib/utils';

import { calmColor } from './group-file';
import { clampToCalendar, quarterMonths } from './plan-calendar';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const LONG_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const longDay = (date: string) => LONG_DAY.format(new Date(`${date}T00:00:00Z`));

type Group = Pick<GroupTemplateGroup, 'id' | 'position' | 'name' | 'color'>;

/** Where each of a template's groups goes, before the quarter is built. */
export interface GroupDatesPlan {
  /** Its groups could not be read: the build keeps the dates the plan has. */
  failed: boolean;
  /** Nothing to show or send yet. */
  loading: boolean;
  /** The groups the build lays out, by number: not one whose visits are all booked. */
  groups: Group[];
  /** The days they can go on, the Mondays kept free among them. */
  days: GroupDay[];
  /** The date each group falls on, by its id; none for one the days run out before. */
  placed: ReadonlyMap<string, string>;
  /** The chosen dates that stand, to send with the build. */
  standing: GroupDate[];
  /** The chosen dates that no longer do: before the start, or on a day that is full or off. */
  lost: { group: Group; date: string }[];
  /** How many were chosen for a group the template no longer has: it was saved again whole since. */
  gone: number;
}

/** The visits a rebuild leaves where they are: booked, or put on a day and with a technician by hand. */
const staysPut = (stop: PlanStop, startsOn: string) =>
  Boolean(
    stop.scheduledOn &&
    stop.assignedTechnicianId &&
    // One not booked is laid out again when the start passes its day.
    (stop.inspectionId ||
      (stop.scheduleOverriddenAt && stop.technicianOverriddenAt && stop.scheduledOn.slice(0, 10) >= startsOn)),
  );

/**
 * The dates a template's groups fall on with what the dialog has been told.
 *
 * Reads the template and the plan's visits with no inspection, both from the
 * database alone -- nothing here asks Mapbox, however many dates are clicked.
 */
export function useGroupDates({
  planId,
  template,
  chosen,
  quarter,
  closedDays,
  startsOn,
  from,
  useMondays,
  crew,
  planDays,
  planStops,
}: {
  /** The quarter's plan, when there is one: its booked groups are not laid out again. */
  planId: string | null;
  /** The template to build from, with its revision as the list has it; null for the planner's own grouping. */
  template: { id: string; revision: number } | null;
  chosen: readonly GroupDate[];
  quarter: Quarter;
  closedDays: readonly string[];
  startsOn: string;
  /** The first day this build may give a visit. */
  from: string;
  useMondays: boolean;
  /** Who goes out: a group each, each day. */
  crew: readonly string[];
  planDays: readonly PlanDay[];
  planStops: readonly PlanStop[];
}): GroupDatesPlan {
  const detail = useGroupTemplate(template?.id ?? null);
  const notBooked = usePlanNotBooked(template ? planId : null);

  // The Group maker keeps an open template as it was read, however long ago:
  // read it once more, and only once, when the list says it was saved since.
  const { data, isFetching, refetch } = detail;
  const stale = Boolean(template && data && data.revision < template.revision);
  const wanted = template ? `${template.id}:${template.revision}` : '';
  const asked = useRef('');
  useEffect(() => {
    if (!stale || asked.current === wanted) return;
    asked.current = wanted;
    void refetch();
  }, [stale, wanted, refetch]);

  const fixed = useMemo(() => planStops.filter((stop) => staysPut(stop, startsOn)), [planStops, startsOn]);

  const groups = useMemo(() => {
    const open = notBooked.data ? new Set(notBooked.data.buildingIds) : null;
    if (open) {
      // A property whose every visit was put somewhere by hand is not laid out either.
      const still = new Set(fixed.map((stop) => stop.id));
      const buildings = new Map<string, boolean>();
      for (const stop of planDays.flatMap((day) => day.stops))
        if (stop.buildingId) buildings.set(stop.buildingId, (buildings.get(stop.buildingId) ?? true) && still.has(stop.id));
      for (const [building, allFixed] of buildings) if (allFixed) open.delete(building);
    }
    return [...(data?.groups ?? [])]
      .filter((group) => !open || group.buildingIds.some((building) => open.has(building)))
      .sort((one, other) => one.position - other.position);
  }, [data, notBooked.data, fixed, planDays]);

  const days = useMemo((): GroupDay[] => {
    // Somebody with a day already has no other group that day.
    const taken = new Set(fixed.map((stop) => `${stop.assignedTechnicianId}:${stop.scheduledOn!.slice(0, 10)}`));
    const roomOn = (date: string) => crew.filter((technicianId) => !taken.has(`${technicianId}:${date}`)).length;
    return [
      ...visitDaysFrom(quarter, closedDays, startsOn, useMondays).map((date) => ({ date, room: roomOn(date) })),
      ...(useMondays ? [] : rescheduleMondaysOfQuarter(quarter, closedDays, startsOn)).map((date) => ({
        date,
        room: roomOn(date),
        keptFree: true,
      })),
    ]
      .filter((day) => day.date >= from)
      .sort((one, other) => one.date.localeCompare(other.date));
  }, [fixed, crew, quarter, closedDays, startsOn, useMondays, from]);

  return useMemo(() => {
    const byId = new Map(groups.map((group) => [group.id, group]));
    const mine = chosen.filter((entry) => byId.has(entry.groupId));
    const placed = groupDatesInOrder(
      groups.map((group) => group.id),
      days,
      new Map(mine.map((entry) => [entry.groupId, entry.date])),
    );
    const stands = (entry: GroupDate) => placed.get(entry.groupId) === entry.date;
    return {
      // Read before and not again, what was read still stands.
      failed: Boolean(template && (!data || (planId && !notBooked.data))),
      loading: detail.isLoading || notBooked.isLoading || (stale && isFetching),
      groups,
      days,
      placed,
      standing: mine.filter(stands).map(({ groupId, date }) => ({ groupId, date })),
      lost: mine.filter((entry) => !stands(entry)).map(({ groupId, date }) => ({ group: byId.get(groupId)!, date })),
      gone: data ? chosen.filter((entry) => !data.groups.some((group) => group.id === entry.groupId)).length : 0,
    };
  }, [template, planId, data, groups, chosen, days, stale, isFetching, detail.isLoading, notBooked.data, notBooked.isLoading]);
}

/** A group's number in its colour, with a pin when the office chose its date. */
function GroupMark({ group, pinned }: { group: Group; pinned: boolean }) {
  return (
    <>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: calmColor(group.color) }} />
      <span className="font-mono tabular-nums">{group.position}</span>
      {pinned ? <PinIcon aria-hidden className="size-3 shrink-0" /> : null}
    </>
  );
}

const MARK = 'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs';

/** "Group 43, Katy North", as it is read out. */
const groupTitle = (group: Group) => {
  const number = `Group ${group.position}`;
  const name = group.name.trim();
  return name && name !== number ? `${number}, ${name}` : number;
};

/**
 * Where each group goes, on a calendar to change it on (the office, 2026-12-24:
 * "a calendar on the rebuild where we can manually click the dates for the
 * groups too if we have to").
 *
 * They go out by number from the first day. A group clicked, then a date: it
 * goes on that date and the rest move up round it. Two clicks rather than a
 * drag, so it works on a tablet and from the keyboard, and across months.
 */
export function PlanGroupDates({
  plan,
  chosen,
  onChange,
  quarter,
  startsOn,
  from,
  people,
  bookedMoves,
}: {
  plan: GroupDatesPlan;
  chosen: readonly GroupDate[];
  onChange: (dates: GroupDate[]) => void;
  quarter: Quarter;
  startsOn: string;
  from: string;
  people: number;
  /** The dates with a move-out or move-in one of the crew has. */
  bookedMoves: ReadonlySet<string>;
}) {
  const months = useMemo(() => quarterMonths(quarter, startsOn), [quarter, startsOn]);
  const [monthKey, setMonthKey] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const first = clampToCalendar(from, months);
  const opening = months.findIndex((month) => month.weeks.some((week) => week.includes(first)));
  const found = months.findIndex((month) => month.key === monthKey);
  const index = found >= 0 ? found : Math.max(0, opening);
  const month = months[index]!;

  const byId = useMemo(() => new Map(plan.groups.map((group) => [group.id, group])), [plan.groups]);
  const picked = pickedId ? (byId.get(pickedId) ?? null) : null;
  const pinned = new Set(plan.standing.map((entry) => entry.groupId));
  const dayOn = new Map(plan.days.map((day) => [day.date, day]));
  const groupsOn = useMemo(() => {
    const grouped = new Map<string, Group[]>();
    for (const group of plan.groups) {
      const date = plan.placed.get(group.id);
      if (date) grouped.set(date, [...(grouped.get(date) ?? []), group]);
    }
    return grouped;
  }, [plan.groups, plan.placed]);
  const waiting = plan.groups.filter((group) => !plan.placed.has(group.id));

  // The button just clicked is gone once a group is picked or put down: the
  // keyboard goes on from where that group is, rather than from the page's top.
  useEffect(() => {
    if (box.current?.contains(document.activeElement)) return;
    box.current?.querySelector<HTMLElement>('[data-resume]')?.focus();
  }, [pickedId]);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const pick = (groupId: string | null) => {
    setResumeId(groupId ?? pickedId);
    setPickedId(groupId);
  };

  const put = (date: string) => {
    if (!picked) return;
    const others = chosen.filter((entry) => entry.groupId !== picked.id);
    // A date holds a group for each person out: with no room left, one chosen for it gives way.
    const there = plan.standing.filter((entry) => entry.groupId !== picked.id && entry.date === date);
    const over = new Set(there.slice(Math.max(0, (dayOn.get(date)?.room ?? 0) - 1)).map((entry) => entry.groupId));
    onChange([...others.filter((entry) => !over.has(entry.groupId)), { groupId: picked.id, date }]);
    pick(null);
  };
  const release = (groupId: string) => {
    onChange(chosen.filter((entry) => entry.groupId !== groupId));
    pick(null);
  };

  if (plan.loading) return <Skeleton className="h-64 w-full rounded-lg" />;
  if (plan.failed)
    return (
      <p className="text-muted-foreground text-sm">
        The template&rsquo;s groups could not be read, so dates cannot be chosen just now. Any chosen before are kept.
      </p>
    );
  if (people === 0) return <p className="text-muted-foreground text-sm">Choose who goes out to see each group&rsquo;s date.</p>;
  if (plan.groups.length === 0)
    return <p className="text-muted-foreground text-sm">Every group of this template is booked already.</p>;

  const pickedDate = picked ? plan.placed.get(picked.id) : undefined;
  const mark = (group: Group, date: string | null) => {
    const isPinned = pinned.has(group.id);
    const look = cn(MARK, isPinned ? 'border-ring bg-accent font-medium' : 'text-muted-foreground');
    // With a group in hand, the date under it is what is clicked.
    if (picked && date)
      return (
        <span className={cn(look, group.id === picked.id && 'ring-ring/50 text-foreground ring-2')} key={group.id}>
          <GroupMark group={group} pinned={isPinned} />
        </span>
      );
    return (
      <button
        aria-label={`${groupTitle(group)}: ${
          date ? `${longDay(date)}, ${isPinned ? 'the date chosen for it' : 'by its number'}` : 'no day left for it'
        }`}
        aria-pressed={group.id === pickedId}
        className={cn(
          look,
          'hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 outline-none focus-visible:ring-[3px]',
          group.id === pickedId && 'ring-ring/50 text-foreground ring-2',
        )}
        data-resume={group.id === resumeId || undefined}
        key={group.id}
        onClick={() => pick(group.id === pickedId ? null : group.id)}
        title={groupTitle(group)}
        type="button"
      >
        <GroupMark group={group} pinned={isPinned} />
      </button>
    );
  };

  return (
    <div className="grid min-w-0 gap-2" ref={box}>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          aria-label="Month before"
          disabled={index === 0}
          onClick={() => setMonthKey(months[index - 1]!.key)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <ChevronLeftIcon />
        </Button>
        <span aria-live="polite" className="min-w-32 text-center text-sm font-medium">
          {month.label}
        </span>
        <Button
          aria-label="Month after"
          disabled={index === months.length - 1}
          onClick={() => setMonthKey(months[index + 1]!.key)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <ChevronRightIcon />
        </Button>
        {plan.standing.length ? (
          <Button
            className="ml-auto"
            onClick={() => {
              onChange([]);
              pick(null);
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            Clear {plan.standing.length === 1 ? 'the date' : `${plan.standing.length} dates`}
          </Button>
        ) : null}
      </div>

      {/* Always there, so picking a group does not push the calendar down from under the pointer. */}
      <div className="bg-muted/40 flex min-h-11 flex-wrap items-center gap-2 rounded-lg px-3 py-1.5 text-sm">
        <p aria-live="polite" className="min-w-0 flex-1">
          {picked ? (
            <>
              <span className="font-medium">{groupTitle(picked)}</span>
              {pickedDate ? ` is on ${formatShortDay(pickedDate)}` : ' has no day'}. Click its date.
            </>
          ) : (
            <span className="text-muted-foreground">Click a group, then its date. The rest follow by number.</span>
          )}
        </p>
        {picked && pinned.has(picked.id) ? (
          <Button onClick={() => release(picked.id)} size="sm" type="button" variant="outline">
            Back to its number
          </Button>
        ) : null}
        {picked ? (
          <Button onClick={() => pick(null)} size="sm" type="button" variant="ghost">
            Keep as is
          </Button>
        ) : null}
      </div>

      <section aria-label={`Group dates, ${month.label}`} className="overflow-hidden rounded-lg border">
        <Table className="table-fixed">
          <TableHeader className="lg:static">
            <TableRow className="hover:bg-transparent">
              {WEEKDAYS.map((weekday) => (
                <TableHead className="h-7 px-1.5 text-xs" key={weekday} scope="col">
                  {weekday}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {month.weeks.map((week) => (
              <TableRow className="hover:bg-transparent" key={week.find(Boolean)}>
                {week.map((date, column) => {
                  if (!date) return <TableCell aria-hidden className="bg-muted/40 border-r last:border-r-0" key={column} />;
                  const day = dayOn.get(date);
                  const here = groupsOn.get(date) ?? [];
                  const holiday = holidayName(date);
                  // Gone by, or before the first day asked: nothing to say of it but that it is not on offer.
                  const note = holiday ?? (day ? (day.keptFree && !here.length ? 'Kept free' : null) : date < from ? null : 'Closed');
                  const canTake = Boolean(picked && day && day.room > 0);
                  const content = (
                    <>
                      <span className="flex items-center gap-1">
                        <span className={cn('font-mono text-xs tabular-nums', !day && 'text-muted-foreground/60')}>
                          {Number(date.slice(8))}
                        </span>
                        {bookedMoves.has(date) ? (
                          <span className="bg-muted-foreground size-1.5 shrink-0 rotate-45 rounded-[1px]" title="A move-out or move-in is booked">
                            <span className="sr-only">A move-out or move-in is booked</span>
                          </span>
                        ) : null}
                      </span>
                      {note ? (
                        <span className="text-muted-foreground block text-[11px] leading-tight" title={note}>
                          {note}
                        </span>
                      ) : null}
                      {here.length ? <span className="flex flex-wrap gap-1">{here.map((group) => mark(group, date))}</span> : null}
                    </>
                  );
                  return (
                    <TableCell
                      className={cn('h-16 border-r p-0 align-top whitespace-normal last:border-r-0', (!day || day.keptFree) && 'bg-muted/40')}
                      key={date}
                    >
                      {canTake ? (
                        <button
                          aria-label={`Put ${groupTitle(picked!)} on ${longDay(date)}`}
                          className="hover:bg-accent focus-visible:ring-ring/50 grid min-h-16 w-full content-start gap-1 p-1.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
                          data-resume={date === pickedDate || undefined}
                          onClick={() => put(date)}
                          type="button"
                        >
                          {content}
                        </button>
                      ) : (
                        <div className="grid content-start gap-1 p-1.5">{content}</div>
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {plan.gone ? (
        <p className="text-warning text-xs">
          {plan.gone === 1 ? 'A date chosen before was' : `${plan.gone} dates chosen before were`} for{' '}
          {plan.gone === 1 ? 'a group' : 'groups'} no longer in the template: choose again if you still want{' '}
          {plan.gone === 1 ? 'it' : 'them'}.
        </p>
      ) : null}
      {plan.lost.length ? (
        <p className="text-warning text-xs">
          {plan.lost.map(({ group, date }) => `Group ${group.position} (${formatShortDay(date)})`).join(', ')} cannot have{' '}
          {plan.lost.length === 1 ? 'that date' : 'those dates'} any more, and {plan.lost.length === 1 ? 'goes' : 'go'} by number.
        </p>
      ) : null}
      {waiting.length ? (
        <div className="grid gap-1">
          <p className="text-warning text-xs">No day left in the quarter for:</p>
          <div className="flex flex-wrap gap-1">{waiting.map((group) => mark(group, null))}</div>
        </div>
      ) : null}
      <FieldDescription>
        {people === 1 ? 'One group a day.' : `${people} groups a day, one for each person out.`} A day with a move-out or
        move-in takes the group nearest it instead, or none when every group is too far, unless you choose its group
        here. The dates are kept for the next rebuild.
      </FieldDescription>
    </div>
  );
}

/** The dates of a quarter's booked move-outs and move-ins, as its plan was last laid out round them. */
export function bookedMoveDates(days: readonly PlanDay[]): Set<string> {
  return new Set(
    days.flatMap((day) => (day.anchors ?? []).filter((anchor) => !anchor.cancelled).map((anchor) => anchor.scheduledOn)),
  );
}
